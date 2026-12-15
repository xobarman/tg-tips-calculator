import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { periodBalance } from '../src/index.js';
import { reportWindows, runScheduledReports, buildScheduledCard } from '../src/scheduled-reports.js';
import { shiftCard, totalsCard, cardText } from '../src/report-card.js';
import { sendReportText, deliverReport } from '../src/group-report.js';
import { calculateDistribution } from '../src/calc.js';

function setup() {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE calculations(id TEXT PRIMARY KEY,business_date TEXT,is_active INTEGER,total_kopecks INTEGER,morning_kopecks INTEGER,evening_kopecks INTEGER,created_by_name TEXT,day_kopecks INTEGER DEFAULT 0,rounding_version INTEGER NOT NULL DEFAULT 1); CREATE TABLE payouts(calculation_id TEXT,employee_name TEXT,position INTEGER,amount_kopecks INTEGER); CREATE TABLE payments(employee_name TEXT,business_date TEXT,amount_kopecks INTEGER,created_by_telegram_id TEXT);');
  sqlite.exec(readFileSync(new URL('../migrations/0008_report_deliveries.sql',import.meta.url),'utf8'));
  sqlite.exec("CREATE TABLE automatic_period_closures(close_date TEXT PRIMARY KEY); INSERT INTO automatic_period_closures VALUES ('2026-11-30')");
  const env={DB:{prepare(sql){return {bind(...args){const stmt=sqlite.prepare(sql);return {first:async()=>stmt.get(...args),all:async()=>({results:stmt.all(...args)}),run:async()=>({meta:{changes:stmt.run(...args).changes}})};}}}}};
  const add=(id,day,amount,active=1)=>{sqlite.prepare('INSERT INTO calculations(id,business_date,is_active,total_kopecks,morning_kopecks,evening_kopecks) VALUES(?,?,?,0,0,0)').run(id,day,active);sqlite.prepare('INSERT INTO payouts VALUES(?,?,1,?)').run(id,'Анна',amount);};
  const pay=(day,amount)=>sqlite.prepare('INSERT INTO payments VALUES(?,?,?,?)').run('Анна',day,amount,'AUTO_BANK_SCHEDULE');
  return {sqlite,env,add,pay};
}
const url=(from,to)=>new URL('https://test/api/period-balance?from='+from+'&to='+to);
const anna=r=>r.items.find(x=>x.employeeName==='Анна');
test('production regression: September 9137.75 cannot reappear in November debt',async()=>{
  const {env,add,pay}=setup();
  add('sept','2026-09-20',913775);
  add('oct','2026-10-25',6102210);pay('2026-10-31',6102210);
  add('nov1','2026-11-15',3084071);pay('2026-11-15',3084071);
  add('nov2','2026-11-30',3439789);pay('2026-11-30',3439789);
  assert.deepEqual(anna(await periodBalance(url('2026-11-15','2026-11-30'),env,'2026-12-01')),
    {employeeName:'Анна',paidKopecks:6523860,dueKopecks:0});
  assert.equal(anna(await periodBalance(url('2026-11-16','2026-11-30'),env,'2026-12-01')).paidKopecks,3439789);
  add('dec','2026-12-01',100000);
  assert.equal(anna(await periodBalance(url('2026-12-01','2026-12-15'),env,'2026-12-01')).dueKopecks,100000);
});
test('second period isolates earlier dates and inactive revisions',async()=>{
  const {env,add,pay}=setup();
  add('old','2026-11-15',900000);add('inactive','2026-11-16',500000,0);add('new','2026-11-16',120000);
  assert.equal(anna(await periodBalance(url('2026-11-01','2026-11-30'),env,'2026-11-16')).dueKopecks,120000);
  pay('2026-11-16',20000);
  assert.equal(anna(await periodBalance(url('2026-11-16','2026-11-30'),env,'2026-11-16')).dueKopecks,100000);
});
test('schedule follows Moscow period boundaries including February and year rollover',()=>{
  assert.deepEqual(reportWindows('2026-12-01').map(w=>w.key),['day-2026-11-30','period-2026-11-30','month-2026-11']);
  assert.deepEqual(reportWindows('2026-12-16').map(w=>w.key),['day-2026-12-15','period-2026-12-15']);
  assert.equal(reportWindows('2027-01-01')[1].from,'2026-12-16');
  assert.equal(reportWindows('2028-03-01')[1].to,'2028-02-29');
  assert.equal(reportWindows('2026-12-02').length,1);
});
test('text report has Cyrillic, amounts and Telegram target',async()=>{
  const result=calculateDistribution({totalKopecks:497600,morningKopecks:0,eveningKopecks:0,employees:['Александр','Александра','']});
  const card=shiftCard({businessDate:'2026-12-01',result});
  const text=cardText(card);
  assert.match(text,/Александр/);assert.match(text,/2\s288,96/);
  const report=await sendReportText({TELEGRAM_BOT_TOKEN:'test',TIPS_GROUP_CHAT_ID:'-1001234567890'},text,async(url,req)=>{
    assert.match(url,/sendMessage$/);assert.equal(JSON.parse(req.body).chat_id,'-1001234567890');assert.equal(JSON.parse(req.body).text,text);return {ok:true,json:async()=>({ok:true})};
  });
  assert.equal(report.status,'sent');
});
test('scheduled reports use a delivery key and do not duplicate on repeated cron',async()=>{
  const {env}=setup();env.TELEGRAM_BOT_TOKEN='test';env.TIPS_GROUP_CHAT_ID='-1001234567890';
  let calls=0;
  const send=async()=>{calls++;return {ok:true,json:async()=>({ok:true})}};
  const first=await runScheduledReports(env,'2026-12-01',send);
  assert.equal(first.length,3);assert.equal(calls,3);
  assert.equal((await runScheduledReports(env,'2026-12-01',send)).length,0);assert.equal(calls,3);
});
test('historical corrections are shown as reconciliation differences',()=>{
  const card=totalsCard('period','2026-11-16','2026-11-30',[{employeeName:'Анна',earned:11000,scheduled:10000,manual:0}]);
  assert.match(cardText(card),/Расхождение учёта/);
});

