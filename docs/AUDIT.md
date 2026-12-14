# Audit log of the initial delivery (2026-12-14)

## Starting state
- `https://github.com/2233064-sudo/ADNANI-FUTURES-AI` returned **404**; the account had no repositories, so there was no existing code to audit or repair. With the owner's permission the repository was created (private) and the project was built from scratch.
- No Cloudflare project address or ID was provided and none was guessed; therefore **no Cloudflare resource was created or used**. The dashboard runs locally on Termux.
- The Termux directory `~/adnani-trade`, `.venv` and `instance/adnani_futures.db` on the user's phone were not accessible from the build environment. The installer never overwrites an existing `.env`, database or logs (it backs up a non-git directory before merging).

## Design choices and reasons
| Choice | Reason |
|---|---|
| Python stdlib + `requests` + `Flask` only | Installs on Termux without compilers (no numpy/pandas). |
| SQLite (WAL) | Matches the specified DB path; no server needed on Android. |
| Telegram long polling | No public HTTPS endpoint/webhook needed on a phone. |
| Public KuCoin endpoints only | Research-only requirement; no keys can leak or trade. |
| No liquidation filter | KuCoin has no reliable public liquidation feed; unofficial sources are forbidden. |
| Order-flow filters live-only | No public historical trade tape/OI history → they return NO_DATA in backtests instead of fabricated data. |
| Confidence = empirical win-rate lower bound | The spec forbids showing success rates without statistical evidence. |

## Known limitations
See README and docs/VALIDATION.md. Most important: with default settings the backtested strategy has **negative expectancy** on the tested data; it is a research tool, not a profitable system.

# Update 2026-12-14 – Cloudflare + GitHub only (no Termux)
- The owner asked that the system run only on Cloudflare and GitHub. Termux scripts (`scripts/termux_setup.sh`, `start.sh`, `backup.sh`) were removed; the Python package stays as the reference implementation and test oracle.
- Cloudflare account inspected read-only first. The existing live Worker `adnani-kucoin-staging` (bot, D1, cron) was found and upgraded in place; nothing was guessed. Account is on the Workers **Free** plan (CPU-limit settings rejected), so Python Workers / long server jobs are impossible → JS port + in-browser backtests.
- Parity: 360 bar-by-bar evaluations on a real XBTUSDTM fixture, 0 mismatches vs Python; backtest (14 trades) and 3-fold walk-forward identical.
- Bugs found during deployment testing and fixed: (1) `fetch` stored as an object property threw "Illegal invocation" in workerd; (2) `Referrer-Policy: no-referrer` made browsers send `Origin: null` on the login form → changed to `same-origin`; (3) KuCoin HTTP 429 from shared Cloudflare egress IPs → retry with server reset hints, pacing in the browser backtester.
- First live verification: cron heartbeat healthy, all 6 pairs evaluated on closed candles, first research signal issued (XBTUSDTM 1h SHORT) and delivered to the admin; 1-year in-browser backtest XBTUSDTM 1h (9,061 candles, 0 gaps): 186 trades, win 44.6 %, net −7.83 R, PF 0.91 → **no validated edge** with defaults.

### Update – Telegram UI (signal card + keyboard)
- Signal messages are now a compact bilingual HTML card (`signalCard` in `cloudflare/src/format.js`): header `🟢 LONG ⬆️` / `🔴 SHORT ⬇️`, copyable `<code>` levels with % distance, R:R and net R:R after costs, score + quality, statistical confidence (shows "Not validated" until ≥30 samples), position size at ≤1% risk, top agreeing filters with Persian names, opposing filters, Tehran + UTC bar-close time. All dynamic values are HTML-escaped.
- New persistent reply keyboard (`cloudflare/src/keyboards.js`) shared by the engine router and the membership UI: signals, active signals, performance, filters, settings, dashboard, backtest, pause/resume, errors (admin); feature-gated buttons for subscribers. Old button texts still route correctly.
- Admins receive the new keyboard and a preview of the active signal once after deploy (`announceUiUpgrade`, versioned in `af_kv`).
- Tests: `cloudflare/test/telegram_ui.test.js`; `npm test` now uses `node --test test/*.test.js` (directory form fails on Node 22).

