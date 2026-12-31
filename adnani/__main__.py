"""Command line interface:  python -m adnani <command>"""
from __future__ import annotations

import argparse
import json
import sys

from .config import Config


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="adnani", description="ADNANI FUTURES AI – research signal engine (KuCoin USDT-M)")
    ap.add_argument("--home", help="project directory (default: ADNANI_HOME or cwd)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("init", help="create directories, run migrations, seed default settings")
    sub.add_parser("setup", help="interactive first-time setup (Telegram token, dashboard password)")
    r = sub.add_parser("run", help="run scanner + telegram bot + dashboard")
    r.add_argument("--no-bot", action="store_true"); r.add_argument("--no-dashboard", action="store_true"); r.add_argument("--no-scanner", action="store_true")
    sub.add_parser("scan-once", help="run a single scan cycle and print decisions")
    b = sub.add_parser("backtest", help="historical backtest / walk-forward on real KuCoin data")
    b.add_argument("symbol"); b.add_argument("timeframe"); b.add_argument("--days", type=int, default=180)
    b.add_argument("--walkforward", action="store_true"); b.add_argument("--folds", type=int, default=4)
    rs = sub.add_parser("research", help="OOS research report: purged walk-forward, ablation, calibration, Monte Carlo (proposals only)")
    rs.add_argument("symbol"); rs.add_argument("timeframe"); rs.add_argument("--days", type=int, default=365)
    rs.add_argument("--folds", type=int, default=4); rs.add_argument("--is-ratio", type=float, default=0.5)
    rs.add_argument("--embargo", type=int, default=None); rs.add_argument("--quick", action="store_true", help="skip ablation and grid")
    rs.add_argument("--out", default=None, help="output directory (default: <home>/research)")
    cp = sub.add_parser("compete", help="multi-engine OOS competition on identical candles with purged walk-forward and corrected statistics (research only)")
    cp.add_argument("symbol"); cp.add_argument("timeframe"); cp.add_argument("--days", type=int, default=None)
    cp.add_argument("--folds", type=int, default=4); cp.add_argument("--no-ml", action="store_true")
    cp.add_argument("--tests", type=int, default=6, help="number of challenger hypotheses for the Bonferroni correction")
    cp.add_argument("--refresh", action="store_true", help="refresh all required KuCoin candles and funding from exchange server time before OOS evaluation")
    cp.add_argument("--out", default=None)
    sub.add_parser("backup", help="online database backup")
    sub.add_parser("status", help="database & configuration status")
    f = sub.add_parser("filters", help="list / enable / disable / set / reset filters")
    f.add_argument("action", choices=["list", "enable", "disable", "set", "reset"]); f.add_argument("args", nargs="*")
    s = sub.add_parser("settings", help="get / set global settings")
    s.add_argument("action", choices=["list", "set"]); s.add_argument("args", nargs="*")
    a = ap.parse_args(argv)

    cfg = Config.load(a.home)
    from .app import bootstrap, run_all
    bootstrap(cfg)
    from .settings_store import GLOBAL_SCHEMA, SettingsStore
    store = SettingsStore(cfg.db_path)

    if a.cmd == "init":
        print(f"initialised {cfg.db_path}")
        for p in cfg.problems():
            print("WARNING:", p)
    elif a.cmd == "setup":
        from .setup_wizard import run as wizard
        return wizard(cfg.home, cfg)
    elif a.cmd == "run":
        run_all(cfg, not a.no_bot, not a.no_dashboard, not a.no_scanner)
    elif a.cmd == "scan-once":
        from .scanner import Scanner
        print(json.dumps(Scanner(cfg.db_path).run_once(), indent=2, default=str))
    elif a.cmd == "backtest":
        from .backtest.runner import run_and_store
        from .exchange.kucoin import KuCoinFuturesClient
        rep = run_and_store(cfg.db_path, KuCoinFuturesClient(), a.symbol.upper(), a.timeframe, a.days,
                            "walkforward" if a.walkforward else "backtest", a.folds,
                            progress=lambda i, n: print(f"  {i}/{n} bars", file=sys.stderr))
        out = {"run_id": rep["run_id"], "metrics": rep["metrics"]}
        if a.walkforward:
            out["folds"], out["overfitting"] = rep["folds"], rep["overfitting"]
        print(json.dumps(out, indent=2, default=str))
    elif a.cmd == "research":
        from pathlib import Path
        from .exchange.kucoin import KuCoinFuturesClient
        from .research.runner import research, write
        rep = research(cfg.db_path, KuCoinFuturesClient(), a.symbol.upper(), a.timeframe, a.days, a.folds, a.is_ratio, a.embargo,
                       with_ablation=not a.quick, with_grid=not a.quick, progress=lambda i, n: print(f"  {i}/{n} bars", file=sys.stderr))
        path = write(rep, Path(a.out) if a.out else cfg.home / "research")
        print(json.dumps({"file": str(path), "oos": rep["oos"], "verdict": rep["verdict"], "calibration_brier_skill": rep["calibration"].get("brier_skill"),
                          "proposal": (rep.get("proposal") or {}).get("status")}, indent=2, default=str))
    elif a.cmd == "compete":
        from pathlib import Path
        from .engines import competition as cpm
        rep = cpm.run(cfg.db_path, a.symbol.upper(), a.timeframe, a.days, a.folds, ml=not a.no_ml, n_tests=a.tests, refresh=a.refresh,
                      progress=lambda i, n: print(f"  {i}/{n} bars", file=sys.stderr))
        path = cpm.write(rep, Path(a.out) if a.out else cfg.home / "research")
        print(json.dumps({"file": str(path), "engines": cpm.summary(rep)}, indent=1, default=str))
    elif a.cmd == "backup":
        from . import db
        print(db.backup(cfg.db_path, cfg.backup_dir))
    elif a.cmd == "status":
        from . import db
        print(json.dumps(db.status(cfg.db_path), indent=2))
        for p in cfg.problems():
            print("WARNING:", p)
    elif a.cmd == "filters":
        actor = "cli"
        if a.action == "list":
            for fid, x in store.filters().items():
                print(f"{'ON ' if x['enabled'] else 'OFF'} {fid:20} {json.dumps(x['params'])}")
        elif a.action in ("enable", "disable"):
            for fid in a.args:
                store.update_filter(fid, actor, enabled=a.action == "enable")
                print(a.action + "d", fid)
        elif a.action == "set":
            if len(a.args) != 3:
                ap.error("filters set FILTER_ID PARAM VALUE")
            print(store.update_filter(a.args[0], actor, params={a.args[1]: a.args[2]})["params"])
        elif a.action == "reset":
            if a.args == ["all"]:
                store.reset_all(actor)
            for fid in a.args:
                if fid != "all":
                    store.reset_filter(fid, actor)
            print("reset", " ".join(a.args))
    elif a.cmd == "settings":
        if a.action == "list":
            for k, v in store.all().items():
                print(f"{k:24} {json.dumps(v)}")
        else:
            if len(a.args) < 2:
                ap.error("settings set KEY VALUE")
            k = a.args[0]
            v = a.args[1:] if GLOBAL_SCHEMA.get(k, {}).get("type") == "list" else a.args[1]
            print(k, "=", store.set(k, v, "cli"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