test('cron skips already sent shift and retries a failed immediate notification',async()=>{
  const {env,sqlite}=setup();
  env.TELEGRAM_BOT_TOKEN='test';env.TIPS_GROUP_CHAT_ID='-1001234567890';
  sqlite.exec("INSERT INTO calculations(id,business_date,is_active,total_kopecks,morning_kopecks,evening_kopecks,created_by_name) VALUES('shift1','2026-12-01',1,100000,0,0,'Anna'); INSERT INTO payouts VALUES('shift1','Анна',1,92000);");
  let calls=0;
  const send=async(url,request)=>{calls++;assert.match(JSON.parse(request.body).text,/Анна/);return {ok:true,json:async()=>({ok:true})}};
  const failed=await deliverReport(env,'shift-shift1',()=> 'Анна',async()=>{throw Error('offline')});
  assert.equal(failed.status,'failed');
  assert.equal((await runScheduledReports(env,'2026-12-02',send))[0].status,'sent');
  assert.equal(calls,1);
  assert.equal((await runScheduledReports(env,'2026-12-02',send)).length,0);
  assert.equal(calls,1);
});
test('scheduled reports reproduce each stored rounding version without changing historical cents',async()=>{
  const {env,sqlite}=setup();
  const employees=['Александр','Александра','Анна','Снежа'];
  const input={totalKopecks:1000001,morningKopecks:25506,dayKopecks:366606,eveningKopecks:1106,employees};
  for(const version of [1,2]){
    const id='round-'+version,date='2026-12-0'+version;
    const r=calculateDistribution({...input,roundingVersion:version});
    sqlite.prepare('INSERT INTO calculations(id,business_date,is_active,total_kopecks,morning_kopecks,evening_kopecks,day_kopecks,rounding_version) VALUES(?,?,1,?,?,?,?,?)').run(id,date,input.totalKopecks,input.morningKopecks,input.eveningKopecks,input.dayKopecks,version);
    for(const p of r.payouts)sqlite.prepare('INSERT INTO payouts VALUES(?,?,?,?)').run(id,p.employeeName,p.position,p.amountKopecks);
    const report=await buildScheduledCard(env,{kind:'day',from:date,to:date});
    assert.match(report.text,version===1?/799,99/:/800,00/);
  }
});
