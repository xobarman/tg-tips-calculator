import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { accrualPeriod } from './accruals.js';
import { sendReportText, formatCalculationReport } from './group-report.js';
import { calculateDistribution } from './calc.js';

const env=process.env;
assert.ok(env.TELEGRAM_BOT_TOKEN && env.OWNER_TELEGRAM_USER_ID && env.TIPS_GROUP_CHAT_ID,'Missing smoke configuration');
assert.equal(env.GITHUB_REF,'refs/heads/main');
const base='https://tg-tips-calculator.xobarman.workers.dev';
// Server-side signed, short-lived test fixture; never expose or persist it.
// All production finance requests below are GET; no synthetic ledger entries.
const params=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id:Number(env.OWNER_TELEGRAM_USER_ID),first_name:'Production smoke'})});
const check=[...params.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>k+'='+v).join('\n');
const key=createHmac('sha256','WebAppData').update(env.TELEGRAM_BOT_TOKEN).digest();
params.set('hash',createHmac('sha256',key).update(check).digest('hex'));
async function get(path, auth=true){
  const r=await fetch(base+path,{headers:auth?{'X-Telegram-Init-Data':params.toString()}:{},signal:AbortSignal.timeout(15000)});
  assert.equal(r.status,200,'Production '+path+' HTTP '+r.status);
  return r.json();
}
assert.equal((await get('/api/health',false)).ok,true);
const parts=new Intl.DateTimeFormat('en-US',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));
const today=p.year+'-'+p.month+'-'+p.day;
const period=accrualPeriod(today);
const d=new Date(period.from+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-1);
const previous=accrualPeriod(d.toISOString().slice(0,10));
const closed=await get('/api/period-balance?from='+previous.from+'&to='+previous.to);
assert.equal(closed.items.length,5);
assert.ok(closed.items.every(i=>i.dueKopecks===0),'Closed-period debt regression');
console.log('Production closed-period balance: all five zero; paid data retained.');
const opened=await get('/api/period-balance?from='+period.from+'&to='+period.to);
assert.equal(opened.items.length,5);
assert.ok(opened.items.every(i=>Number.isSafeInteger(i.dueKopecks)&&i.dueKopecks>=0));
console.log('Production open-period balance: valid.');
const result=calculateDistribution({totalKopecks:497600,morningKopecks:0,eveningKopecks:0,employees:['Александр','Александра','']});
const report='ТЕСТ NVK Tips — демонстрация формата. Не начисление и не выплата.\n\n'+formatCalculationReport({businessDate:today,createdByName:'Технический тест',totalKopecks:497600,morningKopecks:0,eveningKopecks:0,result});
assert.equal((await sendReportText(env,report)).status,'sent','Telegram rejected test report');
console.log('Telegram Bot API accepted one marked test report; no financial POST requests.');
