const MAIN = {
  keyboard: [
    [{ text: "👤 اشتراک من" }, { text: "💎 طرح‌ها" }],
    [{ text: "🆘 راهنما" }]
  ],
  resize_keyboard: true,
  is_persistent: true
};
const ADMIN = {
  keyboard: [
    [{ text: "📡 وضعیت رصد" }, { text: "🔎 اسکن اکنون" }],
    [{ text: "🎯 فهرست پایش" }, { text: "🕘 تاریخچه" }],
    [{ text: "📊 بررسی سیگنال‌ها" }],
    [{ text: "👥 کاربران" }, { text: "🛂 درخواست‌ها" }],
    [{ text: "💎 تعرفه‌ها" }, { text: "📣 ارسال پیام" }],
    [{ text: "🆘 راهنما" }]
  ],
  resize_keyboard: true,
  is_persistent: true
};
const now = () => new Date().toISOString();
function formatPrice(value,currency) {
  const amount=currency==="IRR"?Number(value):Number(value)/100;
  return new Intl.NumberFormat("fa-IR",{maximumFractionDigits:2}).format(amount)+" "+currency;
}
const adminSet = env => new Set(String(env.ADMIN_TELEGRAM_IDS || "").split(",").map(x => x.trim()).filter(Boolean));
const isAdmin = async (env, id) => adminSet(env).has(String(id)) || Boolean(await env.DB.prepare("SELECT 1 FROM bot_admins WHERE telegram_user_id=?").bind(String(id)).first());
async function send(env, chat, text, markup) {
  const r = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true, ...(markup ? { reply_markup: markup } : {}) })
  });
  const j = await r.json();
  if (!r.ok || !j.ok) throw new Error("Telegram send failed");
  return j.result;
}
async function answer(env, id, text) {
  await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/answerCallbackQuery", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ callback_query_id: id, text: text || "" })
  });
}
async function audit(env, admin, action, target, details) {
  await env.DB.prepare("INSERT INTO admin_audit_log (admin_telegram_user_id,action,target_ref,details_json,created_at) VALUES (?,?,?,?,?)")
    .bind(String(admin), action, target == null ? null : String(target), JSON.stringify(details || {}), now()).run();
}
async function state(env, id, name, payload) {
  await env.DB.prepare("INSERT INTO telegram_ui_state (telegram_user_id,state,payload_json,updated_at) VALUES (?,?,?,?) ON CONFLICT(telegram_user_id) DO UPDATE SET state=excluded.state,payload_json=excluded.payload_json,updated_at=excluded.updated_at")
    .bind(String(id), name, JSON.stringify(payload || {}), now()).run();
}
async function getState(env, id) {
  const r = await env.DB.prepare("SELECT state,payload_json FROM telegram_ui_state WHERE telegram_user_id=?").bind(String(id)).first();
  if (!r) return null;
  try { return { name:r.state, data:JSON.parse(r.payload_json || "{}") }; } catch { return null; }
}
async function clearState(env,id) { await env.DB.prepare("DELETE FROM telegram_ui_state WHERE telegram_user_id=?").bind(String(id)).run(); }
async function register(env,m) {
  const id=String(m.from.id), chat=String(m.chat.id), t=now();
  await env.DB.prepare("INSERT INTO bot_users (telegram_user_id,chat_id,username,first_name,status,joined_at,updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(telegram_user_id) DO UPDATE SET chat_id=excluded.chat_id,username=excluded.username,first_name=excluded.first_name,status=CASE WHEN excluded.status='ACTIVE' THEN 'ACTIVE' ELSE bot_users.status END,updated_at=excluded.updated_at")
    .bind(id,chat,m.from.username || null,m.from.first_name || null,adminSet(env).has(id) ? "ACTIVE" : "PENDING",t,t).run();
  if (adminSet(env).has(id)) await env.DB.prepare("INSERT OR IGNORE INTO bot_admins (telegram_user_id,chat_id,claimed_at) VALUES (?,?,?)").bind(id,chat,t).run();
}
async function status(env,chat,keyboard) {
  const r=await env.DB.prepare("SELECT completed_at,scanned_count,eligible_count,universe_count,batch_offset,status FROM scan_runs ORDER BY id DESC LIMIT 1").first();
  const w=await env.DB.prepare("SELECT COUNT(*) AS n FROM latest_watchlist").first();
  const ts=r?Date.parse(r.completed_at):NaN;
  const age=Number.isFinite(ts)?Math.max(0,Math.floor((Date.now()-ts)/60000)):null;
  const fresh=!!r&&(r.status==="COMPLETED"||r.status==="COMPLETED_WITH_GAPS")&&age!==null&&age<=3;
  const next=Number.isFinite(ts)?new Date(Math.ceil((Date.now()+1)/60000)*60000).toISOString():"پس از اولین اسکن";
  const universe=Number(r?.universe_count||100),batch=Number(r?.scanned_count||0);
  const active=await env.DB.prepare("SELECT COUNT(*) AS n FROM signal_events WHERE status IN ('MONITORING','PENDING','STARTED')").first();
  const rotatingPerBatch=Math.max(1,batch-Math.min(4,Number(active?.n||0)));
  const minutes=Math.ceil(universe/rotatingPerBatch);
  await send(env,chat,"📡 وضعیت رصد KuCoin Futures\n"+(!r?"⚪ هنوز اسکن ثبت نشده":r.status==="COMPLETED_WITH_GAPS"&&age!==null&&age<=8?"🟠 رصد فعال، اما بعضی نمادها خطای داده داشتند":fresh?"🟢 رصد فعال و داده تازه":"🟠 بسته اخیر دارای خطا یا داده قدیمی")+
    "\nآخرین بسته: "+(r?.completed_at||"نامشخص")+"\nسن داده: "+(age===null?"نامشخص":age+" دقیقه")+
    "\nقراردادهای واجد شرایط KuCoin: "+(r?.eligible_count??0)+"\nیونیورس منتخب در صف: "+universe+
    "\nبررسی‌شده در آخرین بسته: "+batch+"\nموارد WATCH فعلی: "+(w?.n??0)+
    "\nچرخش کامل یونیورس: حدود "+minutes+" دقیقه"+
    "\nبسته بعدی مورد انتظار: "+next+
    "\nهر دقیقه یک بسته بررسی می‌شود؛ حداکثر ۴ سیگنال فعال برای پیگیری اولویت‌دار. یک دور کامل یونیورس معمولاً حدود ۹ تا ۱۳ دقیقه طول می‌کشد. این سامانه استریم لحظه‌ای دائمی نیست.",keyboard);
}
async function plans(env,chat,userId) {
  const r=await env.DB.prepare("SELECT id,title,description,price_minor,currency,duration_days FROM subscription_plans WHERE is_active=1 ORDER BY price_minor,id").all();
  const keyboard=userId?(await isAdmin(env,userId)?ADMIN:userKeyboard(await userFeatures(env,userId))):MAIN;
  if (!(r.results||[]).length) return send(env,chat,"فعلاً طرح فعالی وجود ندارد.",keyboard);
  for (const p of r.results) await send(env,chat,"💎 "+p.title+"\n"+(p.description||"")+"\nتعرفه: "+formatPrice(p.price_minor,p.currency)+"\nمدت: "+p.duration_days+" روز",{
    inline_keyboard:[[{text:"درخواست عضویت در این طرح",callback_data:"plan:"+p.id}]]
  });
}
async function userFeatures(env,id) {
  const r=await env.DB.prepare("SELECT p.features_json FROM user_subscriptions s JOIN subscription_plans p ON p.id=s.plan_id WHERE s.telegram_user_id=? AND s.status='ACTIVE' AND s.expires_at>? ORDER BY s.expires_at DESC LIMIT 1").bind(String(id),now()).first();
  if(!r)return new Set();
  try{return new Set(JSON.parse(r.features_json||"[]"));}catch{return new Set();}
}
function userKeyboard(features) {
  const rows=[
    [{text:"📡 وضعیت رصد"},{text:"🔎 اسکن اکنون"}],
    [{text:"🎯 فهرست پایش"},{text:"🕘 تاریخچه"}],
    [{text:"📊 بررسی سیگنال‌ها"}],
    [{text:"👤 اشتراک من"},{text:"💎 طرح‌ها"}],
    [{text:"🆘 راهنما"}]
  ];
  if(!features.has("manual_scan")) rows[0]=rows[0].filter(x=>x.text!=="🔎 اسکن اکنون");
  if(!features.has("status")) rows[0]=rows[0].filter(x=>x.text!=="📡 وضعیت رصد");
  if(!features.has("watchlist")) rows[1]=rows[1].filter(x=>x.text!=="🎯 فهرست پایش");
  if(!features.has("history")) rows[1]=rows[1].filter(x=>x.text!=="🕘 تاریخچه");
  if(!features.has("signals")) rows[2]=[];
  return {keyboard:rows.filter(x=>x.length),resize_keyboard:true,is_persistent:true};
}
export async function notifySignalSubscribers(env,text) {
  const r=await env.DB.prepare("SELECT DISTINCT u.chat_id FROM bot_users u JOIN user_subscriptions s ON s.telegram_user_id=u.telegram_user_id JOIN subscription_plans p ON p.id=s.plan_id WHERE u.status='ACTIVE' AND s.status='ACTIVE' AND s.expires_at>? AND p.features_json LIKE '%signals%'").bind(now()).all();
  let delivered=0;
  for(const u of r.results||[]) {
    try { await send(env,u.chat_id,text); delivered++; }
    catch(error) { console.error("Subscriber signal notification failed"); }
    if(delivered>0&&delivered%20===0) await new Promise(resolve=>setTimeout(resolve,1000));
  }
}
export async function notifyWatchSubscribers(env,text) {
  const r=await env.DB.prepare("SELECT DISTINCT u.chat_id FROM bot_users u JOIN user_subscriptions s ON s.telegram_user_id=u.telegram_user_id JOIN subscription_plans p ON p.id=s.plan_id WHERE u.status='ACTIVE' AND s.status='ACTIVE' AND s.expires_at>? AND p.features_json LIKE '%watch_alerts%'").bind(now()).all();
  let delivered=0;
  for(const u of r.results||[]) {
    try { await send(env,u.chat_id,text); }
    catch(error) { console.error("Subscriber WATCH notification failed"); }
    delivered++;
    if(delivered%20===0) await new Promise(resolve=>setTimeout(resolve,1000));
  }
}
async function mySubscription(env,id,chat) {
  const keyboard=userKeyboard(await userFeatures(env,id));
  const r=await env.DB.prepare("SELECT p.title,s.starts_at,s.expires_at FROM user_subscriptions s JOIN subscription_plans p ON p.id=s.plan_id WHERE s.telegram_user_id=? AND s.status='ACTIVE' AND s.expires_at>? ORDER BY s.expires_at DESC LIMIT 1").bind(String(id),now()).first();
  if(r) return send(env,chat,"👤 اشتراک فعال\nطرح: "+r.title+"\nشروع: "+r.starts_at+"\nپایان: "+r.expires_at,keyboard);
  const q=await env.DB.prepare("SELECT id FROM membership_requests WHERE telegram_user_id=? AND status='PENDING' ORDER BY id DESC LIMIT 1").bind(String(id)).first();
  return send(env,chat,q ? "درخواست عضویت شما در انتظار بررسی مدیر است. شماره: "+q.id : "اشتراک فعالی ندارید. از بخش طرح‌ها درخواست دهید.",keyboard);
}
async function requests(env,chat) {
  const r=await env.DB.prepare("SELECT r.id,r.telegram_user_id,r.requested_at,p.title,u.username FROM membership_requests r JOIN subscription_plans p ON p.id=r.plan_id JOIN bot_users u ON u.telegram_user_id=r.telegram_user_id WHERE r.status='PENDING' ORDER BY r.requested_at LIMIT 15").all();
  if(!(r.results||[]).length) return send(env,chat,"درخواست معوقی وجود ندارد.",ADMIN);
  for(const x of r.results) await send(env,chat,"درخواست #"+x.id+"\nکاربر: "+x.telegram_user_id+" @"+(x.username||"بدون‌نام")+"\nطرح: "+x.title+"\n"+x.requested_at,{
    inline_keyboard:[[{text:"✅ تأیید",callback_data:"approve:"+x.id},{text:"❌ رد",callback_data:"reject:"+x.id}]]
  });
}
async function adminUsers(env,chat) {
  const rows=await env.DB.prepare("SELECT u.telegram_user_id,u.first_name,u.username,u.status,s.expires_at,p.title AS plan_title FROM bot_users u LEFT JOIN user_subscriptions s ON s.telegram_user_id=u.telegram_user_id AND s.status='ACTIVE' AND s.expires_at>? LEFT JOIN subscription_plans p ON p.id=s.plan_id ORDER BY u.updated_at DESC LIMIT 20").bind(now()).all();
  const users=rows.results||[];
  const counts=await env.DB.prepare("SELECT status,COUNT(*) AS n FROM bot_users GROUP BY status").all();
  const summary=(counts.results||[]).map(x=>x.status+": "+x.n).join(" | ");
  if(!users.length) return send(env,chat,"👥 هنوز کاربری ثبت نشده است.\n"+summary,ADMIN);
  for(const u of users) {
    const label=(u.first_name||u.username||"کاربر")+" | "+u.telegram_user_id;
    await send(env,chat,label+"\nوضعیت: "+u.status+"\nطرح: "+(u.plan_title||"بدون اشتراک فعال")+"\nانقضا: "+(u.expires_at||"—"),{
      inline_keyboard:[[{text:"⚙️ مدیریت این عضو",callback_data:"member:"+u.telegram_user_id}]]
    });
  }
  return send(env,chat,"خلاصه کاربران: "+summary+"\nفقط ۲۰ عضو اخیر نمایش داده شدند.",ADMIN);
}
async function planAdmin(env,chat) {
  const r=await env.DB.prepare("SELECT id,title,price_minor,currency,duration_days,is_active FROM subscription_plans ORDER BY id").all();
  for(const p of r.results||[]) await send(env,chat,"💎 "+p.title+"\nتعرفه: "+formatPrice(p.price_minor,p.currency)+"\nمدت: "+p.duration_days+" روز\n"+(p.is_active?"فعال":"غیرفعال"),{
    inline_keyboard:[[{text:"✏️ تغییر تعرفه و مدت",callback_data:"edit:"+p.id},{text:p.is_active?"⏸ توقف":"▶️ فعال‌سازی",callback_data:"toggle:"+p.id}]]
  });
}
async function decide(env,reqId,admin,chat,approve) {
  const r=await env.DB.prepare("SELECT id,telegram_user_id,plan_id,status FROM membership_requests WHERE id=?").bind(Number(reqId)).first();
  if(!r || r.status!=="PENDING") return send(env,chat,"درخواست قبلاً بررسی شده یا وجود ندارد.");
  const t=now();
  if(!approve){
    await env.DB.prepare("UPDATE membership_requests SET status='REJECTED',decided_at=?,decided_by=? WHERE id=? AND status='PENDING'").bind(t,String(admin),Number(reqId)).run();
    await audit(env,admin,"MEMBERSHIP_REJECTED",reqId,{user_id:r.telegram_user_id});
    const u=await env.DB.prepare("SELECT chat_id FROM bot_users WHERE telegram_user_id=?").bind(r.telegram_user_id).first();
    if(u?.chat_id) await send(env,u.chat_id,"درخواست عضویت شما تأیید نشد.",MAIN);
    return send(env,chat,"درخواست #"+reqId+" رد شد.",ADMIN);
  }
  const p=await env.DB.prepare("SELECT id,title,price_minor,currency,duration_days FROM subscription_plans WHERE id=? AND is_active=1").bind(r.plan_id).first();
  if(!p) return send(env,chat,"طرح غیرفعال است؛ ابتدا آن را بررسی کنید.");
  const exp=new Date(Date.now()+Number(p.duration_days)*86400000).toISOString();
  await env.DB.batch([
    env.DB.prepare("UPDATE membership_requests SET status='APPROVED',decided_at=?,decided_by=? WHERE id=? AND status='PENDING'").bind(t,String(admin),Number(reqId)),
    env.DB.prepare("UPDATE bot_users SET status='ACTIVE',updated_at=? WHERE telegram_user_id=?").bind(t,r.telegram_user_id),
    env.DB.prepare("UPDATE user_subscriptions SET status='CANCELLED' WHERE telegram_user_id=? AND status='ACTIVE'").bind(r.telegram_user_id),
    env.DB.prepare("INSERT INTO user_subscriptions (telegram_user_id,plan_id,status,starts_at,expires_at,price_minor_at_purchase,currency_at_purchase,approved_by,created_at) VALUES (?,?,'ACTIVE',?,?,?,?,?,?)").bind(r.telegram_user_id,p.id,t,exp,p.price_minor,p.currency,String(admin),t)
  ]);
  await audit(env,admin,"MEMBERSHIP_APPROVED",reqId,{user_id:r.telegram_user_id,plan_id:p.id});
  const u=await env.DB.prepare("SELECT chat_id FROM bot_users WHERE telegram_user_id=?").bind(r.telegram_user_id).first();
  if(u?.chat_id) await send(env,u.chat_id,"🎉 عضویت شما فعال شد\nطرح: "+p.title+"\nاعتبار تا: "+exp,userKeyboard(await userFeatures(env,r.telegram_user_id)));
  return send(env,chat,"درخواست #"+reqId+" تأیید شد.",ADMIN);
}
async function signalDashboard(env,chat,keyboard,isAdminUser=false) {
  const rows=await env.DB.prepare("SELECT status,COUNT(*) AS n FROM signal_events GROUP BY status").all();
  const byStatus=Object.fromEntries((rows.results||[]).map(x=>[x.status,Number(x.n)]));
  const outcomes=await env.DB.prepare("SELECT outcome,COUNT(*) AS n FROM signal_events WHERE status='FINISHED' AND outcome IS NOT NULL GROUP BY outcome").all();
  const byOutcome=Object.fromEntries((outcomes.results||[]).map(x=>[x.outcome,Number(x.n)]));
  const perf=await env.DB.prepare("SELECT COALESCE(SUM(CASE WHEN realized_r>0 THEN realized_r ELSE 0 END),0) AS gross_profit,COALESCE(SUM(CASE WHEN realized_r<0 THEN -realized_r ELSE 0 END),0) AS gross_loss,COALESCE(SUM(realized_r),0) AS net_r,COUNT(*) AS closed_count FROM signal_events WHERE status='FINISHED' AND realized_r IS NOT NULL").first();
  const total=await env.DB.prepare("SELECT COUNT(*) AS n FROM signal_events WHERE status<>'MONITORING'").first();
  const pf=Number(perf?.gross_loss||0)>0
    ? (Number(perf.gross_profit||0)/Number(perf.gross_loss)).toFixed(2)
    : Number(perf?.gross_profit||0)>0 ? "بدون زیان ثبت‌شده" : "داده کافی نیست";
  const fmt=n=>new Intl.NumberFormat("fa-IR").format(Number(n||0));
  const textBody=
    "📊 بررسی سیگنال‌های ADNANI FUTURES\n\n"+
    "🔭 در حال رصد: "+fmt(byStatus.MONITORING)+"\n"+
    "🟡 منتظر شروع: "+fmt(byStatus.PENDING)+"\n"+
    "🟢 شروع‌شده: "+fmt(byStatus.STARTED)+"\n"+
    "🏁 پایان‌یافته: "+fmt(byStatus.FINISHED)+"\n"+
    "✅ موفق: "+fmt(byOutcome.SUCCESS)+"\n"+
    "❌ ناموفق: "+fmt(byOutcome.FAILED)+"\n"+"⚠️ بی‌اعتبار/خنثی: "+fmt(byOutcome.NEUTRAL)+"\n"+
    "📨 کل سیگنال‌های صادرشده: "+fmt(total?.n)+"\n\n"+
    "📈 نسبت سود به ضرر (Profit Factor): "+pf+"\n"+
    "خالص عملکرد: "+Number(perf?.net_r||0).toFixed(2)+"R"+
    " | سیگنال‌های بسته‌شده: "+fmt(perf?.closed_count)+"\n\n"+
    "محاسبه فقط بر اساس سیگنال‌های پایان‌یافته و نتیجه ثبت‌شده است؛ WATCH به‌تنهایی سیگنال معاملاتی محسوب نمی‌شود. عملکرد R فعلاً پیش از کارمزد، فاندینگ و لغزش قیمت است.";
  return send(env,chat,textBody,{
    inline_keyboard:[
      [{text:"🔭 در حال رصد",callback_data:"sig:MONITORING"},{text:"🟡 منتظر شروع",callback_data:"sig:PENDING"}],
      [{text:"🟢 شروع‌شده",callback_data:"sig:STARTED"},{text:"🏁 پایان‌یافته",callback_data:"sig:FINISHED"}],
      [{text:"📨 همه سیگنال‌های صادرشده",callback_data:"sig:ALL"}],
      [{text:"✅ موفق‌ها",callback_data:"sig:SUCCESS"},{text:"❌ ناموفق‌ها",callback_data:"sig:FAILED"}],
      ...(isAdminUser ? [[{text:"♻️ ریست همه اطلاعات سیگنال",callback_data:"sigreset:ask"}]] : []),
      [{text:"↩️ بازگشت",callback_data:"sig:BACK"}]
    ]
  });
}
async function signalList(env,chat,filter,page=0) {
  const labels={MONITORING:"در حال رصد",PENDING:"منتظر شروع",STARTED:"شروع‌شده",FINISHED:"پایان‌یافته",SUCCESS:"موفق",FAILED:"ناموفق",ALL:"همه سیگنال‌های صادرشده"};
  const where=filter==="ALL"?" WHERE status<>'MONITORING'":
    ["MONITORING","PENDING","STARTED","FINISHED"].includes(filter)?" WHERE status=?":
    ["SUCCESS","FAILED"].includes(filter)?" WHERE status='FINISHED' AND outcome=?":" WHERE 1=0";
  let sql="SELECT id,symbol,direction,status,outcome,entry_price,stop_loss,take_profit_1,leverage,exit_price,realized_r,reason,created_at,updated_at FROM signal_events"+where;
  const binds=[];
  if(["MONITORING","PENDING","STARTED","FINISHED"].includes(filter)) binds.push(filter);
  else if(filter==="SUCCESS"||filter==="FAILED") binds.push(filter);
  const count=await env.DB.prepare("SELECT COUNT(*) AS n FROM signal_events"+where).bind(...binds).first();
  const total=Number(count?.n||0),pageSize=8,maxPage=Math.max(0,Math.ceil(total/pageSize)-1);
  const current=Math.min(Math.max(0,Number(page)||0),maxPage);
  sql+=" ORDER BY created_at DESC LIMIT ? OFFSET ?";
  const r=await env.DB.prepare(sql).bind(...binds,pageSize,current*pageSize).all();
  const items=r.results||[];
  const reasonLabels={
    invalidated_before_entry:"شرایط ورود پیش از فعال‌شدن از بین رفت",
    market_reversal_after_entry:"بازگشت تأییدشده ساختار بازار پس از ورود",
    market_structure_invalidated_after_entry:"ساختار بازار پس از ورود بی‌اعتبار شد",
    stop_loss_hit:"حد ضرر فعال شد",
    take_profit_1_hit:"حد سود فعال شد",
    stop_and_target_same_candle_stop_assumed:"حد سود و ضرر در یک کندل لمس شدند؛ حد ضرر مبنا قرار گرفت",
    entry_stop_and_target_same_candle_stop_assumed:"ورود، حد سود و حد ضرر در یک کندل؛ حد ضرر مبنا قرار گرفت",
    entry_and_stop_same_candle:"ورود و حد ضرر در یک کندل لمس شدند",
    entry_and_target_same_candle:"ورود و حد سود در یک کندل لمس شدند",
    entry_trigger_crossed_before_signal_issue:"قیمت پیش از صدور سیگنال از نقطه ورود عبور کرده بود",
    confluence_lost_before_issue:"هم‌جهتی تایم‌فریم‌ها پیش از صدور از بین رفت"
  };
  const lines=items.map(x=>{
    const direction=x.direction==="LONG"?"🟢 ▲ LONG":"🔴 ▼ SHORT";
    return "#"+x.id+" | "+x.symbol+
      "\n"+direction+" | "+(labels[x.status]||x.status)+
      (x.outcome?" | "+(x.outcome==="SUCCESS"?"موفق":x.outcome==="FAILED"?"ناموفق":"بی‌اعتبار/خنثی"):"")+
      "\nEnter: "+(x.entry_price??"—")+
      "\nStop: "+(x.stop_loss??"—")+
      "\nTake profit: "+(x.take_profit_1??"—")+
      "\nLeverage: "+(x.leverage??3)+"x"+
      (x.status!=="FINISHED" && String(x.reason||"").includes("امتیاز همگرایی فنی") ? "\nتأیید فنی: "+x.reason : "")+
      (x.exit_price!=null?"\nقیمت خروج/ابطال: "+x.exit_price:"")+
      (x.realized_r!=null?" | نتیجه: "+Number(x.realized_r).toFixed(2)+"R":"")+
      (x.status==="FINISHED"?"\nعلت پایان: "+(reasonLabels[x.reason]||x.reason||"ثبت نشده"):"")+
      "\nثبت: "+x.created_at+"\nآخرین بررسی قیمت: "+x.updated_at;
  });
  const nav=[];
  if(current>0)nav.push({text:"⬅️ قبلی",callback_data:"sigpage:"+filter+":"+(current-1)});
  if(current<maxPage)nav.push({text:"بعدی ➡️",callback_data:"sigpage:"+filter+":"+(current+1)});
  const keyboard=nav.length?[nav,[{text:"↩️ بازگشت به آمار",callback_data:"sig:BACK"}]]:[[{text:"↩️ بازگشت به آمار",callback_data:"sig:BACK"}]];
  return send(env,chat,"📋 "+(labels[filter]||filter)+"\nصفحه "+(current+1)+" از "+Math.max(1,maxPage+1)+" | کل: "+total+"\n\n"+(lines.join("\n\n")||"موردی ثبت نشده است."),{inline_keyboard:keyboard});
}
async function callback(env,q) {
  const id=String(q.from.id),chat=String(q.message?.chat?.id||""); await answer(env,q.id);
  const data=String(q.data||"");
  if(data.startsWith("plan:")){
    const pid=Number(data.split(":")[1]);
    const p=await env.DB.prepare("SELECT id,title FROM subscription_plans WHERE id=? AND is_active=1").bind(pid).first();
    if(!p) return send(env,chat,"این طرح فعال نیست.");
    const old=await env.DB.prepare("SELECT id FROM membership_requests WHERE telegram_user_id=? AND status='PENDING' LIMIT 1").bind(id).first();
    if(old) return send(env,chat,"درخواست قبلی شما هنوز در انتظار بررسی است.");
    await env.DB.prepare("INSERT INTO membership_requests (telegram_user_id,plan_id,status,requested_at) VALUES (?,?,'PENDING',?)").bind(id,pid,now()).run();
    await send(env,chat,"درخواست طرح «"+p.title+"» ثبت شد. پس از بررسی مدیر نتیجه اعلام می‌شود.",MAIN);
    try { await sendAdmin(env,"درخواست عضویت جدید\nکاربر: "+id+"\nطرح: "+p.title); } catch {}
    return;
  }
  const a=data.split(":"),action=a[0],value=a[1];
  if(action==="sig"||action==="sigpage"){
    const admin=await isAdmin(env,id);
    const features=admin?new Set(["signals"]):await userFeatures(env,id);
    if(!features.has("signals")) return send(env,chat,"این بخش در طرح فعلی شما فعال نیست.");
    if(action==="sig"&&value==="BACK") return send(env,chat,"منوی اصلی ADNANI FUTURES",admin?ADMIN:userKeyboard(features));
    if(action==="sig"&&["MONITORING","PENDING","STARTED","FINISHED","SUCCESS","FAILED","ALL"].includes(value)) return signalList(env,chat,value);
    if(action==="sigpage"&&["MONITORING","PENDING","STARTED","FINISHED","SUCCESS","FAILED","ALL"].includes(a[1])) return signalList(env,chat,a[1],Number(a[2]||0));
  }
  if(!(await isAdmin(env,id))) return send(env,chat,"این عملیات فقط در دسترس مدیر است.");
  if(action==="sig"){
    if(value==="BACK") return send(env,chat,"منوی مدیریت ADNANI FUTURES",ADMIN);
    if(["MONITORING","PENDING","STARTED","FINISHED","SUCCESS","FAILED","ALL"].includes(value)) return signalList(env,chat,value);
  }
  if(action==="sigreset"&&value==="ask"){
    return send(env,chat,"⚠️ تأیید نهایی ریست اطلاعات سیگنال‌ها\n\nتمام سیگنال‌های ثبت‌شده، وضعیت‌ها و آمار سود و ضرر حذف می‌شوند. تاریخچه اسکن بازار، فهرست ارزها، کاربران و اشتراک‌ها حذف نخواهند شد.",{
      inline_keyboard:[[{text:"🗑 بله، همه سیگنال‌ها پاک شوند",callback_data:"sigreset:confirm"},{text:"لغو",callback_data:"sigreset:cancel"}]]
    });
  }
  if(action==="sigreset"&&value==="cancel") return signalDashboard(env,chat,ADMIN,true);
  if(action==="sigreset"&&value==="confirm"){
    const before=await env.DB.prepare("SELECT COUNT(*) AS n FROM signal_events").first();
    await env.DB.prepare("DELETE FROM signal_events").run();
    await audit(env,id,"SIGNALS_RESET",null,{deleted_count:Number(before?.n||0)});
    return send(env,chat,"♻️ اطلاعات سیگنال‌ها پاک شد. تاریخچه اسکن بازار و اطلاعات اعضا دست‌نخورده باقی ماند.",ADMIN);
  }
  if(action==="approve"||action==="reject") return decide(env,value,id,chat,action==="approve");
  if(action==="toggle"){
    await env.DB.prepare("UPDATE subscription_plans SET is_active=1-is_active,updated_at=? WHERE id=?").bind(now(),Number(value)).run();
    await audit(env,id,"PLAN_TOGGLED",value,{});
    return planAdmin(env,chat);
  }
  if(action==="member"){
    const u=await env.DB.prepare("SELECT telegram_user_id,first_name,username,status FROM bot_users WHERE telegram_user_id=?").bind(String(value)).first();
    if(!u)return send(env,chat,"عضو پیدا نشد.",ADMIN);
    const sub=await env.DB.prepare("SELECT p.title,s.expires_at FROM user_subscriptions s JOIN subscription_plans p ON p.id=s.plan_id WHERE s.telegram_user_id=? AND s.status='ACTIVE' AND s.expires_at>? ORDER BY s.expires_at DESC LIMIT 1").bind(String(value),now()).first();
    const ps=await env.DB.prepare("SELECT id,title,price_minor,currency,duration_days FROM subscription_plans WHERE is_active=1 ORDER BY id").all();
    const buttons=(ps.results||[]).map(p=>[{text:"تغییر به "+p.title,callback_data:"memberplan:"+u.telegram_user_id+":"+p.id}]);
    return send(env,chat,"مدیریت عضو: "+(u.first_name||u.username||u.telegram_user_id)+"\nشناسه: "+u.telegram_user_id+"\nوضعیت: "+u.status+"\nاشتراک فعلی: "+(sub?.title||"ندارد")+"\nانقضا: "+(sub?.expires_at||"—")+"\n\nطرح جدید را انتخاب کنید:",{inline_keyboard:buttons});
  }
  if(action==="memberplan"){
    const target=String(a[1]||""),planId=Number(a[2]);
    const user=await env.DB.prepare("SELECT telegram_user_id FROM bot_users WHERE telegram_user_id=?").bind(target).first();
    const plan=await env.DB.prepare("SELECT id,title,price_minor,currency,duration_days FROM subscription_plans WHERE id=? AND is_active=1").bind(planId).first();
    if(!user||!plan)return send(env,chat,"عضو یا طرح فعال پیدا نشد.",ADMIN);
    await state(env,id,"CONFIRM_MEMBER_PLAN",{userId:target,planId});
    return send(env,chat,"تأیید تغییر اشتراک عضو "+target+" به طرح «"+plan.title+"» با مدت "+plan.duration_days+" روز و تعرفه "+formatPrice(plan.price_minor,plan.currency)+"؟",{
      inline_keyboard:[[{text:"✅ تأیید تغییر",callback_data:"memberassign_confirm"},{text:"لغو",callback_data:"memberassign_cancel"}]]
    });
  }
  if(action==="memberassign_cancel"){
    await clearState(env,id);
    return send(env,chat,"تغییر اشتراک لغو شد.",ADMIN);
  }
  if(action==="memberassign_confirm"){
    const st=await getState(env,id);
    if(!st||st.name!=="CONFIRM_MEMBER_PLAN")return send(env,chat,"درخواست تغییر اشتراک منقضی شده است.",ADMIN);
    const target=st.data.userId,plan=await env.DB.prepare("SELECT id,title,price_minor,currency,duration_days FROM subscription_plans WHERE id=? AND is_active=1").bind(Number(st.data.planId)).first();
    const user=await env.DB.prepare("SELECT chat_id FROM bot_users WHERE telegram_user_id=?").bind(String(target)).first();
    if(!plan||!user)return send(env,chat,"عضو یا طرح دیگر در دسترس نیست؛ عملیات انجام نشد.",ADMIN);
    const t=now(),expires=new Date(Date.now()+Number(plan.duration_days)*86400000).toISOString();
    await env.DB.batch([
      env.DB.prepare("UPDATE user_subscriptions SET status='CANCELLED' WHERE telegram_user_id=? AND status='ACTIVE'").bind(String(target)),
      env.DB.prepare("UPDATE bot_users SET status='ACTIVE',updated_at=? WHERE telegram_user_id=?").bind(t,String(target)),
      env.DB.prepare("INSERT INTO user_subscriptions (telegram_user_id,plan_id,status,starts_at,expires_at,price_minor_at_purchase,currency_at_purchase,approved_by,created_at) VALUES (?,?,'ACTIVE',?,?,?,?,?,?)").bind(String(target),plan.id,t,expires,plan.price_minor,plan.currency,String(id),t)
    ]);
    await audit(env,id,"MEMBER_PLAN_ASSIGNED",target,{plan_id:plan.id,price_minor:plan.price_minor,currency:plan.currency,duration_days:plan.duration_days});
    await clearState(env,id);
    try{await send(env,user.chat_id,"✅ اشتراک شما توسط مدیر فعال/به‌روزرسانی شد.\nطرح: "+plan.title+"\nمدت: "+plan.duration_days+" روز\nپایان: "+expires,userKeyboard(await userFeatures(env,target)));}catch{}
    return send(env,chat,"اشتراک عضو "+target+" به طرح «"+plan.title+"» تغییر کرد و ثبت شد.",ADMIN);
  }
  if(action==="edit"){
    await state(env,id,"EDIT_PLAN",{id:Number(value)});
    return send(env,chat,"تعرفه جدید را در یک خط بفرست:\nقیمت‌به‌واحد‌خرد,تعداد‌روز,واحد‌پول\nنمونه: 150000,30,IRR\nبرای IRR مبلغ را به ریال و برای USD مبلغ را به سنت وارد کنید.");
  }
  if(action==="bc_user"){
    const users=await env.DB.prepare("SELECT DISTINCT u.telegram_user_id,u.first_name,u.username FROM bot_users u JOIN user_subscriptions s ON s.telegram_user_id=u.telegram_user_id WHERE u.status='ACTIVE' AND s.status='ACTIVE' AND s.expires_at>? ORDER BY u.updated_at DESC LIMIT 20").bind(now()).all();
    const buttons=(users.results||[]).map(u=>[{text:(u.first_name||u.username||"عضو")+" | "+u.telegram_user_id,callback_data:"bc_one:"+u.telegram_user_id}]);
    if(!buttons.length)return send(env,chat,"کاربر فعالی برای ارسال پیام وجود ندارد.");
    return send(env,chat,"مخاطب پیام را انتخاب کنید:",{inline_keyboard:buttons});
  }
  if(action==="bc_one"){
    const user=await env.DB.prepare("SELECT telegram_user_id FROM bot_users WHERE telegram_user_id=? AND status='ACTIVE'").bind(String(value)).first();
    if(!user)return send(env,chat,"کاربر فعال پیدا نشد.");
    await state(env,id,"BROADCAST_TEXT",{audience:"USER",userId:String(value)});
    return send(env,chat,"متن پیام اختصاصی این کاربر را ارسال کنید. ابتدا پیش‌نمایش و تأیید نهایی نمایش داده می‌شود.");
  }
  if(action==="bc_all"||action==="bc_plan"){
    await state(env,id,"BROADCAST_TEXT",{audience:action==="bc_all"?"ALL_ACTIVE":"PLAN",planId:action==="bc_plan"?Number(value):null});
    return send(env,chat,"متن پیام را ارسال کنید. ابتدا پیش‌نمایش و سپس تأیید نهایی نمایش داده می‌شود.");
  }
  if(action==="bc_confirm"){
    const s=await getState(env,id); if(!s||s.name!=="BROADCAST_PREVIEW") return send(env,chat,"پیش‌نویس منقضی شده است.");
    const p=s.data;
    let q="SELECT DISTINCT u.telegram_user_id,u.chat_id FROM bot_users u JOIN user_subscriptions s ON s.telegram_user_id=u.telegram_user_id WHERE u.status='ACTIVE' AND s.status='ACTIVE' AND s.expires_at>?";
    const binds=[now()];
    if(p.audience==="PLAN"){q+=" AND s.plan_id=?";binds.push(p.planId);}
    if(p.audience==="USER"){q+=" AND u.telegram_user_id=?";binds.push(p.userId);}
    const targets=await env.DB.prepare(q).bind(...binds).all();
    const list=targets.results||[];
    const ins=await env.DB.prepare("INSERT INTO admin_broadcasts (created_by,audience,audience_ref,message_text,status,total_count,created_at) VALUES (?,?,?,?,?,?,?)")
      .bind(id,p.audience,p.planId?String(p.planId):(p.userId||null),p.text,"SENDING",list.length,now()).run();
    const bid=ins.meta.last_row_id; let sent=0,failed=0;
    for(const u of list){
      let ok=false,err=null;
      try{await send(env,u.chat_id,p.text);ok=true;sent++;}catch(e){err="telegram_delivery_failed";failed++;}
      await env.DB.prepare("INSERT OR IGNORE INTO broadcast_deliveries (broadcast_id,telegram_user_id,status,attempts,last_error,sent_at) VALUES (?,?,?,?,?,?)")
        .bind(bid,u.telegram_user_id,ok?"SENT":"FAILED",1,err,ok?now():null).run();
      if((sent+failed)%20===0) await new Promise(resolve=>setTimeout(resolve,1000));
    }
    await env.DB.prepare("UPDATE admin_broadcasts SET status=?,sent_count=?,failed_count=?,completed_at=? WHERE id=?")
      .bind(failed?(sent?"PARTIAL":"FAILED"):"COMPLETED",sent,failed,now(),bid).run();
    await audit(env,id,"BROADCAST_SENT",bid,{sent,failed,total:list.length,audience:p.audience});
    await clearState(env,id);
    return send(env,chat,"گزارش ارسال #"+bid+"\nموفق: "+sent+"\nناموفق: "+failed+"\nکل: "+list.length,ADMIN);
  }
  if(action==="bc_cancel"){await clearState(env,id);return send(env,chat,"ارسال لغو شد.",ADMIN);}
}
async function textState(env,id,chat,text) {
  const s=await getState(env,id); if(!s)return false;
  if(s.name==="EDIT_PLAN"){
    const a=String(text).split(",").map(x=>x.trim()),price=Number(a[0]),days=Number(a[1]),currency=String(a[2]||"").toUpperCase();
    if(!Number.isSafeInteger(price)||price<0||!Number.isInteger(days)||days<1||days>3650||!/^[A-Z]{3}$/.test(currency)){
      await send(env,chat,"قالب نامعتبر است. نمونه: 150000,30,IRR");return true;
    }
    await env.DB.prepare("UPDATE subscription_plans SET price_minor=?,duration_days=?,currency=?,updated_at=? WHERE id=?").bind(price,days,currency,now(),s.data.id).run();
    await audit(env,id,"PLAN_TARIFF_UPDATED",s.data.id,{price_minor:price,duration_days:days,currency});
    await clearState(env,id); await send(env,chat,"تعرفه ذخیره شد. اشتراک‌های قبلی با قیمت ثبت‌شده خود باقی می‌مانند.",ADMIN);return true;
  }
  if(s.name==="BROADCAST_TEXT"){
    if(!String(text).trim()||String(text).length>3500){await send(env,chat,"متن باید بین ۱ تا ۳۵۰۰ نویسه باشد.");return true;}
    const p={...s.data,text:String(text)};
    await state(env,id,"BROADCAST_PREVIEW",p);
    const q=p.audience==="PLAN"
      ? await env.DB.prepare("SELECT COUNT(DISTINCT u.telegram_user_id) AS n FROM bot_users u JOIN user_subscriptions s ON s.telegram_user_id=u.telegram_user_id WHERE u.status='ACTIVE' AND s.status='ACTIVE' AND s.expires_at>? AND s.plan_id=?").bind(now(),p.planId).first()
      : p.audience==="USER"
        ? await env.DB.prepare("SELECT COUNT(DISTINCT u.telegram_user_id) AS n FROM bot_users u JOIN user_subscriptions s ON s.telegram_user_id=u.telegram_user_id WHERE u.status='ACTIVE' AND s.status='ACTIVE' AND s.expires_at>? AND u.telegram_user_id=?").bind(now(),p.userId).first()
        : await env.DB.prepare("SELECT COUNT(DISTINCT u.telegram_user_id) AS n FROM bot_users u JOIN user_subscriptions s ON s.telegram_user_id=u.telegram_user_id WHERE u.status='ACTIVE' AND s.status='ACTIVE' AND s.expires_at>?").bind(now()).first();
    return send(env,chat,"پیش‌نمایش پیام برای "+(q?.n||0)+" عضو:\n\n"+p.text+"\n\nارسال فقط با تأیید نهایی شما انجام می‌شود.",{
      inline_keyboard:[[{text:"✅ تأیید و ارسال",callback_data:"bc_confirm"},{text:"لغو",callback_data:"bc_cancel"}]]
    });
  }
  return false;
}
async function sendAdmin(env,text) {
  const r=await env.DB.prepare("SELECT chat_id FROM bot_admins").all();
  const ids=new Set((r.results||[]).map(x=>String(x.chat_id)));
  if(env.TELEGRAM_CHAT_ID) ids.add(String(env.TELEGRAM_CHAT_ID));
  for(const id of ids) await send(env,id,text,ADMIN);
}
export async function handleTelegramUpdate(update,env,ctx,manualScan) {
  if(update?.callback_query) return callback(env,update.callback_query);
  const m=update?.message;if(!m?.from?.id||!m?.chat?.id)return;
  const id=String(m.from.id),chat=String(m.chat.id),text=String(m.text||"").trim();
  await register(env,m);
  const admin=await isAdmin(env,id);
  const features=admin?new Set(["status","watchlist","history","manual_scan","watch_alerts","priority","vip","signals"]):await userFeatures(env,id);
  const keyboard=admin?ADMIN:userKeyboard(features);
  if(await textState(env,id,chat,text))return;
  const cmd=text.split(/\s+/)[0].split("@")[0].toLowerCase();
  if(cmd==="/start"||cmd==="/help"||text==="🆘 راهنما") {
    if(admin) {
      return send(env,chat,
        "🌟 به آکادمی ADNANI FUTURES خوش آمدید\n\n🤖 ADNANI FUTURES AI\nسامانه هوشمند پایش و تحلیل بازار ارزهای دیجیتال\n\nاین مجموعه با مدیریت گروه تخصصی مهندس عدنانی فعالیت می‌کند و با هدف ارائه ابزارهای ساختاریافته برای تحلیل بازار قراردادهای آتی صرافی KuCoin طراحی شده است.\n\n📊 قابلیت‌ها و ویژگی‌های سامانه\n\n🔹 پایش قراردادهای KuCoin Classic Futures با تسویه USDT-M\n\n🔹 تحلیل چندتایم‌فریمی در بازه‌های ۴ ساعته، ۱ ساعته و ۱۵ دقیقه\n\n🔹 بررسی ساختار واقعی قیمت، پیوت‌ها، سقف‌ها و کف‌های تأییدشده\n\n🔹 شناسایی شکست ساختار بازار (BOS) و نشانه‌های جمع‌آوری نقدینگی\n\n🔹 بررسی هم‌جهتی روندها برای تفکیک موقعیت‌های صعودی، نزولی و فاقد تأیید\n\n🔹 رتبه‌بندی قراردادها بر اساس حجم گردش معاملات ۲۴ ساعته\n\n🔹 دسترسی به وضعیت سامانه، تاریخچه پایش و ابزارهای بررسی و بک‌تست\n\n🔹 مدیریت کاربران و اشتراک‌ها از طریق پنل اختصاصی تلگرام\n\n📈 رویکرد تحلیلی ما\n\nهدف این سامانه، ارائه تحلیل منظم و مبتنی بر داده‌های بازار است؛ نه تولید سیگنال‌های بی‌پشتوانه و وعده سودهای غیرواقعی.\n\n🛡️ شفافیت و مدیریت ریسک\n\n• خروجی WATCH به معنی دستور قطعی ورود به معامله نیست.\n\n• سیگنال‌ها و نامزدهای تحقیقاتی باید پیش از استفاده عملی اعتبارسنجی شوند.\n\n• سامانه به‌صورت خودکار سفارش خرید یا فروش در صرافی ثبت نمی‌کند.\n\n• هیچ سود، درصد برد یا بازدهی مشخصی تضمین نمی‌شود.\n\n• نتایج بک‌تست و معاملات فرضی، جایگزین عملکرد واقعی بازار نیستند.\n\n🎓 آکادمی ADNANI FUTURES\nبا مدیریت گروه تخصصی مهندس عدنانی\n\n📞 جهت دریافت اطلاعات، تعرفه‌ها و خرید اشتراک:\n\n09169004357\n\n💬 پشتیبانی و هماهنگی از طریق واتساپ:\nhttps://wa.me/989169004357\n\nاز همراهی شما سپاسگزاریم.\nADNANI FUTURES | تحلیل داده‌محور، تصمیم‌گیری آگاهانه\n\n🧠 هوش مصنوعی تحلیل‌گر ADNANI FUTURES AI\n\nADNANI FUTURES AI با بهره‌گیری از موتور تحلیل هوشمند و الگوریتم‌های محاسباتی، داده‌های بازار قراردادهای آتی KuCoin را بررسی می‌کند.\n\nقابلیت‌های تحلیلی سامانه:\n\n- تحلیل هوشمند ساختار حرکات قیمت و تشخیص روند بازار\n- بررسی هم‌جهتی تایم‌فریم‌های ۱۵ دقیقه، ۱ ساعت و ۴ ساعت\n- شناسایی شکست ساختار بازار (BOS) و محدوده‌های احتمالی جمع‌آوری نقدینگی\n- رتبه‌بندی قراردادها برای شناسایی فرصت‌های قابل بررسی\n- ارزیابی کیفیت و هم‌گرایی شرایط بازار\n- ثبت و ارزیابی سیگنال‌های آزمایشی برای بررسی عملکرد سیستم\n\nهدف این هوش مصنوعی: کاهش تحلیل‌های احساسی، افزایش نظم در تصمیم‌گیری و کمک به شناسایی فرصت‌های معاملاتی بر اساس داده‌های بازار.\n\nتوجه: خروجی هوشمند سامانه تضمین‌کننده سود یا پیش‌بینی قطعی بازار نیست و سیگنال‌های WATCH به‌تنهایی دستور ورود به معامله محسوب نمی‌شوند.\n\n📡 پنل مدیریتی اختصاصی\nاز دکمه‌های پنل مدیریتی برای اجرای اسکن، مشاهده وضعیت و مدیریت اعضا و اشتراک‌ها استفاده کنید.\n\n⚠️ امتیاز تحلیل و اجماع مدل‌ها تضمین سود یا احتمال قطعی موفقیت نیستند. ربات سفارش واقعی ثبت نمی‌کند و دارایی کاربران را جابه‌جا نمی‌کند.",
        keyboard);
    }
    const active = features.size > 0;
    const welcome =
      "🌟 به آکادمی ADNANI FUTURES خوش آمدید\n\n🤖 ADNANI FUTURES AI\nسامانه هوشمند پایش و تحلیل بازار ارزهای دیجیتال\n\nاین مجموعه با مدیریت گروه تخصصی مهندس عدنانی فعالیت می‌کند و با هدف ارائه ابزارهای ساختاریافته برای تحلیل بازار قراردادهای آتی صرافی KuCoin طراحی شده است.\n\n📊 قابلیت‌ها و ویژگی‌های سامانه\n\n🔹 پایش قراردادهای KuCoin Classic Futures با تسویه USDT-M\n\n🔹 تحلیل چندتایم‌فریمی در بازه‌های ۴ ساعته، ۱ ساعته و ۱۵ دقیقه\n\n🔹 بررسی ساختار واقعی قیمت، پیوت‌ها، سقف‌ها و کف‌های تأییدشده\n\n🔹 شناسایی شکست ساختار بازار (BOS) و نشانه‌های جمع‌آوری نقدینگی\n\n🔹 بررسی هم‌جهتی روندها برای تفکیک موقعیت‌های صعودی، نزولی و فاقد تأیید\n\n🔹 رتبه‌بندی قراردادها بر اساس حجم گردش معاملات ۲۴ ساعته\n\n🔹 دسترسی به وضعیت سامانه، تاریخچه پایش و ابزارهای بررسی و بک‌تست\n\n🔹 مدیریت کاربران و اشتراک‌ها از طریق پنل اختصاصی تلگرام\n\n📈 رویکرد تحلیلی ما\n\nهدف این سامانه، ارائه تحلیل منظم و مبتنی بر داده‌های بازار است؛ نه تولید سیگنال‌های بی‌پشتوانه و وعده سودهای غیرواقعی.\n\n🛡️ شفافیت و مدیریت ریسک\n\n• خروجی WATCH به معنی دستور قطعی ورود به معامله نیست.\n\n• سیگنال‌ها و نامزدهای تحقیقاتی باید پیش از استفاده عملی اعتبارسنجی شوند.\n\n• سامانه به‌صورت خودکار سفارش خرید یا فروش در صرافی ثبت نمی‌کند.\n\n• هیچ سود، درصد برد یا بازدهی مشخصی تضمین نمی‌شود.\n\n• نتایج بک‌تست و معاملات فرضی، جایگزین عملکرد واقعی بازار نیستند.\n\n🎓 آکادمی ADNANI FUTURES\nبا مدیریت گروه تخصصی مهندس عدنانی\n\n📞 جهت دریافت اطلاعات، تعرفه‌ها و خرید اشتراک:\n\n09169004357\n\n💬 پشتیبانی و هماهنگی از طریق واتساپ:\nhttps://wa.me/989169004357\n\nاز همراهی شما سپاسگزاریم.\nADNANI FUTURES | تحلیل داده‌محور، تصمیم‌گیری آگاهانه\n\n🧠 هوش مصنوعی تحلیل‌گر ADNANI FUTURES AI\n\nADNANI FUTURES AI با بهره‌گیری از موتور تحلیل هوشمند و الگوریتم‌های محاسباتی، داده‌های بازار قراردادهای آتی KuCoin را بررسی می‌کند.\n\nقابلیت‌های تحلیلی سامانه:\n\n- تحلیل هوشمند ساختار حرکات قیمت و تشخیص روند بازار\n- بررسی هم‌جهتی تایم‌فریم‌های ۱۵ دقیقه، ۱ ساعت و ۴ ساعت\n- شناسایی شکست ساختار بازار (BOS) و محدوده‌های احتمالی جمع‌آوری نقدینگی\n- رتبه‌بندی قراردادها برای شناسایی فرصت‌های قابل بررسی\n- ارزیابی کیفیت و هم‌گرایی شرایط بازار\n- ثبت و ارزیابی سیگنال‌های آزمایشی برای بررسی عملکرد سیستم\n\nهدف این هوش مصنوعی: کاهش تحلیل‌های احساسی، افزایش نظم در تصمیم‌گیری و کمک به شناسایی فرصت‌های معاملاتی بر اساس داده‌های بازار.\n\nتوجه: خروجی هوشمند سامانه تضمین‌کننده سود یا پیش‌بینی قطعی بازار نیست و سیگنال‌های WATCH به‌تنهایی دستور ورود به معامله محسوب نمی‌شوند."+
      "\n\n"+
      (active
        ? "✅ اشتراک شما فعال است. امکانات مجاز از منوی پایین قابل استفاده‌اند."
        : "🔐 هنوز اشتراک فعالی ندارید. ابتدا طرح موردنظر را ببینید و درخواست عضویت بفرستید؛ تا تأیید مدیر، امکانات اشتراکی فعال نمی‌شوند.")+
      "\n\nاز همراهی شما سپاسگزاریم. با آگاهی، احتیاط و مدیریت ریسک از ابزار استفاده کنید.";
    return send(env,chat,welcome,keyboard);
  }
  if(!admin){
    if(text==="💎 طرح‌ها"||cmd==="/plans")return plans(env,chat,id);
    if(text==="👤 اشتراک من"||cmd==="/mysub")return mySubscription(env,id,chat);
    if(!features.size)return send(env,chat,"برای دسترسی ابتدا از بخش «طرح‌ها» درخواست عضویت ثبت کنید.",MAIN);
  }
  if(text==="📡 وضعیت رصد"||cmd==="/status"){if(!admin&&!features.has("status"))return send(env,chat,"این قابلیت در طرح فعلی شما نیست.",keyboard);return status(env,chat,keyboard);}
  if(text==="🔎 اسکن اکنون"||cmd==="/scan"){if(!admin&&!features.has("manual_scan"))return send(env,chat,"اسکن دستی از امکانات طرح‌های حرفه‌ای و ویژه است.",keyboard);await send(env,chat,"اسکن شروع شد؛ نتیجه پس از تکمیل ارسال می‌شود.",keyboard);return manualScan(env,chat,ctx);}
  if(text==="🎯 فهرست پایش"||cmd==="/watchlist"){if(!admin&&!features.has("watchlist"))return send(env,chat,"این قابلیت در طرح فعلی شما نیست.",keyboard);
    const r=await env.DB.prepare("SELECT symbol,status,updated_at FROM latest_watchlist ORDER BY symbol").all();
    return send(env,chat,(r.results||[]).map(x=>x.symbol+": "+x.status).join("\n")||"فهرست پایش خالی است.",keyboard);
  }
  if(text==="🕘 تاریخچه"||cmd==="/history"){if(!admin&&!features.has("history"))return send(env,chat,"این قابلیت در طرح فعلی شما نیست.",keyboard);
    const limit=admin||features.has("extended_history")?20:5;
    const r=await env.DB.prepare("SELECT completed_at,scanned_count,status FROM scan_runs ORDER BY id DESC LIMIT ?").bind(limit).all();
    return send(env,chat,(r.results||[]).map(x=>x.completed_at+" | "+x.scanned_count+" | "+x.status).join("\n")||"تاریخچه خالی است.",keyboard);
  }
  if(text==="📊 بررسی سیگنال‌ها"||cmd==="/signals"){
    if(!admin&&!features.has("signals"))return send(env,chat,"این قابلیت در طرح فعلی شما فعال نیست.",keyboard);
    return signalDashboard(env,chat,keyboard,admin);
  }
  if(text==="👤 اشتراک من"||cmd==="/mysub")return mySubscription(env,id,chat);
  if(text==="💎 طرح‌ها"||cmd==="/plans")return plans(env,chat,id);
  if(!admin)return send(env,chat,"از دکمه‌های پنل استفاده کنید.",MAIN);
  if(text==="🛂 درخواست‌ها"||cmd==="/requests")return requests(env,chat);
  if(text==="💎 تعرفه‌ها"||cmd==="/plans_admin")return planAdmin(env,chat);
  if(text==="👥 کاربران"||cmd==="/users") return adminUsers(env,chat);
  if(text==="📣 ارسال پیام"||cmd==="/broadcast")return send(env,chat,"مخاطب را انتخاب کنید:",{
    inline_keyboard:[[{text:"همه اعضای فعال",callback_data:"bc_all"}],[{text:"انتخاب یک کاربر",callback_data:"bc_user"}],...(await env.DB.prepare("SELECT id,title FROM subscription_plans WHERE is_active=1 ORDER BY id").all()).results.map(p=>[{text:"طرح "+p.title,callback_data:"bc_plan:"+p.id}])]
  });
  return send(env,chat,"از دکمه‌های پنل استفاده کنید.",keyboard);
}
