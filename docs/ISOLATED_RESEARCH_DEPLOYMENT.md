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

## Secrets

Never commit Telegram credentials or webhook secrets. After the first isolated Worker deployment, configure `TELEGRAM_BOT_TOKEN` and `WEBHOOK_SECRET` as Cloudflare Worker secrets on `adnani-kucoin-research-isolated`. Do not copy production secrets into GitHub files or logs. Telegram end-to-end verification remains pending until those secrets and the webhook are configured.

## Current status

- No merge, D1 migration, or Worker deployment has been performed.
- The active Worker and its D1 database have not been changed.
- GitHub Actions is currently failing before runner allocation (`runner_id=0`, no steps/logs). No application tests have run in those failed jobs.
- This system is research-only and must not place exchange orders.
