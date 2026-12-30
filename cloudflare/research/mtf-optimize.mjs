import { writeFile, mkdir } from "node:fs/promises";
import { KuCoin, tfMs } from "../src/kucoin.js";
import { evaluateMtf, DEFAULT_MTF_FILTERS } from "../src/mtf_strategy.js";
import { simulate } from "../src/sim.js";
import { features as buildFeatures, regime as classifyRegime } from "../src/engines.js";

// Trigger research workflow on branch updates; all settings remain read-only.
const symbol = process.env.SYMBOL || "XBTUSDTM";
const days = Number(process.env.DAYS || 90);
const folds = Number(process.env.FOLDS || 4);
const fee = Number(process.env.TAKER_FEE || 0.0006);
const slippageBps = Number(process.env.SLIPPAGE_BPS || 3);
const expiryBars = Number(process.env.EXPIRY_BARS || 24);
const cooldownBars = Number(process.env.COOLDOWN_BARS || 3);
const maxDailyLossR = Number(process.env.MAX_DAILY_LOSS_R || 3);
const tf = "5m", htf = "4h", step = tfMs(tf), hstep = tfMs(htf);
const kc = new KuCoin();
const end = Math.floor(Date.now() / step) * step - step;
const start = end - days * 86400000;
console.log(`Downloading ${symbol} ${days}d 5m + 4h closed KuCoin candles...`);
const [entry, trend, funding] = await Promise.all([
  kc.klines(symbol, tf, start, end, { nowMs: Date.now(), maxPages: 200 }),
  kc.klines(symbol, htf, start - 400 * hstep, end, { nowMs: Date.now(), maxPages: 20 }),
  kc.fundingHistory(symbol, start - 86400000, end + 86400000),
]);
if (entry.length < 5000 || trend.length < 60) throw new Error(`Insufficient history: entry=${entry.length}, trend=${trend.length}`);
const gapCount = (xs, s) => xs.slice(1).reduce((n,c,i)=>n+(c.ts-xs[i].ts===s?0:1),0);
const gaps = { entry: gapCount(entry,step), trend: gapCount(trend,hstep) };
console.log(`Loaded entry=${entry.length}, trend=${trend.length}, funding=${funding.length}, gaps=${JSON.stringify(gaps)}`);
// Do not fabricate missing candles. Exclude every signal window containing a gap and never simulate a trade across a gap.

