# Isolated research deployment

## Safety boundary

The active Worker `adnani-kucoin-staging` is not an isolated test target. It currently receives 100% of its Worker traffic and is bound to the existing D1 database `adnani-kucoin-staging`. Do not deploy this project to that Worker during validation.

The research CI/deploy workflow uses `cloudflare/wrangler.research-staging.toml` instead:

- Worker: `adnani-kucoin-research-isolated`
- D1: `adnani-kucoin-research-isolated`
- D1 UUID: `86944a48-b6e0-47c8-a671-e84a32c35251`

The isolated D1 database was created empty. It has not received migrations or application data.

## Deployment gate

The deploy job runs only on `main` and only when the repository variable `CLOUDFLARE_DEPLOY_ENABLED` is exactly `true`. Keep this variable unset/false until:

1. All required PRs are reviewed and merged in dependency order.
2. Python and Cloudflare Node test suites have actually run on GitHub-hosted runners and passed.
3. The isolated target configuration and secrets are verified.

The deploy workflow repeats both test suites before applying D1 migrations and deploying the isolated Worker.

## Telegram isolation

**Never attach the production Telegram bot token to this isolated Worker.** The application automatically calls Telegram `setWebhook` from its scheduled handler when both `TELEGRAM_BOT_TOKEN` and `WEBHOOK_SECRET` exist. Reusing the production token would move the production bot webhook to this Worker and disrupt the active bot.

For now, leave both Telegram secrets absent on the isolated Worker. If Telegram end-to-end testing is needed later, create a separate test bot with its own token and a new random `WEBHOOK_SECRET`, then add those as Cloudflare Worker secrets only to `adnani-kucoin-research-isolated`. Never commit credentials to GitHub or logs. Production bot credentials must remain exclusively on the production Worker.

## Current status

- No merge, D1 migration, or Worker deployment has been performed.
- The active Worker and its D1 database have not been changed.
- GitHub Actions is currently failing before runner allocation (`runner_id=0`, no steps/logs). No application tests have run in those failed jobs.
- This system is research-only and must not place exchange orders.
