# Security

- **No trading capability.** Only public GET endpoints of KuCoin Futures are called. There is no code for orders, transfers or withdrawals and no place to enter exchange keys (enforced by `tests/test_security_api.py`).
- **Secrets** live only in `.env` (git-ignored, created with `chmod 600` by the installer). Telegram tokens are redacted from all log records (`RedactFilter`). `.env`, `instance/`, `logs/`, `*.db` are in `.gitignore`.
- **Dashboard**: binds to 127.0.0.1 by default; refuses to start without `DASHBOARD_PASSWORD` (≥10 chars) and `DASHBOARD_SECRET_KEY` (≥32 chars); constant-time password check; login rate-limit (5 failures / 15 min per IP); CSRF token on every POST; session cookie HttpOnly + SameSite=Strict; security headers (CSP, X-Frame-Options DENY, nosniff, no-referrer); open-redirect protection; all inputs validated against schemas.
- **Telegram**: allow-list by numeric user ID; roles admin/viewer; unknown users get no data; per-user rate limit (20 commands/min); long polling (no public webhook needed).
- **SQL**: all queries are parameterised.
- **Concurrency**: filter edits are versioned (optimistic locking); a stale edit is rejected instead of overwriting.
- **Do not expose the dashboard to the internet.** If remote access is ever required, put it behind an authenticated tunnel (e.g. Cloudflare Access) – nothing like that is configured by this project.
