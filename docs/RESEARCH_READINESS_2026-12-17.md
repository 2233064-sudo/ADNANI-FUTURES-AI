# گزارش آمادگی پژوهشی — ۱۷ دسامبر ۲۰۲۶

همه اعداد این گزارش از اجرای واقعی در همین تاریخ به‌دست آمده‌اند. هیچ نتیجه‌ای از روی PRها یا گزارش‌های قبلی فرض نشده است.

## یکپارچه‌سازی PRها

همه PRهای ۱ تا ۹ از `main` (`a5e40c9`) منشعب شده بودند (PR ۷ روی PR ۵). ترتیب ادغام در `integration/research-ready-20261217`:
1 → 2 → 3 → 4 → 5 → 7 → 8 → 9 → 6. تعارض‌ها فقط در `cloudflare/src/service.js` و `cloudflare/test/unit.test.js` بود و با حفظ هر دو طرف حل شد.

نتیجه تست هر PR به‌تنهایی (Python 3.14 / Node 20، محلی):

| PR | Python | Node | ایراد |
|--|--|--|--|
| 1 | 236 pass | 28/28 | — |
| 2 | 241 pass | 27/28 | `round is not defined` در Walk-Forward نسخه JS (هر اجرای WF در Worker کرش می‌کرد) |
| 3 | 237 pass | 29/29 | — |
| 4 | 236 pass | 27/27 | — |
| 5 | 236 pass | 26/28 | فیلدهای Funding فقط در JS اضافه شده بود؛ تطبیق Python/JS شکسته بود |
| 6 | 240 pass | 25/25 | — |
| 7 | 237 pass | 27/30 | همان ایراد PR ۵ + Mock نادرست در تست Expiry |
| 8 | 252 pass | 24/25 | Fixture مرجع Python بازتولید نشده بود؛ 175 از 360 ارزیابی Net-RR ناهمخوان |
| 9 | 236 pass | 26/26 | — |

## اصلاحات این مرحله

- `fix(backtest)`: import تابع `round` در `cloudflare/src/backtest.js`.
- `fix(parity)`: افزودن `funding_paid` و `funding_price_basis` به معاملات بک‌تست Python.
- `test(parity)`: بازتولید Fixtureهای مرجع از Python؛ تطبیق 360/360 ارزیابی، بک‌تست و Walk-Forward.
- `test(expiry)`: Mock سازگار با D1 batch و کندل واقعی‌نما.
- `fix(backtest)`: اعتبارسنجی Funding در بک‌تست مرورگر (`bt-worker.js`) با همان `normalizeFundingHistory`.
- `test(safety)`: تست ایستا برای نبود کد سفارش/برداشت/امضا و GET-only بودن کلاینت KuCoin.
- `feat(metrics)`: Sortino، بیشترین ضرر متوالی، `sample_status = INSUFFICIENT_TRADES` زیر ۳۰ معامله؛ یکسان در Python و JS و نمایش در داشبورد.

## نتیجه نهایی تست‌ها روی شاخه یکپارچه

- Python: 264 passed, 1 skipped.
- Node: 51 فایل تست، همه pass؛ Syntax همه فایل‌های `dist/` و `web/` سالم.
- تطبیق Python/JS: 0 ناهمخوانی در 360 ارزیابی موتور سیگنال؛ بک‌تست و Walk-Forward دقیقاً برابر.
- Migrationهای 0001–0004 روی SQLite تازه و روی D1 ایزوله اجرا شدند.

## Walk-Forward واقعی (KuCoin، 1h، ۳۶۵ روز، ۴ Fold، فقط OOS)

| نماد | معاملات OOS | Win rate | Profit factor | Net R | Expectancy R | Max DD R (بدترین Fold) |
|--|--|--|--|--|--|--|
| XBTUSDTM | 35 | 40.0% | 0.917 | -1.439 | -0.041 | 6.438 |
| ETHUSDTM | 26 | 42.3% | 1.250 | +3.123 | +0.120 | 6.312 |
| SOLUSDTM | 43 | 41.9% | 1.186 | +3.832 | +0.089 | 3.337 |

جمع: 104 معامله OOS، Net حدود +5.5R (حدود +0.05R در هر معامله). نتایج بین Foldها ناپایدار است (مثلاً BTC از -6.2R تا +4.5R در Foldهای مختلف) و ETH پرچم `LOW SAMPLE` دارد. این شواهد برای ادعای لبه آماری کافی نیست. سیستم برای **پژوهش** قابل استفاده است، نه برای تصمیم معاملاتی واقعی.

## Cloudflare (خوانده‌شده از API)

- `adnani-kucoin-staging` واقعاً محیط فعال است: Cron هر دقیقه، D1 `9dfd90d1…` (حدود 8.8MB، 11 سیگنال). آخرین Deploy: 14 دسامبر 2026؛ در این مرحله دست نخورد.
- D1 فعال فقط شِمای 0001 را دارد و `d1_migrations` ندارد؛ پیش از انتشار کد جدید روی آن باید 0002–0004 اجرا شوند (راهنما در `OPERATIONS_FA.md`).
- Worker ایزوله `adnani-kucoin-research-isolated` ساخته شد، فقط به D1 `86944a48…` متصل، بدون Secret تلگرام. `/health` پاسخ `trading: disabled` می‌دهد؛ داشبورد بدون Session به Login هدایت می‌شود، API بدون Session خطای 401 و Webhook بدون Secret خطای 401 می‌دهد.

## مشکلات باقی‌مانده

1. GitHub Actions به‌دلیل Billing حساب اجرا نمی‌شود (Annotation رسمی GitHub). تا رفع آن تست‌ها فقط محلی تأیید شده‌اند.
2. Worker دیگر `adnani-futures-control-staging` (خارج از این مخزن) `TELEGRAM_BOT_TOKEN`، `GITHUB_TOKEN`، `WEBHOOK_SECRET` و `SETUP_SECRET` را به‌صورت plain_text نگه می‌دارد؛ باید Rotate و به Secret تبدیل شوند. `adnani-futures-control` هم Exception ثبت می‌کند.
3. فرض بازه Funding هشت‌ساعته در Net-RR؛ برخی قراردادهای KuCoin بازه متفاوت دارند. ارزش‌گذاری Funding با قیمت Open کندل (Proxy) انجام می‌شود و این در خروجی افشا شده است.
4. Order Flow و CVD فقط با داده Trade History محدود REST تقریب زده می‌شوند؛ تا داده معتبر وجود ندارد نباید وزن زیادی بگیرند.
5. ربات تلگرام روی محیط ایزوله تست زنده نشده است (عمداً توکن ندارد)؛ فرمان‌ها فقط با تست واحد بررسی شده‌اند.
6. «عملکرد به تفکیک نماد/تایم‌فریم» در بک‌تست به‌صورت اجرای جداگانه برای هر نماد موجود است، نه گزارش تجمیعی چندنمادی.
