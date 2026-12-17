# Isolated research deployment

## Safety boundary

The active Worker `adnani-kucoin-staging` is not an isolated test target. It receives production-like traffic and is bound to the existing primary D1 database `adnani-kucoin-staging`. Do not deploy this research branch to that Worker during validation.

The research CI/deploy workflow uses `cloudflare/wrangler.research-staging.toml`:

- Worker: `adnani-kucoin-research-isolated`
- D1: `adnani-kucoin-research-isolated`
- D1 UUID: `86944a48-b6e0-47c8-a671-e84a32c35251`

## Deployment gate

The deploy job runs only on `main` and only when repository variable `CLOUDFLARE_DEPLOY_ENABLED` is exactly `true`. Keep this variable unset/false until:

1. All required PR changes are reviewed and reconciled with current `main`.
2. Python and Cloudflare Node test suites have actually run and passed.
3. The isolated target, credentials and smoke-test plan are verified.

The deploy workflow repeats both test suites before applying pending D1 migrations and deploying the isolated Worker.

## Telegram isolation

**Never attach the production Telegram bot token to this isolated Worker.** The application calls Telegram `setWebhook` from its scheduled handler when both `TELEGRAM_BOT_TOKEN` and `WEBHOOK_SECRET` exist. Reusing the production token would move the production bot webhook to this Worker and disrupt the active bot.

Keep both Telegram secrets absent on the isolated Worker until a separate test bot is available. For Telegram end-to-end testing, create a separate test bot with its own token and a new random `WEBHOOK_SECRET`, then add those only to `adnani-kucoin-research-isolated`. Never commit credentials to GitHub or logs. Production bot credentials must remain exclusively on the active Worker.

## Verified status — 2026-12-18

- The isolated D1 was initially created empty. Read-only inspection now confirms migrations `0001` through `0007` are applied.
- The isolated D1 currently contains no `pattern:*` state keys; the new strategy has not yet been activated or written to this database.
- The isolated Worker is still on its previous deployed version. The current PR head has not been deployed.
- The active Worker, its primary D1, Telegram secrets and webhook have not been changed.
- GitHub Actions still fails before any step starts (`runner_id=0`, empty runner name, no steps). The source test suites have not been executed for this PR.
- Cloudflare Workers Builds reports that the account has not reached its build-minute limit, but the isolated Worker has no Workers Builds configuration and the account has no build tokens. This is not currently an available alternate deployment path.
- The PR is still a draft and is not merged. The feature branch is 124 commits ahead of and 4 commits behind `main`; it must be reconciled before a main-branch release.
- This system is research/Paper-only. No exchange orders may be placed.
