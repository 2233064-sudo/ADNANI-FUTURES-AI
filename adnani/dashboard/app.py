"""Management dashboard (Flask, server-rendered, no external CDN).

Security: password login (constant-time compare), signed session cookie
(HttpOnly, SameSite=Strict), CSRF token on every POST, login rate limiting,
strict security headers, binds to 127.0.0.1 by default.
"""
from __future__ import annotations

import hmac
import json
import logging
import secrets
import threading
import time
from collections import defaultdict, deque
from functools import wraps
from pathlib import Path

from flask import Flask, abort, flash, g, jsonify, redirect, render_template, request, session, url_for

from .. import __version__
from .. import db as dbm
from ..backtest import runner
from ..backtest.metrics import metrics as calc_metrics
from ..config import Config
from ..engine import service
from ..exchange.kucoin import TIMEFRAMES, KuCoinFuturesClient
from ..filters import REGISTRY
from ..formatting import fmt_price, ts_utc
from ..settings_store import GLOBAL_SCHEMA, ConflictError, SettingsStore

log = logging.getLogger(__name__)

NAV = [
    ("index", "Dashboard", "داشبورد"), ("scanner", "Live Market Scanner", "اسکنر زنده"), ("signals", "Signals", "سیگنال‌ها"),
    ("history", "Signal History", "تاریخچه"), ("filters", "Filter Management", "مدیریت فیلترها"),
    ("strategy", "Strategy Settings", "تنظیمات استراتژی"), ("risk", "Risk Management", "مدیریت ریسک"),
    ("backtest", "Backtesting", "بک‌تست"), ("performance", "Performance", "عملکرد"),
    ("telegram", "Telegram Management", "تلگرام"), ("users", "Users & Permissions", "کاربران"),
    ("logs", "System Logs", "لاگ‌ها"), ("database", "Database Status", "دیتابیس"), ("api_status", "API Status", "وضعیت API"),
    ("health", "System Health", "سلامت سیستم"),
]
STRATEGY_KEYS = ["min_score", "min_agree", "max_opposing", "min_active_directional", "rr_tp1", "rr_tp2", "min_net_rr",
                 "sl_lookback", "sl_buffer_atr", "sl_min_atr", "sl_max_atr", "signal_expiry_bars", "cooldown_bars",
                 "scan_interval_sec", "history_bars"]
RISK_KEYS = ["account_equity", "risk_pct", "max_daily_loss_r", "max_concurrent", "max_drawdown_r", "taker_fee",
             "slippage_bps", "max_leverage"]