const candidates = [
  { id:"baseline", p:{} },
  { id:"ema15_40_break4", p:{ema_fast:15,ema_slow:40,breakout_lookback:4} },
  { id:"ema20_50_break4", p:{ema_fast:20,ema_slow:50,breakout_lookback:4} },
  { id:"ema20_50_break7", p:{ema_fast:20,ema_slow:50,breakout_lookback:7} },
  { id:"ema25_60_break5", p:{ema_fast:25,ema_slow:60,breakout_lookback:5} },
  { id:"stop6_buffer20", p:{stop_lookback:6,stop_buffer_atr:0.20} },
  { id:"stop10_buffer35", p:{stop_lookback:10,stop_buffer_atr:0.35} },
  { id:"candle50_range08", p:{candle_body_ratio:0.50,candle_range_atr:0.8} },
  { id:"candle60_range10", p:{candle_body_ratio:0.60,candle_range_atr:1.0} },
  { id:"targets125_25", p:{tp1_r:1.25,tp2_r:2.5,min_net_rr:1.25} },
  { id:"targets175_35", p:{tp1_r:1.75,tp2_r:3.5,min_net_rr:1.5} },
  { id:"combined_conservative", p:{ema_fast:25,ema_slow:60,breakout_lookback:7,stop_lookback:10,stop_buffer_atr:0.30,candle_body_ratio:0.60,candle_range_atr:1.0,tp1_r:1.5,tp2_r:3.0,min_net_rr:1.5} },
  { id:"trend2_entry2", p:{trend_swing:2,entry_swing:2} },
  { id:"trend4_entry4", p:{trend_swing:4,entry_swing:4} },
  { id:"trend2_entry4_break4", p:{trend_swing:2,entry_swing:4,breakout_lookback:4} },
  { id:"trend4_entry2_break7", p:{trend_swing:4,entry_swing:2,breakout_lookback:7} },
  { id:"break3_body55", p:{breakout_lookback:3,candle_body_ratio:0.55,candle_range_atr:0.7} },
  { id:"break10_body60", p:{breakout_lookback:10,candle_body_ratio:0.60,candle_range_atr:1.0} },
  { id:"stop6_buffer15", p:{stop_lookback:6,stop_buffer_atr:0.15,stop_min_atr:0.4,stop_max_atr:3.0} },
  { id:"stop12_buffer35", p:{stop_lookback:12,stop_buffer_atr:0.35,stop_min_atr:0.7,stop_max_atr:4.0} },
  { id:"targets100_20", p:{tp1_r:1.0,tp2_r:2.0,min_net_rr:1.1} },
  { id:"targets150_25", p:{tp1_r:1.5,tp2_r:2.5,min_net_rr:1.25} },
  { id:"targets125_30", p:{tp1_r:1.25,tp2_r:3.0,min_net_rr:1.25} },
  { id:"ema15_trend2", p:{ema_fast:15,ema_slow:40,trend_swing:2,entry_swing:2,breakout_lookback:4} },
  { id:"ema25_trend4", p:{ema_fast:25,ema_slow:60,trend_swing:4,entry_swing:4,breakout_lookback:7} },
  { id:"combined_tighter", p:{ema_fast:15,ema_slow:40,trend_swing:2,entry_swing:2,breakout_lookback:4,stop_lookback:6,stop_buffer_atr:0.20,candle_body_ratio:0.50,candle_range_atr:0.8,tp1_r:1.25,tp2_r:2.5,min_net_rr:1.25} },
  { id:"combined_looser", p:{ema_fast:25,ema_slow:60,trend_swing:4,entry_swing:4,breakout_lookback:7,stop_lookback:10,stop_buffer_atr:0.35,candle_body_ratio:0.60,candle_range_atr:1.0,tp1_r:1.5,tp2_r:3.0,min_net_rr:1.5} },
];
const firstIndex = Math.max(180, Math.floor(entry.length * 0.35));
const oosSpan = Math.floor((entry.length - firstIndex) / folds);
if (oosSpan < 500) throw new Error("Insufficient OOS span per fold");
const foldDefs = Array.from({length:folds},(_,k)=>{
  const o0=firstIndex+k*oosSpan, o1=k===folds-1?entry.length:o0+oosSpan;
  return {fold:k,isStart:180,isEnd:o0-24,oosStart:o0,oosEnd:o1};
});
// Precompute 4h regime labels using only candles closed at each historical point.
const trendRegimes = trend.map((_,i) => {
  const from = Math.max(0, i - 219);
  const history = trend.slice(from, i + 1);
  if (history.length < 211) return "UNKNOWN";
  const f = buildFeatures(history, htf);
  return classifyRegime(f);
});
const trendIndexAt = (now) => {
  let lo=0,hi=trend.length;
  while(lo<hi){const m=(lo+hi)>>1;if(trend[m].ts+hstep<=now)lo=m+1;else hi=m;}
  return lo-1;
};
const trendAt = (now) => {
  const i = trendIndexAt(now);
  return trend.slice(Math.max(0,i-179),i+1);
};
const regimeAt = (now) => {
  const i = trendIndexAt(now);
  return i >= 0 ? (trendRegimes[i] || "UNKNOWN") : "UNKNOWN";
};
const hasGap = (xs, interval) => xs.some((c,i)=>i>0&&c.ts-xs[i-1].ts!==interval);

