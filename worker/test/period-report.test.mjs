import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { periodBalance } from '../src/index.js';
import { reportWindows, runScheduledReports } from '../src/scheduled-reports.js';
import { renderPng } from '../src/report-png.js';
import { shiftCard, totalsCard, renderCardSvg } from '../src/report-card.js';
import { sendReportCard } from '../src/group-report.js';
import { calculateDistribution } from '../src/calc.js';

function setup() {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE calculations(id TEXT PRIMARY KEY,business_date TEXT,is_active INTEGER,total_kopecks INTEGER,morning_kopecks INTEGER,evening_kopecks INTEGER); CREATE TABLE payouts(calculation_id TEXT,employee_name TEXT,position INTEGER,amount_kopecks INTEGER); CREATE TABLE payments(employee_name TEXT,business_date TEXT,amount_kopecks INTEGER,created_by_telegram_id TEXT);');
  sqlite.exec(readFileSync(new URL('../migrations/0008_report_deliveries.sql',import.meta.url),'utf8'));
  sqlite.exec("CREATE TABLE automatic_period_closures(close_date TEXT PRIMARY KEY); INSERT INTO automatic_period_closures VALUES ('2026-11-30')");
  const env={DB:{prepare(sql){return {bind(...args){const stmt=sqlite.prepare(sql);return {first:async()=>stmt.get(...args),all:async()=>({results:stmt.all(...args)}),run:async()=>({meta:{changes:stmt.run(...args).changes}})};}}}}};
  const add=(id,day,amount,active=1)=>{sqlite.prepare('INSERT INTO calculations VALUES(?,?,?,0,0,0)').run(id,day,active);sqlite.prepare('INSERT INTO payouts VALUES(?,?,1,?)').run(id,'Анна',amount);};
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
test('PNG screenshot-like card renders with Cyrillic font and Telegram receives image',async()=>{
  const result=calculateDistribution({totalKopecks:497600,morningKopecks:0,eveningKopecks:0,employees:['Александр','Александра','']});
  const card=shiftCard({businessDate:'2026-12-01',result});
  assert.match(renderCardSvg(card),/Александр/);assert.match(renderCardSvg(card),/2\s288,96/);
  const fonts=['400Regular/NotoSans_400Regular.ttf','700Bold/NotoSans_700Bold.ttf'].map(p=>readFileSync(new URL('../node_modules/@expo-google-fonts/noto-sans/'+p,import.meta.url)));
  const png=await renderPng(card,fonts);
  assert.deepEqual([...png.slice(0,8)],[137,80,78,71,13,10,26,10]);assert.ok(png.length>10000);
  const report=await sendReportCard({TELEGRAM_BOT_TOKEN:'test',TIPS_GROUP_CHAT_ID:'-1001234567890'},card,async()=>png,async(url,req)=>{
    assert.match(url,/sendPhoto$/);assert.equal(req.body.get('chat_id'),'-1001234567890');assert.equal(req.body.get('photo').type,'image/png');return {ok:true,json:async()=>({ok:true})};
  });
  assert.equal(report.status,'sent');
});
test('scheduled reports use a delivery key and do not duplicate on repeated cron',async()=>{
  const {env}=setup();env.TELEGRAM_BOT_TOKEN='test';env.TIPS_GROUP_CHAT_ID='-1001234567890';
  let calls=0;
  const render=async()=>new Uint8Array([137,80,78,71]);
  const send=async()=>{calls++;return {ok:true,json:async()=>({ok:true})}};
  const first=await runScheduledReports(env,'2026-12-01',render,send);
  assert.equal(first.length,3);assert.equal(calls,3);
  assert.equal((await runScheduledReports(env,'2026-12-01',render,send)).length,0);assert.equal(calls,3);
});
test('historical corrections are shown as reconciliation differences',()=>{
  const card=totalsCard('period','2026-11-16','2026-11-30',[{employeeName:'Анна',earned:11000,scheduled:10000,manual:0}]);
  assert.match(renderCardSvg(card),/Расхождение учёта/);
});
