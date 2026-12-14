"""Signal / report rendering for Telegram (HTML parse mode) and plain text."""
from __future__ import annotations

import html
from datetime import datetime, timezone


def fmt_price(x: float | None) -> str:
    if x is None:
        return "-"
    a = abs(x)
    if a >= 1000:
        return f"{x:,.1f}"
    if a >= 1:
        return f"{x:,.4f}".rstrip("0").rstrip(".")
    return f"{x:.8f}".rstrip("0").rstrip(".")


def ts_utc(ms: int | None) -> str:
    if not ms:
        return "-"
    return datetime.fromtimestamp(ms / 1000, timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


def signal_message(s: dict, html_mode: bool = True) -> str:
    e = html.escape if html_mode else (lambda x: x)
    b = (lambda x: f"<b>{x}</b>") if html_mode else (lambda x: x)
    long_ = s["direction"] == "LONG"
    head = "🟢 LONG ⬆️" if long_ else "🔴 SHORT ⬇️"
    conf = s.get("confidence") or {}
    risk = s.get("risk") or {}
    reasons = s.get("reasons") or []
    confirming = [f["name"] for f in (s.get("filters") or [])
                  if f.get("status") == "OK" and f.get("vote") == (1 if long_ else -1)]
    lines = [
        b(head),
        "",
        f"Symbol: {b(e(s['symbol']))}",
        f"Timeframe: {e(s['timeframe'].upper())}",
        f"Entry: {fmt_price(s['entry'])}",
        f"Stop Loss: {fmt_price(s['stop_loss'])}",
        f"Take Profit 1: {fmt_price(s['tp1'])}",
    ]
    if s.get("tp2"):
        lines.append(f"Take Profit 2: {fmt_price(s['tp2'])}")
    lines += [
        f"Risk/Reward: 1:{s['rr']:.2f} to TP1 | net blended ≈ {risk.get('net_rr_blended') or 0:.2f}",
        f"Confidence: {e(conf.get('label', 'Not validated'))}",
        f"Setup Score: {s['setup_score']:.1f}/100",
        f"Signal Quality: {e(s['quality'])}",
        f"Position (1% risk on {risk.get('equity', 0):,.0f} USDT): {risk.get('lots', '-')} contracts",
        "",
        b("Reason:"),
    ]
    lines += [f"• {e(r)}" for r in reasons[:4]]
    lines += ["", b("Active Filters:"), e(", ".join(confirming) or "-"), "",
              f"Signal ID: <code>{e(s['id'])}</code>" if html_mode else f"Signal ID: {s['id']}",
              f"Time: {ts_utc(s['bar_time'])} bar close",
              "⚠️ Research signal only - not financial advice. No orders are placed."]
    return "\n".join(lines)


STATUS_FA = {"ACTIVE": "فعال", "TP1_OPEN": "TP1 خورد - باز", "SL": "حد ضرر", "TP1_BE": "TP1 + سربه‌سر",
             "TP1_TP2": "TP1 + TP2", "TP1": "TP1", "EXPIRED": "منقضی", "TP1_EXPIRED": "TP1 + منقضی"}


def signal_update_message(s: dict) -> str:
    st = s["status"]
    r = s.get("result_r")
    tail = f" | نتیجه: {r:+.2f}R" if r is not None else ""
    return f"🔔 <b>{html.escape(s['id'])}</b>\n{s['symbol']} {s['direction']} → {STATUS_FA.get(st, st)} ({st}){tail}"
