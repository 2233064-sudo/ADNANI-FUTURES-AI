# راهنمای راه‌اندازی، نگهداری و بازیابی — ADNANI FUTURES AI

این سیستم فقط سیگنال پژوهشی تولید می‌کند. هیچ مسیر کدی برای ارسال سفارش، برداشت یا درخواست امضاشده به KuCoin وجود ندارد و تست‌های `tests/test_security_api.py` و `cloudflare/test/safety.test.js` این را در هر اجرا بررسی می‌کنند.

## محیط‌ها (وضعیت واقعی ۱۷ دسامبر ۲۰۲۶)

| نقش | Worker | D1 | Cron | Telegram |
|--|--|--|--|--|
| فعال (با وجود نام staging) | `adnani-kucoin-staging` | `adnani-kucoin-staging` / `9dfd90d1-2872-483d-97dd-f841d9362c6a` | هر ۱ دقیقه | ربات اصلی (Secret) |
| پژوهشی ایزوله | `adnani-kucoin-research-isolated` | `adnani-kucoin-research-isolated` / `86944a48-b6e0-47c8-a671-e84a32c35251` | هر ۱ دقیقه | ندارد (عمداً) |

قانون: هرگز از نام `staging` نتیجه نگیرید که محیط امن است. قبل از هر عملیات، `database_id` و نام Worker را بررسی کنید.

- `cloudflare/wrangler.toml` به محیط **فعال** اشاره می‌کند. اجرای `npx wrangler deploy` بدون `--config` روی محیط فعال منتشر می‌کند.
- `cloudflare/wrangler.research-staging.toml` فقط به محیط ایزوله اشاره می‌کند.
- GitHub Actions فقط با `--config wrangler.research-staging.toml` منتشر می‌کند و فقط وقتی متغیر `CLOUDFLARE_DEPLOY_ENABLED=true` در مخزن تعریف شده باشد (در حال حاضر تعریف نشده است).

## اجرای تست‌ها (پیش از هر انتشار)

```bash
pip install -r requirements-dev.txt
python -m pytest -q                       # هسته Python + تست‌های Migration و Deploy safety
cd cloudflare
node build.mjs
for f in dist/*.js dist/legacy/*.mjs web/*.js; do node --check "$f"; done
node --test test/*.test.js                # Worker + تطبیق دقیق با Python
```

اگر منطق Python تغییر کرد، Fixtureهای مرجع را بازتولید کنید و تفاوت را بازبینی کنید:

```bash
python cloudflare/test/gen_expected.py
python cloudflare/test/gen_expected_bt.py
```

نکته CI: در دسامبر ۲۰۲۶ تمام Jobهای GitHub Actions با پیام «recent account payments have failed or your spending limit needs to be increased» شروع نشدند. این خطای Billing است، نه شکست تست. تا رفع آن در Settings → Billing، تست‌ها را محلی اجرا کنید.

## انتشار روی محیط ایزوله

```bash
cd cloudflare && node build.mjs
npx wrangler d1 migrations apply adnani-kucoin-research-isolated --remote --config wrangler.research-staging.toml
npx wrangler deploy --config wrangler.research-staging.toml
curl -s https://adnani-kucoin-research-isolated.tir140412.workers.dev/health
```

پاسخ `/health` باید `"service":"adnani-kucoin-research-isolated"` و `"trading":"disabled"` داشته باشد. Migrationهای 0001 تا 0004 روی D1 ایزوله اجرا و در جدول `d1_migrations` ثبت شده‌اند، پس `migrations apply` آن‌ها را دوباره اجرا نمی‌کند.

ربات تلگرام: هرگز توکن ربات اصلی را به Worker ایزوله ندهید (Webhook ربات اصلی را می‌رباید). برای آزمایش یک ربات جدا از BotFather بسازید و فقط با Secret تنظیم کنید:

```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN --config wrangler.research-staging.toml
npx wrangler secret put WEBHOOK_SECRET --config wrangler.research-staging.toml
```

## انتشار روی محیط فعال (فقط با تصمیم صاحب پروژه)

D1 فعال جدول `d1_migrations` ندارد (Migrationها دستی اجرا شده‌اند) و فقط شِمای 0001 را دارد؛ جدول‌های 0002 (`af_alerts`)، 0003 (`af_signal_archive`) و ستون‌های 0004 (`expiry_bars`, `valid_until`) وجود ندارند. کد فعلی `main` به این‌ها نیاز دارد. ترتیب امن:

1. پشتیبان: `npx wrangler d1 export adnani-kucoin-staging --remote --output=backup-$(date +%F).sql` و ثبت Bookmark با `npx wrangler d1 time-travel info adnani-kucoin-staging`.
2. اجرای Migrationها: `npx wrangler d1 migrations apply adnani-kucoin-staging --remote` (0001 کاملاً `IF NOT EXISTS` است؛ 0004 ستون اضافه و سیگنال‌های فعال را Backfill می‌کند).
3. انتشار کد: `node build.mjs && npx wrangler deploy`.
4. بررسی `/health` و `/telegram-health`.

## پشتیبان‌گیری و بازیابی

- Time Travel در D1: بازیابی به هر دقیقه در ۷ روز اخیر (Free) یا ۳۰ روز (Paid): `npx wrangler d1 time-travel restore <DB> --timestamp=<RFC3339>`.
- خروجی SQL برای نگهداری بلندمدت: `npx wrangler d1 export <DB> --remote --output=backup.sql`.
- بازیابی در پایگاه خالی: `npx wrangler d1 execute <DB> --remote --file=backup.sql`.
- جدول `af_signals` با Trigger در برابر حذف و تغییر سطوح محافظت می‌شود؛ هرگز Triggerها را برای «پاک‌سازی» حذف نکنید. برای پاک کردن فهرست تلگرام از آرشیو (`af_signal_archive`) استفاده کنید.
- نسخه Python: `python -m adnani backup`.

## نگهداری دوره‌ای

- هفتگی: `/health` هر دو محیط (`cron.healthy` باید `true` باشد)، لاگ‌های `ERROR` در `af_logs`.
- قبل از هر تغییر منطق: تست کامل + بازتولید Fixture + بررسی diff Fixture.
- ارزیابی استراتژی فقط با Walk-Forward و فقط OOS. زیر ۳۰ معامله حل‌شده، `sample_status = INSUFFICIENT_TRADES` است و نباید نتیجه‌ای درباره لبه آماری گرفته شود.
- Secretها فقط در Cloudflare Secrets؛ هرگز در `wrangler.toml` یا GitHub.