## 2026-12-14 — More coins, display names, live monitoring, new Help

- Default/production symbols raised from 6 to 12 liquid USDT-M contracts (XBT, ETH, SOL, XRP, BNB, ZEC, HYPE, DOT, LINK, ADA, DOGE, SUI); hard caps 15 symbols / 30 pairs. Newly added symbols are verified against KuCoin `/api/v1/contracts/active` (status Open); nothing is guessed. Change recorded in `af_settings_audit`.
- User-facing names are `BTC-USDT`, `ETH-USDT`… (KuCoin's XBTUSDTM is shown as BTC). `/symbols add AVAX` accepts coin names.
- Cron evaluates 4 pairs/minute (24 pairs ⇒ up to ~6 min after candle close). Signals evaluated >15 min after close are rejected as stale. Manual scan re-evaluates at most 6 stale pairs.
- New "📡 رصد لحظه‌ای" button on active signals: on each press fetches KuCoin ticker, mark price and current klines (incl. forming candle) and shows price, distance to SL/TP, MFE/MAE and floating R. The floating R is **before costs and provisional**; official outcomes are still recorded only on closed candles.
- Help (user/admin) replaced with a usage guide ending in the management WhatsApp contact. NO-TRADE reasons are shown in Persian (stored audit text unchanged).
- Verified: 18/18 node tests, 236 passed / 1 skipped pytest, local E2E harness, production /health healthy, new coins evaluated.

## 2026-12-14 — Bot visual identity

- New brand assets in `cloudflare/brand/`: emblem (AI-generated, text-free "A" built from a green and a red candle, gold up-arrow, cyan monitoring arcs), 640×640 profile photo, 1280×720 welcome banner (lettering rendered in code with Vazirmatn/Inter, source in `banner.source.html`).
- `src/brand.js`: one-time (`brand:version`) setMyName, setMyDescription / setMyShortDescription (fa + en), setMyCommands (fa, en, admin chat scope) and setMyProfilePhoto (Bot API 9.4+). Images are embedded at build time (`brand.gen.js`, git-ignored) and the banner `file_id` is cached in `af_kv`.
- `/start` now sends the banner plus a structured HTML welcome (`src/welcome.js`). Outdated claims (15-minute timeframe, WATCH output, 24h volume ranking) were removed so the text matches what the engine actually does.
- Production verified: all 10 branding steps returned ok (af_logs id 11). Tests: 21/21 node, 236 passed / 1 skipped pytest.

## 2026-12-14 — Trader tools (research only, no order execution)
- `cloudflare/src/market.js` (new): 🌐 market overview (price, 24h %, turnover, OI, funding; official `/api/v1/contracts/{symbol}` per symbol, cached 60 s), 🔬 per-coin analysis built from the latest real `af_scan_log` row (filter contributions, setup score, blockers), 🧮 position sizing for active signals (risk ≤ 1 %, lot rounding by contract multiplier, approximate isolated-margin safe leverage capped at exchange max; fees/slippage excluded), 🔔 price alerts (`af_alerts`, max 10/user, checked each cron minute with `/api/v1/ticker`, ≤ 6 symbols/minute rotating), 🗓 daily admin report at 21:00 Tehran.
- Keyboards (KB_VERSION 4), help, bot command menu (BRAND_VERSION 2; name/photo not re-uploaded), `/market /coin /alert /alerts /size /report`, 🧮 button under live view.
- `migrations/0002_alerts.sql`. Tests: `test/market.test.js` (sizing math, caps, keyboard mapping) — node 25/25, pytest 236 passed / 1 skipped. Live E2E against real KuCoin data with mocked Telegram passed (incl. alert trigger, unknown symbol).
- Deployment status: NOT yet deployed (Cloudflare connector budget exhausted at commit time).
