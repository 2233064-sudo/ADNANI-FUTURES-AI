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
node --test test/*.test.js                # Worker + تطبیق دقیق با Python (Node 22: تست‌های یکپارچه SQLite هم اجرا می‌شوند)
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

پاسخ `/health` باید `"service":"adnani-kucoin-research-isolated"` و `"trading":"disabled"` داشته باشد. Migrationهای 0001 تا 0006 روی D1 ایزوله اجرا و در جدول `d1_migrations` ثبت شده‌اند، پس `migrations apply` آن‌ها را دوباره اجرا نمی‌کند.

- `0005_legacy_telegram_tables.sql`: جدول‌های رابط تلگرام قدیمی (`bot_admins`، `bot_users`، اشتراک‌ها، ...) که قبلاً بیرون از مخزن ساخته شده بودند. تمام دستورها `IF NOT EXISTS` هستند؛ روی D1 فعال که این جدول‌ها را دارد، هیچ تغییری ایجاد نمی‌کند. علت خطای `no such table: bot_admins` در محیط ایزوله همین بود.
- `0006_lifecycle_groups_cleanup.sql`: وضعیت مدیریتی سیگنال (لغو/نامعتبر)، رویدادهای چرخه عمر با شناسه یکتا، Triggerهای «سیگنال بسته دوباره باز نمی‌شود»، گروه‌ها، نقش‌ها، لاگ ارسال، اجراهای پاک‌سازی، نسخه‌های تنظیمات و Shadow. بازگشت: `migrations/rollback/0006_down.sql` (فقط دستی، پس از ثبت Bookmark؛ تست `0006 rollback` بازگشت دقیق شِما را بررسی می‌کند).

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

## راهنمای پنل مدیریت

- ورود: در ربات `/dashboard` (مدیر) یا `/panel` (هر نقش تعریف‌شده) لینک یک‌بارمصرف ۱۰ دقیقه‌ای می‌دهد. منوی پنل بر اساس نقش ساخته می‌شود و **هر درخواست در سرور** با جدول مجوزها (`cloudflare/src/groups.js` → `PERMS`) بررسی می‌شود؛ پنهان بودن دکمه تنها لایه امنیت نیست.
- نقش‌ها: مدیر ارشد (فقط از `ADMIN_TELEGRAM_IDS`)، مدیر، مدیر گروه (گروه خود و زیرگروه‌ها)، مدیر زیرگروه (فقط همان زیرگروه)، تحلیل‌گر (مشاهده، بک‌تست)، مشاهده‌گر (داشبورد و سیگنال‌ها).
- داشبورد: حالت «RESEARCH SIGNALS ONLY»، سلامت Cron، وضعیت KuCoin (429)، تلگرام، شمار سیگنال‌های باز/بسته/منقضی/لغوشده، جفت‌های دارای خطا، آخرین بک‌تست، NO TRADE و رد به دلیل داده ناقص، آخرین خطاها و دلایل اصلی رد.
- کیفیت سیگنال: بهترین سیگنال‌های فعال، کیفیت A، نزدیک انقضا، تضاد با تایم‌فریم بالاتر، ستاپ‌های امتیازدار ولی ردشده. برچسب کیفیت احتمال کالیبره نیست مگر گزارش پژوهشی `brier_skill > 0` نشان دهد.

## راهنمای گروه‌ها و زیرگروه‌ها

1. پنل → «گروه‌ها و زیرگروه‌ها» → نام و والد را وارد و «ساخت» را بزنید.
2. در صفحه گروه برای هر تنظیم یا «ارث‌بری» را تیک بزنید (مقدار از والد/سیستم) یا مقدار اختصاصی بدهید. ستون «منبع مقدار فعلی» نشان می‌دهد هر مقدار از کجا آمده است.
3. ترتیب وراثت: زیرگروه ← گروه والد ← پیش‌فرض سیستم. غیرفعال کردن والد، همه زیرگروه‌ها را از دریافت سیگنال بازمی‌دارد.
4. هر ذخیره یک نسخه جدید در `af_group_settings_history` می‌سازد (فقط‌افزودنی) و در audit ثبت می‌شود. ویرایش هم‌زمان با «version conflict» رد می‌شود.
5. اعضا: شناسه تلگرام را وارد کنید؛ هر کاربر فقط در یک گروه است. انتقال کاربر نیاز به دسترسی به هر دو گروه دارد. کاربر بدون گروه مثل قبل همه سیگنال‌های طرح اشتراکش را می‌گیرد.
6. ارسال: هر سیگنال برای هر کاربر فقط یک‌بار ارسال می‌شود (`af_delivery_log` یکتا). کاربرانی که فیلتر شده‌اند با دلیل ثبت می‌شوند. به‌روزرسانی‌ها (TP/SL/انقضا) فقط به کسانی می‌رسد که سیگنال را گرفته‌اند و هشدار آن نوع برایشان فعال است. `show_analysis=false` کارت خلاصه بدون تحلیل فیلترها می‌فرستد.
7. حذف گروه نرم است و تا وقتی زیرگروه یا عضو دارد انجام نمی‌شود.

## راهنمای پاک‌سازی

- پنل → «مدیریت و پاک‌سازی سیگنال‌ها». عملیات را تیک بزنید یا «اجرای پاک‌سازی هوشمند» را بزنید. ابتدا همیشه **پیش‌نمایش با تعداد** نمایش داده می‌شود؛ اجرا فقط با توکن همان پیش‌نمایش، توسط همان مدیر، در ۱۵ دقیقه ممکن است و دوبار اجرا نمی‌شود.
- سیگنال‌ها هرگز حذف نمی‌شوند (Trigger پایگاه داده). «پاک‌سازی» سیگنال یعنی آرشیو از فهرست‌ها؛ آمار عملکرد آرشیو را هم می‌شمارد. سیگنال باز هرگز آرشیو نمی‌شود.
- تکراری‌ها و سیگنال‌های قدیمی در فهرست فعال «نامعتبر» علامت می‌خورند (با دلیل و رویداد) ولی نتیجه واقعی‌شان همچنان برای آمار پیگیری می‌شود تا سوگیری بقا ایجاد نشود.
- حذف دائمی فقط برای کش و لاگ‌های قدیمی‌تر از دوره نگهداری است و تأیید دوم (تایپ `DELETE`) می‌خواهد. ۵۰۰ ثبت آخر لاگ اسکن همیشه نگه داشته می‌شود.
- دکمه «توقف عملیات» اجرای در حال انجام را بین بسته‌های ۲۰۰تایی متوقف می‌کند. تاریخچه هر اجرا با نتیجه در همان صفحه است.
- پاک‌سازی خودکار: تنظیم `auto_cleanup` (پیش‌فرض خاموش) روزی یک‌بار ساعت ۰۳ UTC عملیات `auto_cleanup_actions` را اجرا می‌کند. افزودن `purge_logs` به این فهرست رضایت صریح و ثبت‌شده برای حذف دائمی لاگ‌های قدیمی است.
- در تلگرام: `/cleanup` فقط عملیات آرشیو را با دکمه تأیید اجرا می‌کند.

## راهنمای تغییر فیلترها

1. پیش از تغییر: پنل → «نسخه‌های تنظیمات / Shadow» → «ذخیره نسخه» (مثلاً `baseline`).
2. تغییر را در «مدیریت فیلترها» یا «عملیات گروهی فیلترها» انجام دهید. عملیات گروهی و بازگشت به پیش‌فرض ابتدا خودکار یک نسخه پشتیبان می‌سازند و سپس همه تغییرات را یکجا اعمال می‌کنند.
3. ترجیحاً تغییر را مستقیم اعمال نکنید: نسخه جدید را ذخیره و «Shadow» کنید. Shadow روی همان کندل‌ها ارزیابی می‌شود ولی سیگنال صادر یا ارسال نمی‌کند؛ گزارش توافق در همان صفحه است.
4. اثر واقعی را با پژوهش OOS بسنجید (بخش بعد). فقط اگر وضعیت پیشنهاد `APPROVABLE_FOR_SHADOW` و Shadow هم پایدار بود، نسخه را «بازگردانی» کنید. برگشت: «بازگردانی» نسخه پشتیبان خودکار.
5. کنترل‌های کیفیت داده (کندل ناقص، شکاف، تأخیر بیش از ۱۵ دقیقه، کمتر از ۶۰ کندل) فیلتر نیستند و خاموش نمی‌شوند.

## پژوهش خارج از نمونه (OOS)

```bash
python -m adnani --home <HOME> research XBTUSDTM 1h --days 365 --folds 4
```

خروجی JSON در `<HOME>/research/` شامل: Walk-forward تثبیت‌شده با Purge و Embargo، نتایج IS و OOS جدا، حکم «edge_proven» با دلایل، تفکیک LONG/SHORT، بازار صعودی/نزولی/رنج، کیفیت، Fold، شمار TP/SL/انقضا، آمار تأیید هر فیلتر و جفت فیلترها، Ablation هر فیلتر، کالیبراسیون امتیاز با Brier، Monte Carlo و شبکه پایداری پارامتر. بهینه‌ساز فقط **پیشنهاد** می‌دهد (`applied: false`)؛ هیچ تنظیمی را تغییر نمی‌دهد.
