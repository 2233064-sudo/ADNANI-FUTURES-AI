# ADNANI FUTURES AI

سامانهٔ **پژوهشی** تولید سیگنال برای قراردادهای دائمی **KuCoin USDT-M Futures**.
Research-only signal engine for KuCoin USDT-M perpetual futures.

> ⚠️ این سیستم فقط سیگنال پژوهشی تولید می‌کند. هیچ سفارش واقعی ارسال نمی‌شود، هیچ برداشتی انجام نمی‌شود و هیچ API Key معاملاتی لازم نیست. نتایج بک‌تست عملکرد واقعی بازار نیست و هیچ سودی تضمین نمی‌شود.
> This system never places orders or withdrawals and needs no exchange API keys. Backtest results are not live performance. No profit is guaranteed.

## قابلیت‌ها / Features
- داده فقط از endpointهای عمومی و رسمی KuCoin Futures (کندل بسته‌شده، قرارداد، Open Interest، فاندینگ، معاملات اخیر).
- ۲۰ فیلتر مستقل در ۶ لایه: ساختار بازار، SMC، پرایس اکشن، کمی/ریاضی، اندیکاتور، اردرفلو — جزئیات: [docs/FILTERS.md](docs/FILTERS.md)
- مرکز کنترل فیلترها در داشبورد و تلگرام: فعال/غیرفعال، پارامترها، وزن، «الزامی»، بازنشانی، لاگ ممیزی، کنترل هم‌زمانی (نسخه‌بندی).
- خروجی سیگنال: جهت، ورود، حد ضرر، TP1/TP2، RR خالص (پس از کارمزد و اسلیپیج)، کیفیت، فیلترهای فعال، شناسه یکتا. سطوح سیگنال در دیتابیس با Trigger غیرقابل‌تغییرند.
- «اطمینان» فقط از آمار واقعی (حداقل ۳۰ نمونه، کران پایین Wilson). در غیر این صورت «Not validated» نمایش داده می‌شود.
- مدیریت ریسک: حداکثر ۱٪ سرمایه فرضی در هر معامله، حداکثر ضرر روزانه، حداکثر معاملات هم‌زمان، حداکثر افت سرمایه، کارمزد/اسلیپیج/فاندینگ.
- بک‌تست بدون look-ahead، Walk-forward با بهینه‌سازی درون‌نمونه و ارزیابی برون‌نمونه، تشخیص بیش‌برازش، و ردیابی Forward سیگنال‌های زنده.
- ربات تلگرام دوزبانه با نقش admin/viewer، و داشبورد وب با ۱۵ بخش (فقط روی 127.0.0.1).

## نصب روی Termux / Install on Termux
۱. در تلگرام به **@BotFather** پیام دهید، `/newbot` را بزنید و توکن ربات را کپی کنید.
۲. در Termux (ریپازیتوری خصوصی است، پس یک‌بار ورود به GitHub لازم است):
```bash
pkg install -y git gh
gh auth login                       # GitHub.com → HTTPS → Login with a web browser
gh repo clone 2233064-sudo/ADNANI-FUTURES-AI ~/adnani-trade
bash ~/adnani-trade/scripts/termux_setup.sh
```
اسکریپت توکن را (مخفی) می‌پرسد، با تلگرام بررسی می‌کند، رمز داشبورد را می‌سازد و نشان می‌دهد و سیستم را اجرا می‌کند.
۳. یک کد یک‌بارمصرف در Termux نمایش داده می‌شود؛ آن را به ربات بفرستید: `/start CODE` — شما مدیر می‌شوید و سیگنال‌ها برایتان ارسال می‌شود.

دفعات بعد: `bash ~/adnani-trade/scripts/start.sh` · داشبورد: `http://127.0.0.1:8080` در مرورگر همان گوشی.

## اجرا / Running
```bash
cd ~/adnani-trade && . .venv/bin/activate
python -m adnani init                      # migrations + default settings
python -m adnani setup                     # interactive: Telegram token + dashboard password
python -m adnani run                       # scanner + bot + dashboard
python -m adnani run --no-bot              # without Telegram
python -m adnani scan-once                 # one cycle, prints decisions
python -m adnani backtest XBTUSDTM 1h --days 365
python -m adnani backtest XBTUSDTM 1h --days 365 --walkforward --folds 4
python -m adnani filters list | enable rsi | disable rsi | set rsi period 21 | reset rsi
python -m adnani settings list | set min_score 35 | set symbols XBTUSDTM ETHUSDTM
python -m adnani backup
python -m adnani status
python -m pytest -q                        # tests (pip install -r requirements-dev.txt)
```

## دستورات تلگرام / Telegram commands
| Command | فارسی | Role |
|---|---|---|
| /start, /help | شروع، راهنما | all |
| /status | وضعیت سیستم | viewer |
| /signals, /active, /signal ID | سیگنال‌ها، سیگنال‌های باز، جزئیات | viewer |
| /performance | عملکرد forward/backtest | viewer |
| /backtest [SYMBOL TF DAYS] | لیست یا اجرای بک‌تست | admin to run |
| /filters, /filter ID | فیلترها | viewer |
| /enable ID, /disable ID, /set ID PARAM VALUE, /reset ID\|all | مدیریت فیلتر | admin |
| /settings [set KEY VALUE] | تنظیمات | admin to change |
| /symbols [add\|remove\|set ...], /timeframes [set ...] | نمادها و تایم‌فریم‌ها | admin to change |
| /pause, /resume | توقف/ادامه اسکنر | admin |
| /errors, /users, /adduser ID [role], /removeuser ID | خطاها و کاربران | admin |

کاربر ناشناس هیچ دسترسی‌ای ندارد؛ فرمان /start فقط شناسه عددی او را نشان می‌دهد تا مدیر او را اضافه کند.

## مستندات / Docs
[ARCHITECTURE](docs/ARCHITECTURE.md) · [FILTERS](docs/FILTERS.md) · [SECURITY](docs/SECURITY.md) · [VALIDATION](docs/VALIDATION.md) · [AUDIT](docs/AUDIT.md)
