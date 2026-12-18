# Cloudflare deployment (Workers Free plan)

## Resources (discovered in the account, not guessed)
| Resource | Value |
|---|---|
| Active Telegram Worker | `adnani-kucoin-staging` (`https://adnani-kucoin-staging.tir140412.workers.dev`) |
| Isolated research Worker | `adnani-kucoin-research-isolated` (separate D1; no production Telegram token) |
| D1 | `adnani-kucoin-staging` (`9dfd90d1-2872-483d-97dd-f841d9362c6a`), binding `DB` |
| Cron | `*/1 * * * *` |
| Vars | `ADMIN_TELEGRAM_IDS`, `PUBLIC_BASE_URL` |
| Secrets (Cloudflare only) | `TELEGRAM_BOT_TOKEN`, `WEBHOOK_SECRET` |

This Worker already ran the live bot (@CryptoSignalPersianBot) with a membership/subscription panel. It was **upgraded in place**: the subscription UI module (`src/legacy/telegram-ui.mjs`) is kept unmodified and all its tables/data are preserved; the old Supertrend scanner (`worker.mjs`) was retired and replaced by the ADNANI engine. A full copy of the previous code was taken before deploying and Cloudflare keeps previous versions for rollback. Old tables (`scan_runs`, `scan_items`, `signal_events`, …) are kept read-only for history; the new engine writes only `af_*` tables.

Other Workers in the account (`adnani-futures-control`, `adnani-futures-control-staging`, `adnani-paper-gate-staging`, …) were **not modified**. Security note: `adnani-futures-control-staging` stores TELEGRAM_BOT_TOKEN, GITHUB_TOKEN, SETUP_SECRET, WEBHOOK_SECRET and TELEGRAM_CHAT_ID as *plain-text* variables; convert them to Secrets (Settings → Variables → Encrypt) or delete that Worker if unused. `adnani-futures-control` uses Toobit + Workers AI and is not part of this KuCoin-only system.

## Request flow
```
Telegram ──POST /telegram (X-Telegram-Bot-Api-Secret-Token)──> src/telegram.js (engine commands)
                                                       └─ otherwise ─> legacy/telegram-ui.mjs (registration, plans, broadcasts)
Cron (1 min) ─> service.tick(): D1 lease lock → OI snapshot (1 symbol) → track ≤2 active pairs → evaluate ≤2 pairs whose bar closed ≥20 s ago
                └─ new signal / status change → Telegram to admins (+ subscribers with the "signals" feature if notify_subscribers=true)
Admin browser ─> /dashboard (cookie session) ─> /api/* (CSRF header + Origin check, rate-limited)
             └─ Web Worker /assets/bt-worker.js runs /assets/engine/*.js (same modules as the server) on candles
                fetched through /api/market/* (read-only proxy of public KuCoin endpoints) → POST /api/backtests
```

## Free-plan constraints and how they are handled
| Limit | Handling |
|---|---|
| 10 ms CPU per invocation | Engine ≈1 ms per evaluation; max 2 pairs per cron tick; `history_bars` ≤ 600; backtests run in the admin's browser |
| 50 subrequests per invocation | shared per-tick data cache, ≤ 6 symbols / 12 pairs |
| KuCoin per-IP quota on shared Cloudflare egress IPs (HTTP 429) | retries honour `gw-ratelimit-reset` / `Retry-After`; a missing candle means NO TRADE and retry next minute, never a guess |
| No Python Workers on this plan | JavaScript port, verified bar-by-bar against the Python reference (`cloudflare/test/parity.test.js`) |

## Deploy
Two separate GitHub Actions workflows are used so research releases cannot silently replace the Telegram bot:

- **Active Telegram bot**: `.github/workflows/deploy-active-telegram.yml` targets `wrangler.toml` → `adnani-kucoin-staging` and its active D1 database. It runs Python tests, builds the Worker, checks JavaScript syntax, runs all Node tests, applies additive migrations, deploys, then checks `/health` and `/telegram-health` including the expected Telegram bot identity and webhook state.
- **Isolated research environment**: `.github/workflows/deploy-cloudflare.yml` targets `wrangler.research-staging.toml` → `adnani-kucoin-research-isolated` and its separate D1 database. It does not receive or use the production Telegram bot token.

Both workflows require repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, and the repository variable `CLOUDFLARE_DEPLOY_ENABLED=true`. `wrangler deploy` preserves existing Worker secrets. Migrations are additive and idempotent (`CREATE … IF NOT EXISTS`).

## Dashboard login
Send `/dashboard` to the bot (admin only). The bot returns a random 256-bit one-time link valid 10 minutes (only its SHA-256 is stored). Opening it shows a button; the token is consumed only on POST so link previews cannot burn it. Session: HttpOnly, Secure, SameSite=Strict cookie, 12 h, CSRF token required on every write.
