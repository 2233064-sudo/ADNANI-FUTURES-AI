# ADNANI FUTURES AI

سامانهٔ **پژوهشی** تولید سیگنال برای قراردادهای دائمی **KuCoin USDT-M Futures** — اجرا فقط روی **Cloudflare Workers** (پلن رایگان) و کد در **GitHub**. بدون Termux، بدون سرور، بدون نصب روی گوشی.

> ⚠️ فقط سیگنال پژوهشی. هیچ سفارش واقعی، برداشت یا اجرای خودکار معامله وجود ندارد و هیچ API Key صرافی لازم نیست. نتایج بک‌تست عملکرد واقعی بازار نیست و هیچ سودی تضمین نمی‌شود.
> Research signals only – no orders, no withdrawals, no exchange keys. Backtests are not live performance. No profit is guaranteed.


## محل اصلی و واحد پروژه / Canonical project

**خودِ این مخزن GitHub محل اصلی پروژه است؛ خروجی ZIP یا بستهٔ جداگانه، تحویل نهایی محسوب نمی‌شود.**

- شاخهٔ پایدار و مرجع کد: `main`
- ورودی Cloudflare Worker: `cloudflare/src/index.js`
- منطق و سرویس‌های Worker: `cloudflare/src/`
- مهاجرت‌های پایگاه داده: `cloudflare/migrations/`
- آزمون‌های Worker: `cloudflare/test/`
- پیاده‌سازی مرجع و آزمون‌های Python: `adnani/` و فایل‌های آزمون ریشه
- گردش‌کارهای CI و انتشار: `.github/workflows/`
- معماری، امنیت، راه‌اندازی و ممیزی: `docs/`

تمام تغییرات نهایی باید در همین درخت پروژه، با حفظ اجزای موجود و از مسیر کنترل‌شدهٔ GitHub ثبت شوند. فایل ZIP صرفاً یک خروجی جانبی است و معیار تکمیل، سلامت یا انتشار پروژه نیست.


## وضعیت ممیزی و تحویل / Delivery audit

- گزارش فارسی وضعیت تحویل، نسخه‌های Worker، وضعیت D1، CI و موانع انتشار: [docs/FINAL_HANDOFF_STATUS_20270101_FA.md](docs/FINAL_HANDOFF_STATUS_20270101_FA.md).