// Mirror the production scheduler: 75-symbol universe / 10 symbols per 1-minute
// cron tick means each symbol is revisited in alternating 7- and 8-minute gaps.
// At each scheduled scan, the live service evaluates the latest CLOSED 5m bar
// available at that minute, not a candle that has not closed yet.
const scanCadence = { min_minutes: 7, max_minutes: 8, mean_minutes: 7.5 };
const scanDue = new Uint8Array(entry.length);
const symbolPhaseMinutes = [...symbol].reduce((n,ch)=>n+ch.charCodeAt(0),0) % 8;
let scanAt = Math.ceil(entry[0].ts / 60000) * 60000 + symbolPhaseMinutes * 60000;
let scanInterval = 7 * 60000;
let scanPointer = 0, scheduledScans = 0;
while (scanAt <= entry.at(-1).ts + step) {
  while (scanPointer < entry.length && entry[scanPointer].ts + step <= scanAt) scanPointer++;
  const evaluatedIndex = scanPointer - 1;
  if (evaluatedIndex >= 0) { scanDue[evaluatedIndex] = 1; scheduledScans++; }
  scanAt += scanInterval;
  scanInterval = scanInterval === 7 * 60000 ? 8 * 60000 : 7 * 60000;
}
const nextEntryGap = new Array(entry.length).fill(entry.length);
let nextGap = entry.length;
for(let i=entry.length-1;i>0;i--){
  if(entry[i].ts-entry[i-1].ts!==step)nextGap=i;
  nextEntryGap[i-1]=nextGap;
}
function runSegment(filters, from, to) {
  const trades=[]; let busyUntil=-1; const dailyR=new Map();
  const diagnostics={skipped_entry_gap_windows:0,skipped_trend_gap_windows:0,unresolved_at_gap:0,scheduled_scan_bars:0};
  for(let i=from;i<to;i++){
    if(!scanDue[i])continue;
    diagnostics.scheduled_scan_bars++;
    if(i<=busyUntil)continue;
    const c=entry[i], now=c.ts+step, tc=trendAt(now), marketRegime=regimeAt(now);
    const entryDay=new Date(now).toISOString().slice(0,10);
    if((dailyR.get(entryDay)||0)<=-Math.abs(maxDailyLossR))continue;
    if(tc.length<60)continue;
    if(hasGap(tc,hstep)){diagnostics.skipped_trend_gap_windows++;continue;}
    const ec=entry.slice(Math.max(0,i-179),i+1);
    if(hasGap(ec,step)){diagnostics.skipped_entry_gap_windows++;continue;}
    const d=evaluateMtf({symbol,profile:"scalp5",trendCandles:tc,entryCandles:ec,now,fee,slippageBps,filters});
    if(d.decision!=="LONG"&&d.decision!=="SHORT")continue;
    const gapAt=nextEntryGap[i];
    const futureEnd=Math.min(to,gapAt);
    const future=entry.slice(i+1,futureEnd);
    const r=simulate(d.decision,d.entry,d.stop_loss,d.tp1,d.tp2,now,future,expiryBars,{fee,slipBps:slippageBps,funding,finalize:false,expire:false});
    if(r.result_r===null){if(gapAt<to)diagnostics.unresolved_at_gap++;break;}
    trades.push({symbol,direction:d.decision,regime:marketRegime,result_r:r.result_r,status:r.status,entry_ts:now,exit_ts:r.exit_ts,net_rr:d.net_rr,sl_atr:d.sl_atr});
    const exitDay=new Date(r.exit_ts).toISOString().slice(0,10);
    dailyR.set(exitDay,(dailyR.get(exitDay)||0)+r.result_r);
    busyUntil=i+r.bars_held+cooldownBars;
  }
  trades.diagnostics=diagnostics;
  return trades;
}
function metrics(ts){
 const rs=ts.map(x=>x.result_r),wins=rs.filter(x=>x>0),loss=rs.filter(x=>x<=0),grossWin=wins.reduce((a,b)=>a+b,0),grossLoss=-loss.reduce((a,b)=>a+b,0);
 let eq=0,peak=0,dd=0;for(const x of rs){eq+=x;peak=Math.max(peak,eq);dd=Math.max(dd,peak-eq);}
 return {trades:rs.length,wins:wins.length,losses:loss.length,win_rate:rs.length?wins.length/rs.length:null,pf:grossLoss?grossWin/grossLoss:null,net_r:rs.reduce((a,b)=>a+b,0),expectancy_r:rs.length?rs.reduce((a,b)=>a+b,0)/rs.length:null,max_drawdown_r:dd};
}
const foldRows=[], chosen=[], walkForwardOos=[];
const baselineOos=[];
for(const f of foldDefs){
  console.log(`Fold ${f.fold+1}/${folds}: selecting on ${f.isEnd-f.isStart} IS bars...`);
  let best=null;
  for(const cand of candidates){
    const ts=runSegment({...DEFAULT_MTF_FILTERS,...cand.p},f.isStart,f.isEnd);
    const m=metrics(ts);
    if(m.trades>=5&&m.expectancy_r!==null&&Number.isFinite(m.expectancy_r)){
      const score=(m.pf??0)>0?m.expectancy_r:-Infinity;
      if(best===null||score>best.metrics.expectancy_r)best={id:cand.id,p:cand.p,metrics:m};
    }
  }
  const base=runSegment(DEFAULT_MTF_FILTERS,f.oosStart,f.oosEnd);
  baselineOos.push(...base);
  if(!best){
    foldRows.push({fold:f.fold,selected:null,baseline_oos:metrics(base),note:"No IS candidate reached five resolved trades"});
    continue;
  }
  // Strict walk-forward: only this fold's IS data selects its parameters.
  // Evaluate that selected parameter set only on this fold's later OOS window.
  const selected=runSegment({...DEFAULT_MTF_FILTERS,...best.p},f.oosStart,f.oosEnd);
  chosen.push(best.id);
  walkForwardOos.push(...selected);
  foldRows.push({fold:f.fold,selected:best.id,parameters:best.p,is:best.metrics,candidate_oos:metrics(selected),baseline_oos:metrics(base),diagnostics:{candidate:selected.diagnostics,baseline:base.diagnostics}});
}
const baseM=metrics(baselineOos);
const candidateOos=walkForwardOos;
const candidateM=metrics(candidateOos);
const byRegime = (trades) => Object.fromEntries([...new Set(trades.map(t=>t.regime || "UNKNOWN"))].sort().map(rg=>[rg,metrics(trades.filter(t=>t.regime===rg))]));
const freq={};for(const id of chosen)freq[id]=(freq[id]||0)+1;
const modal=Object.entries(freq).sort((a,b)=>b[1]-a[1])[0]||null;
const modalShare=modal?modal[1]/folds:0;
// Modal selection frequency is a stability diagnostic only. Do not replay a
// candidate selected using later folds across earlier OOS periods: that leaks
// future in-sample information into the past and invalidates the OOS estimate.
const betterFolds=foldRows.filter(x=>x.selected&&x.candidate_oos?.expectancy_r!==null&&
  x.candidate_oos.expectancy_r>(x.baseline_oos?.expectancy_r??-Infinity)).length;
