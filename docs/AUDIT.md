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