## کجا اجرا می‌شود / Where it runs
| بخش | آدرس / منبع |
|---|---|
| ربات تلگرام | [@CryptoSignalPersianBot](https://t.me/CryptoSignalPersianBot) (webhook با Secret Token) |
| Worker فعال ربات تلگرام | `adnani-kucoin-staging` → https://adnani-kucoin-staging.tir140412.workers.dev |
| Worker پژوهشی جدا | `adnani-kucoin-research-isolated` (بدون توکن ربات اصلی) |
| داشبورد وب | `/dashboard` همان آدرس؛ ورود فقط با لینک یک‌بار مصرف از دستور `/dashboard` در ربات (فقط مدیر) |
| پایگاه داده | Cloudflare D1 `adnani-kucoin-staging` (جدول‌های جدید با پیشوند `af_`؛ جدول‌های قبلی کاربران/اشتراک‌ها دست‌نخورده) |
| زمان‌بندی | Cron هر ۱ دقیقه: ارزیابی جفت‌هایی که کندلشان بسته شده، ردیابی سیگنال‌های باز، ثبت Open Interest |
| کد | `cloudflare/` (Worker، JavaScript) · `adnani/` (پیاده‌سازی مرجع پایتون که موتور JS با آن بیت‌به‌بیت مقایسه می‌شود) |

## قابلیت‌ها / Features
- داده فقط از endpointهای عمومی و رسمی KuCoin Futures؛ فقط کندل بسته‌شده؛ اعتبارسنجی هر کندل و تشخیص گپ.
- ۲۰ فیلتر مستقل در ۶ لایه (ساختار بازار، SMC، پرایس اکشن، کمی، اندیکاتور، اردرفلو) — [docs/FILTERS.md](docs/FILTERS.md).
- مرکز کنترل فیلترها (داشبورد + تلگرام): روشن/خاموش، پارامترها، وزن، «الزامی»، بازنشانی، ذخیره در D1، Audit، نسخه‌بندی برای جلوگیری از تداخل هم‌زمان، نمایش آخرین ارزیابی/سهم/دلیل.
- خروجی سیگنال: جهت، Entry، SL، TP1/TP2، RR خالص پس از هزینه، Score/Quality، Confidence (فقط با ≥۳۰ نمونه واقعی، کران پایین Wilson؛ در غیر این صورت «Not validated»)، فیلترهای فعال، شناسه یکتا. سطوح در D1 با Trigger قفل‌اند.
- NO TRADE وقتی شرایط کافی نیست؛ جلوگیری از تکرار، تضاد، cooldown؛ ریسک حداکثر ۱٪ سرمایه فرضی، حداکثر ضرر روزانه، حداکثر معاملات هم‌زمان، سقف موقعیت هم‌جهت (چون جفت‌های کریپتو همبسته‌اند)، ترمز ضرر پیاپی، حداکثر افت سرمایه؛ کارمزد/اسلیپیج/فاندینگ.
- بک‌تست و Walk-forward روی داده واقعی KuCoin بدون look-ahead + تشخیص بیش‌برازش؛ در مرورگر مدیر اجرا می‌شود (همان کد موتور) چون پلن رایگان Cloudflare پردازش طولانی سرور را اجازه نمی‌دهد. نتایج در D1 ذخیره و معیارها در سرور دوباره محاسبه می‌شوند.
- داشبورد ۱۵ بخشی فارسی (RTL): داشبورد، اسکنر زنده، سیگنال‌ها، تاریخچه، فیلترها، استراتژی، ریسک، بک‌تست، عملکرد، تلگرام، کاربران و دسترسی‌ها، لاگ‌ها، پایگاه داده، وضعیت API، سلامت سیستم.

## دستورات تلگرام / Telegram commands
| Command | توضیح | دسترسی |
|---|---|---|
| /start | ثبت‌نام و منوی اصلی (پنل اشتراک موجود) | همه |
| /help | راهنما | همه |
| /status, /watchlist, /scan | وضعیت، آخرین تصمیم هر جفت، اسکن فوری | طبق طرح اشتراک |
| /signals, /active, /signal ID, /history, /performance | سیگنال‌ها و عملکرد | طبق طرح اشتراک |
| /dashboard | لینک ورود یک‌بار مصرف (۱۰ دقیقه) | مدیر |
| /filters, /filter ID, /enable ID, /disable ID, /set ID param value, /reset ID\|all | مدیریت فیلترها | مدیر |
| /settings, /set key value | تنظیمات موتور و ریسک | مدیر |
| /symbols [set ...], /timeframes [set ...] | نمادها و تایم‌فریم‌ها (حداکثر ۶ نماد، ۱۲ جفت) | مدیر |
| /pause, /resume | توقف/ادامه صدور سیگنال | مدیر |
| /backtest | نتایج + لینک بخش بک‌تست داشبورد | مدیر |
| /errors, /audit, /adduser ID admin, /removeuser ID | خطاها، تاریخچه تغییرات، مدیران | مدیر |

کیبورد دائمی مدیر شامل وضعیت رصد، اسکن، سیگنال‌ها، پاک‌سازی امن سیگنال‌های بسته‌شده، استراتژی الگو، بازگشت به فیلترها، داشبورد، کاربران، درخواست‌ها، تعرفه‌ها و ارسال پیام است. پاک‌سازی فقط با تأیید مدیر انجام می‌شود و سوابق عملکرد و سیگنال‌های فعال را حذف نمی‌کند. کلمات فارسی مثل «وضعیت»، «فیلترها»، «توقف» هم پذیرفته می‌شوند.

## استقرار / Deploy (فقط GitHub + Cloudflare)
- **ربات فعال تلگرام**: workflow `deploy-active-telegram.yml` پس از تغییرات `cloudflare/**` روی `main`، تست‌ها را اجرا می‌کند، مهاجرت‌های افزایشی D1 را اعمال می‌کند، Worker فعال `adnani-kucoin-staging` را منتشر می‌کند و سلامت Worker و Telegram Bot API را بررسی می‌کند. اجرای دستی نیز پشتیبانی می‌شود.
- **محیط پژوهشی جدا**: workflow `deploy-cloudflare.yml` فقط Worker `adnani-kucoin-research-isolated` و پایگاه داده جداگانه آن را منتشر می‌کند؛ به ربات اصلی متصل نیست.
- هر دو workflow فقط وقتی اجرا می‌شوند که متغیر `CLOUDFLARE_DEPLOY_ENABLED=true` باشد و Secretهای `CLOUDFLARE_API_TOKEN` و `CLOUDFLARE_ACCOUNT_ID` در GitHub تنظیم شده باشند.
- توکن تلگرام و WEBHOOK_SECRET فقط به‌صورت **Secret در Cloudflare** نگهداری می‌شوند و هرگز در کد یا GitHub نیستند.
- بازگشت به نسخه قبل: Cloudflare Dashboard → Workers → adnani-kucoin-staging → Deployments → Rollback.

جزئیات: [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md)

## تست‌ها / Tests
```bash
cd cloudflare && node build.mjs && node --test test/     # Worker: parity با پایتون، بک‌تست، واحد
python -m pytest -q                                       # پیاده‌سازی مرجع پایتون
```

## مستندات / Docs
[CLOUDFLARE](docs/CLOUDFLARE.md) · [ARCHITECTURE](docs/ARCHITECTURE.md) · [FILTERS](docs/FILTERS.md) · [SECURITY](docs/SECURITY.md) · [VALIDATION](docs/VALIDATION.md) · [AUDIT](docs/AUDIT.md)