const reasons=[];
if(!modal)reasons.push("No stable candidate was selected in-sample");
if(candidateM.trades<30)reasons.push(`Only ${candidateM.trades} resolved walk-forward OOS trades (<30)`);
if(!(candidateM.pf>1&&candidateM.expectancy_r>0))reasons.push("Walk-forward OOS PF/expectancy is not positive");
if(betterFolds<Math.ceil(folds*0.75))reasons.push(`Selected candidate beats baseline in only ${betterFolds}/${folds} folds`);
if(modalShare<0.5)reasons.push(`Parameter selection unstable; modal candidate in ${Math.round(modalShare*100)}% folds`);
const report={
 generated_at:new Date().toISOString(),symbol,timeframe:tf,trend_timeframe:htf,days,fee,slippage_bps:slippageBps,issuance_window_bars:expiryBars,position_expiry:"disabled_after_entry (matches live tracker)",cooldown_bars:cooldownBars,max_daily_loss_r:maxDailyLossR,
 data:{entry_candles:entry.length,trend_candles:trend.length,funding_points:funding.length,gaps,scheduled_scans:scheduledScans,scan_cadence:scanCadence,scheduler_model:"10 symbols per 1-minute cron tick across 75 symbols; alternating 7m/8m per-symbol revisit; evaluate latest closed 5m candle available at scan time",policy:"skip any decision window with a gap; truncate trade simulation at the next missing candle"},
 method:"Production evaluateMtf + production simulate; closed candles only; live no-expiry-after-entry lifecycle; fee/slippage/historical funding; anchored purged walk-forward; each fold selects only from its own IS window and evaluates only that fold later in time; per-symbol live scan cadence approximated as alternating 7m/8m revisits with latest-closed-5m-bar semantics; market regime is derived from past-only 4h features; no pooled modal-candidate replay; no settings writes.",
 baseline_oos:baseM,candidate_oos:candidateM,baseline_by_regime:byRegime(baselineOos),candidate_by_regime:byRegime(candidateOos),folds:foldRows,selection_frequency:freq,modal_candidate:modal?.[0]||null,modal_share:modalShare,candidate_oos_policy:"fold_specific_walk_forward_selection",
 verdict:reasons.length?"REJECTED":"APPROVABLE_FOR_SHADOW_ONLY",reasons,applied:false
};
await mkdir("artifacts",{recursive:true});
await writeFile(`artifacts/mtf-optimization-${symbol}.json`,JSON.stringify(report,null,2));
console.log(JSON.stringify({baseline_oos:baseM,candidate_oos:candidateM,folds:foldRows,verdict:report.verdict,reasons},null,2));