def create_app(cfg: Config, client: KuCoinFuturesClient | None = None, scanner=None, testing: bool = False) -> Flask:
    if len(cfg.dashboard_secret_key) < 32 or len(cfg.dashboard_password) < 10:
        raise RuntimeError("DASHBOARD_SECRET_KEY (>=32 chars) and DASHBOARD_PASSWORD (>=10 chars) must be set in .env")
    app = Flask(__name__, template_folder="templates", static_folder="static")
    app.config.update(SECRET_KEY=cfg.dashboard_secret_key, SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Strict",
                      PERMANENT_SESSION_LIFETIME=8 * 3600, MAX_CONTENT_LENGTH=64 * 1024, TESTING=testing)
    db_path = cfg.db_path
    scanner_obj = scanner
    store = SettingsStore(db_path)
    client = client or KuCoinFuturesClient()
    fails: dict[str, deque] = defaultdict(deque)
    bt_state = {"running": False, "msg": "", "progress": ""}

    app.jinja_env.globals.update(NAV=NAV, fmt_price=fmt_price, ts_utc=ts_utc, version=__version__)
    app.jinja_env.filters["tojson_pretty"] = lambda v: json.dumps(v, indent=2, ensure_ascii=False, default=str)

    # ---------------------------------------------------------------- security
    @app.after_request
    def headers(resp):
        resp.headers["X-Content-Type-Options"] = "nosniff"
        resp.headers["X-Frame-Options"] = "DENY"
        resp.headers["Referrer-Policy"] = "no-referrer"
        resp.headers["Content-Security-Policy"] = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'"
        resp.headers["Cache-Control"] = "no-store"
        return resp

    def csrf_token() -> str:
        if "csrf" not in session:
            session["csrf"] = secrets.token_urlsafe(32)
        return session["csrf"]

    app.jinja_env.globals["csrf_token"] = csrf_token

    @app.before_request
    def guard():
        if request.method == "POST":
            tok = request.form.get("csrf", "")
            if not tok or not hmac.compare_digest(tok, session.get("csrf", "")):
                abort(400, "CSRF token missing or invalid")
        if request.endpoint in ("login", "healthz", "static"):
            return None
        if not session.get("auth"):
            return redirect(url_for("login", next=request.path))
        g.actor = "dashboard:admin"
        return None

    @app.route("/login", methods=["GET", "POST"])
    def login():
        ip = request.remote_addr or "?"
        q = fails[ip]
        now = time.monotonic()
        while q and now - q[0] > 900:
            q.popleft()
        if request.method == "POST":
            if len(q) >= 5:
                flash("Too many failed attempts. Try again in 15 minutes.", "error")
                return render_template("login.html"), 429
            pw = request.form.get("password", "")
            if hmac.compare_digest(pw.encode(), cfg.dashboard_password.encode()):
                session.clear()
                session["auth"] = True
                session.permanent = True
                csrf_token()
                nxt = request.args.get("next", "/")
                return redirect(nxt if nxt.startswith("/") and not nxt.startswith("//") else "/")
            q.append(now)
            log.warning("dashboard login failed from %s", ip)
            flash("Invalid password", "error")
        return render_template("login.html")

    @app.post("/logout")
    def logout():
        session.clear()
        return redirect(url_for("login"))

    # ---------------------------------------------------------------- helpers
    def last_scans():
        with dbm.connect(db_path) as conn:
            rows = conn.execute("SELECT s.* FROM scan_log s JOIN (SELECT symbol,timeframe,MAX(id) mid FROM scan_log GROUP BY symbol,timeframe) m "
                                "ON s.id=m.mid ORDER BY s.symbol,s.timeframe").fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["details"] = json.loads(d["details"])
            out.append(d)
        return out

    def heartbeats():
        with dbm.connect(db_path) as conn:
            return [dict(r) for r in conn.execute("SELECT * FROM heartbeats ORDER BY component")]

    def ok(msg):
        flash(msg, "ok")

    def err(msg):
        flash(msg, "error")

    # ---------------------------------------------------------------- pages
    @app.get("/")
    def index():
        port = service.portfolio(db_path)
        fw = calc_metrics([{"result_r": r} for r in service.forward_performance(db_path)])
        return render_template("index.html", s=store.all(), port=port, fw=fw, active=service.active_signals(db_path),
                               scans=last_scans(), hbs=heartbeats(), filters=store.filters(), problems=cfg.problems())

    @app.get("/scanner")
    def scanner():
        return render_template("scanner.html", scans=last_scans(), s=store.all(),
                               cycle=getattr(scanner_obj, "last_cycle", {}) if scanner_obj else {})

    @app.get("/scanner/<int:scan_id>")
    def scan_detail(scan_id):
        with dbm.connect(db_path) as conn:
            r = conn.execute("SELECT * FROM scan_log WHERE id=?", (scan_id,)).fetchone()
        if not r:
            abort(404)
        d = dict(r)
        d["details"] = json.loads(d["details"])
        return render_template("scan_detail.html", scan=d)

    @app.get("/signals")
    def signals():
        return render_template("signals.html", rows=service.active_signals(db_path), title="Active Signals")

    @app.get("/history")
    def history():
        page = max(0, request.args.get("page", 0, type=int))
        return render_template("signals.html", rows=service.recent_signals(db_path, 50, page * 50), title="Signal History", page=page)

    @app.get("/signal/<sid>")
    def signal_detail(sid):
        s = service.get_signal(db_path, sid[:80])
        if not s:
            abort(404)
        return render_template("signal_detail.html", sig=s)

    @app.get("/filters")
    def filters():
        scans = last_scans()
        last = {}
        if scans:
            sel = request.args.get("scan", type=int)
            pick = next((x for x in scans if x["id"] == sel), scans[0])
            last = {r["filter_id"]: r for r in pick["details"].get("results", [])}
        else:
            pick = None
        return render_template("filters.html", filters=store.filters(), specs=REGISTRY, last=last, scans=scans, pick=pick)

    @app.post("/filters/<fid>/toggle")
    def filter_toggle(fid):
        try:
            f = store.get_filter(fid)
            store.update_filter(fid, g.actor, enabled=not f["enabled"], expected_version=request.form.get("version", type=int))
            ok(f"{f['name']} {'disabled' if f['enabled'] else 'enabled'}")
        except (ValueError, ConflictError) as e:
            err(str(e))
        return redirect(url_for("filters") + f"#f-{fid}")

    @app.post("/filters/<fid>/params")
    def filter_params(fid):
        if fid not in REGISTRY:
            abort(404)
        schema = REGISTRY[fid].full_schema()
        params = {}
        for k, sch in schema.items():
            if sch["type"] == "bool":
                params[k] = request.form.get(k) == "on"
            elif k in request.form:
                params[k] = request.form[k]
        try:
            store.update_filter(fid, g.actor, params=params, expected_version=request.form.get("version", type=int))
            ok(f"{REGISTRY[fid].name} parameters saved")
        except (ValueError, ConflictError) as e:
            err(str(e))
        return redirect(url_for("filters") + f"#f-{fid}")

    @app.post("/filters/<fid>/reset")
    def filter_reset(fid):
        if fid not in REGISTRY:
            abort(404)
        store.reset_filter(fid, g.actor)
        ok(f"{REGISTRY[fid].name} reset to defaults")
        return redirect(url_for("filters") + f"#f-{fid}")

    @app.post("/filters/reset-all")
    def filters_reset_all():
        store.reset_all(g.actor)
        ok("All filters and engine/risk settings reset to defaults")
        return redirect(url_for("filters"))

    def save_settings(keys):
        changed = 0
        for k in keys:
            sch = GLOBAL_SCHEMA[k]
            raw = (request.form.get(k) == "on") if sch["type"] == "bool" else request.form.get(k)
            if raw is None:
                continue
            if sch["type"] == "list":
                raw = [x for x in raw.replace(",", " ").split() if x]
            try:
                if store.get(k) != raw:
                    store.set(k, raw, g.actor)
                    changed += 1
            except ValueError as e:
                err(f"{k}: {e}")
        ok(f"{changed} setting(s) updated")

    @app.route("/strategy", methods=["GET", "POST"])
    def strategy():
        if request.method == "POST":
            save_settings(STRATEGY_KEYS + ["symbols", "timeframes"])
            return redirect(url_for("strategy"))
        return render_template("settings_form.html", title="Strategy Settings", keys=["symbols", "timeframes"] + STRATEGY_KEYS,
                               schema=GLOBAL_SCHEMA, s=store.all(), action=url_for("strategy"), tfs=", ".join(TIMEFRAMES))

    @app.route("/risk", methods=["GET", "POST"])
    def risk():
        if request.method == "POST":
            save_settings(RISK_KEYS)
            return redirect(url_for("risk"))
        return render_template("settings_form.html", title="Risk Management", keys=RISK_KEYS, schema=GLOBAL_SCHEMA,
                               s=store.all(), action=url_for("risk"), port=service.portfolio(db_path))

    @app.post("/scanner/pause")
    def pause():
        store.set("paused", not store.get("paused"), g.actor)
        ok("Scanner " + ("paused" if store.get("paused") else "resumed"))
        return redirect(request.referrer or url_for("index"))

    @app.route("/backtest", methods=["GET", "POST"])
    def backtest():
        if request.method == "POST":
            sym = request.form.get("symbol", "").upper().strip()
            tf = request.form.get("timeframe", "")
            days = request.form.get("days", 180, type=int)
            kind = "walkforward" if request.form.get("kind") == "walkforward" else "backtest"
            if not (sym.endswith("USDTM") and sym.isalnum()) or tf not in TIMEFRAMES or not 7 <= (days or 0) <= 1500:
                err("invalid backtest parameters")
                return redirect(url_for("backtest"))
            if bt_state["running"]:
                err("a backtest is already running")
                return redirect(url_for("backtest"))

            def job():
                bt_state.update(running=True, msg=f"running {kind} {sym} {tf} {days}d", progress="")
                try:
                    rep = runner.run_and_store(db_path, client, sym, tf, days, kind,
                                               progress=lambda i, n: bt_state.update(progress=f"{i}/{n} bars"))
                    bt_state["msg"] = f"finished run #{rep['run_id']}"
                except Exception as e:
                    bt_state["msg"] = f"failed: {e}"
                finally:
                    bt_state["running"] = False

            threading.Thread(target=job, daemon=True, name="dash-backtest").start()
            ok("Backtest started (real KuCoin history). Refresh to see progress.")
            return redirect(url_for("backtest"))
        return render_template("backtest.html", runs=runner.list_runs(db_path), state=bt_state, s=store.all(), tfs=list(TIMEFRAMES))

    @app.get("/backtest/<int:run_id>")
    def backtest_detail(run_id):
        r = runner.get_run(db_path, run_id)
        if not r:
            abort(404)
        return render_template("backtest_detail.html", run=r)

    @app.get("/performance")
    def performance():
        fw_trades = [{"result_r": r} for r in service.forward_performance(db_path)]
        with dbm.connect(db_path) as conn:
            closed = [dict(r) for r in conn.execute("SELECT symbol,timeframe,direction,result_r FROM signals WHERE result_r IS NOT NULL")]
        groups: dict = {}
        for c in closed:
            groups.setdefault((c["symbol"], c["timeframe"]), []).append(c)
        per = {f"{k[0]} {k[1]}": calc_metrics(v) for k, v in groups.items()}
        runs = runner.list_runs(db_path, 200)
        latest: dict = {}
        for r in runs:
            latest.setdefault((r["symbol"], r["timeframe"], r["kind"]), r)
        return render_template("performance.html", fw=calc_metrics(fw_trades), per=per, latest=list(latest.values()))

    @app.get("/telegram")
    def telegram():
        return render_template("telegram.html", configured=bool(cfg.telegram_token), admins=sorted(cfg.telegram_admin_ids),
                               broadcast=sorted(cfg.telegram_signal_chat_ids), hbs=heartbeats())

    @app.route("/users", methods=["GET", "POST"])
    def users():
        if request.method == "POST":
            action = request.form.get("action")
            uid = request.form.get("user_id", "")
            if not uid.lstrip("-").isdigit():
                err("user id must be numeric")
                return redirect(url_for("users"))
            with dbm.connect(db_path) as conn:
                if action == "add":
                    role = request.form.get("role")
                    if role not in ("admin", "viewer"):
                        abort(400)
                    conn.execute("INSERT INTO telegram_users(user_id,username,role,added_by) VALUES (?,?,?,?) "
                                 "ON CONFLICT(user_id) DO UPDATE SET role=excluded.role, username=excluded.username",
                                 (int(uid), request.form.get("username", "")[:64], role, g.actor))
                    conn.execute("INSERT INTO settings_audit(scope,key,old_value,new_value,actor) VALUES ('user',?,NULL,?,?)", (uid, role, g.actor))
                    ok(f"user {uid} saved as {role}")
                elif action == "remove":
                    conn.execute("DELETE FROM telegram_users WHERE user_id=?", (int(uid),))
                    conn.execute("INSERT INTO settings_audit(scope,key,old_value,new_value,actor) VALUES ('user',?,'removed',NULL,?)", (uid, g.actor))
                    ok(f"user {uid} removed")
            return redirect(url_for("users"))
        with dbm.connect(db_path) as conn:
            rows = [dict(r) for r in conn.execute("SELECT * FROM telegram_users ORDER BY role,user_id")]
        return render_template("users.html", rows=rows, env_admins=sorted(cfg.telegram_admin_ids), audit=store.audit_log(100))

    @app.get("/logs")
    def logs():
        level = request.args.get("level", "")
        q, args = "SELECT * FROM system_logs", []
        if level in ("WARNING", "ERROR", "CRITICAL"):
            q += " WHERE level=?"
            args.append(level)
        with dbm.connect(db_path) as conn:
            rows = [dict(r) for r in conn.execute(q + " ORDER BY id DESC LIMIT 300", args)]
        return render_template("logs.html", rows=rows, level=level)

    @app.route("/database", methods=["GET", "POST"])
    def database():
        if request.method == "POST":
            p = dbm.backup(db_path, cfg.backup_dir, tag="dashboard")
            ok(f"backup written: {p.name}")
            return redirect(url_for("database"))
        backups = sorted(cfg.backup_dir.glob("*.db"), reverse=True)[:20] if cfg.backup_dir.exists() else []
        return render_template("database.html", info=dbm.status(db_path), backups=[(b.name, b.stat().st_size) for b in backups])

    @app.get("/api-status")
    def api_status():
        checks = []
        for name, fn in [("server time", client.server_time), ("contract XBTUSDTM", lambda: client.contract("XBTUSDTM", cache_ttl=0)["status"]),
                         ("funding XBTUSDTM", lambda: client.funding_rate_current("XBTUSDTM")["value"])]:
            t0 = time.perf_counter()
            try:
                v = fn()
                checks.append({"name": name, "ok": True, "ms": round((time.perf_counter() - t0) * 1000), "value": str(v)[:60]})
            except Exception as e:
                checks.append({"name": name, "ok": False, "ms": round((time.perf_counter() - t0) * 1000), "value": str(e)[:200]})
        return render_template("api_status.html", checks=checks, last_error=client.last_error)

    @app.get("/health")
    def health():
        return render_template("health.html", hbs=heartbeats(), problems=cfg.problems(), db=dbm.status(db_path))

    @app.get("/healthz")
    def healthz():
        try:
            with dbm.connect(db_path) as conn:
                conn.execute("SELECT 1")
            return jsonify(status="ok")
        except Exception:
            return jsonify(status="db_error"), 503

    @app.errorhandler(400)
    @app.errorhandler(404)
    def http_err(e):
        return render_template("error.html", error=e), e.code

    return app
