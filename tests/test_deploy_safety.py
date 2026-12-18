from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / ".github" / "workflows" / "deploy-cloudflare.yml"
CONFIG = ROOT / "cloudflare" / "wrangler.research-staging.toml"


def test_deploy_workflow_keeps_explicit_main_branch_kill_switch():
    workflow = WORKFLOW.read_text(encoding="utf-8")
    assert "github.ref == 'refs/heads/main'" in workflow
    assert "vars.CLOUDFLARE_DEPLOY_ENABLED == 'true'" in workflow
    assert "workflow_dispatch:" in workflow
    # Main remains protected by its kill-switch; only the named branch may reach
    # the isolated research config, never the active Telegram Worker.
    assert "if: ${{ (github.ref == 'refs/heads/main' && vars.CLOUDFLARE_DEPLOY_ENABLED == 'true') || github.ref == 'refs/heads/fix/pattern-zero-signals-isolated-20261219' }}" in workflow
    assert "branches: [main, fix/pattern-zero-signals-isolated-20261219]" in workflow
    assert "Verify isolated Worker bindings before deployment" in workflow
    assert "if(b.some(v=>v.type===\"secret_text\"))process.exit(1);" in workflow


def test_deploy_targets_only_the_isolated_research_worker_and_database():
    workflow = WORKFLOW.read_text(encoding="utf-8")
    config = CONFIG.read_text(encoding="utf-8")
    assert workflow.count("wrangler.research-staging.toml") >= 2
    assert "d1 migrations apply adnani-kucoin-research-isolated" in workflow
    assert "wrangler@4 deploy --config wrangler.research-staging.toml" in workflow
    assert 'name = "adnani-kucoin-research-isolated"' in config
    assert 'database_name = "adnani-kucoin-research-isolated"' in config
    assert 'database_id = "86944a48-b6e0-47c8-a671-e84a32c35251"' in config
    assert "9dfd90d1-2872-483d-97dd-f841d9362c6a" not in config
    assert 'name = "adnani-kucoin-staging"' not in config


def test_deploy_runs_both_test_suites_before_any_remote_mutation():
    workflow = WORKFLOW.read_text(encoding="utf-8")
    py = workflow.index("python -m pytest -q")
    js = workflow.index("node --test test/*.test.js")
    migration = workflow.index("d1 migrations apply")
    deploy = workflow.index("wrangler@4 deploy")
    assert py < migration
    assert js < migration
    assert migration < deploy


def test_isolated_worker_does_not_reuse_production_telegram_bot():
    config = CONFIG.read_text(encoding="utf-8")
    source = (ROOT / "cloudflare" / "src" / "index.js").read_text(encoding="utf-8")
    docs = (ROOT / "docs" / "ISOLATED_RESEARCH_DEPLOYMENT.md").read_text(encoding="utf-8")
    assert "TELEGRAM_BOT_TOKEN =" not in config
    assert "WEBHOOK_SECRET =" not in config
    assert "TELEGRAM_BOT_TOKEN" in source and "setWebhook" in source
    assert 'SERVICE_NAME = "adnani-kucoin-research-isolated"' in config
    assert 'service: env.SERVICE_NAME || "adnani-kucoin-staging"' in source
    assert "Never attach the production Telegram bot token" in docs
    assert "separate test bot" in docs
