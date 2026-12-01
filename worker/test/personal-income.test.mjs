import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { personalRoute, personalSummary, personalWrite, personalIdentity, scheduledDay, SHIFT_RATE } from '../src/personal-income.js';
import worker from '../src/index.js';
import { createHmac } from 'node:crypto';
function fixture(){
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE calculations(id TEXT PRIMARY KEY,business_date TEXT,is_active INTEGER); CREATE TABLE payouts(calculation_id TEXT,employee_name TEXT,amount_kopecks INTEGER); CREATE TABLE staff_access(telegram_id TEXT PRIMARY KEY,employee_name TEXT,active INTEGER,can_correct INTEGER);');
  db.exec(readFileSync(new URL('../migrations/0009_personal_income.sql',import.meta.url),'utf8'));
  db.exec("INSERT INTO staff_access VALUES ('10101','Анна',1,0),('20202','Снежа',1,0),('30303','Анна',0,0),('40404','Инга',1,0); INSERT INTO calculations VALUES ('a','2026-12-01',1),('b','2026-12-02',1),('old','2026-12-01',0); INSERT INTO payouts VALUES ('a','Анна',200000),('a','Снежа',100000),('b','Анна',300000),('old','Анна',999999)");
  const env={TELEGRAM_BOT_TOKEN:'test-only-not-real',OWNER_TELEGRAM_USER_ID:'50505',ALLOWED_TELEGRAM_USER_IDS:'60606',DB:{prepare(sql){return {bind(...args){const q=db.prepare(sql);return {first:async()=>q.get(...args),all:async()=>({results:q.all(...args)}),run:async()=>({meta:{changes:q.run(...args).changes}})};}}}}};
  return {db,env};
}
const anna={id:'10101',name:'Анна'},snezha={id:'20202',name:'Снежа'},today='2026-12-02';
const read=(env,i=anna,m='2026-12',t=today)=>personalSummary(env,i,m,t);
test('personal income derives active official tips and worked shifts; fixed 4666 rate',async()=>{
  const {env}=fixture();const s=await read(env);assert.equal(s.shifts,2);assert.equal(s.base.card,500000);assert.equal(s.base.wage,933200);assert.equal(s.rate,466600);assert.equal(s.total,1433200);
});
test('cash uses id and date, repeat is replacement not double count; adjustments isolated',async()=>{
  const {env,db}=fixture();
  await personalWrite(env,anna,'cash',{date:today,amountKopecks:150000},today);
  await personalWrite(env,anna,'cash',{date:today,amountKopecks:180000},today);
  await personalWrite(env,anna,'adjust',{month:'2026-12',delta:{card:-10000,cash:0,wage:-200000}},today);
  assert.deepEqual((await read(env)).income,{card:490000,cash:180000,wage:733200});
  const other=await read(env,snezha);assert.deepEqual(other.income,{card:100000,cash:0,wage:SHIFT_RATE});
  assert.equal(db.prepare('SELECT SUM(amount_kopecks) AS total FROM payouts WHERE employee_name=?').get('Анна').total,1499999);
  db.exec("INSERT INTO calculations VALUES ('c','2026-12-03',1); INSERT INTO payouts VALUES ('c','Анна',400000)");
  const next=await read(env,anna,'2026-12','2026-12-03');assert.equal(next.income.card,890000);assert.equal(next.income.wage,1199800);
  assert.deepEqual((await read(env,anna,'2027-01','2027-01-01')).adjustments,{card:0,cash:0,wage:0});
  await personalWrite(env,anna,'adjust',{month:'2026-12',delta:{card:0,cash:0,wage:0}},today);assert.equal((await read(env)).income.wage,933200);
});
test('cyclic schedules continue across months; planned shifts never count as earned salary',async()=>{
  const {env}=fixture();await personalWrite(env,anna,'schedule',{mode:'22',anchorDate:'2026-12-01'},today);
  const dec=await read(env);assert.equal(dec.days[0].planned,true);assert.equal(dec.days[2].planned,false);assert.equal(dec.shifts,2);assert.equal(dec.planned,16);
  const jan=await read(env,anna,'2027-01','2027-01-01');assert.equal(jan.days[0].planned,false);assert.equal(jan.days[1].planned,true);assert.equal(jan.shifts,0);
  assert.equal(scheduledDay('2026-12-06',{mode:'52',anchor_date:'2026-12-01'}),false);assert.equal(scheduledDay('2026-12-08',{mode:'52',anchor_date:'2026-12-01'}),true);
});
test('floating plans and personal actual shift overrides are independent',async()=>{
  const {env}=fixture();await personalWrite(env,anna,'day',{date:'2026-12-06',field:'planned',value:true},today);
  await personalWrite(env,anna,'day',{date:'2026-11-30',field:'worked',value:true},today);
  assert.equal((await read(env,anna,'2026-11')).shifts,1);assert.equal((await read(env)).days[5].planned,true);
  await personalWrite(env,anna,'day',{date:'2026-12-01',field:'worked',value:false},today);
  const s=await read(env);assert.equal(s.shifts,1);assert.equal(s.base.card,500000);assert.equal(s.days[0].automatic,true);
  await personalWrite(env,anna,'day',{date:'2026-12-01',field:'worked',value:null},today);assert.equal((await read(env)).shifts,2);
});
test('invalid dates, future worked and unbound/revoked access rejected',async()=>{
  const {env}=fixture();
  await assert.rejects(personalWrite(env,anna,'day',{date:'2026-12-03',field:'worked',value:true},today));
  await assert.rejects(personalWrite(env,anna,'day',{date:'2026-02-30',field:'planned',value:true},today));
  await assert.rejects(personalWrite(env,anna,'cash',{date:today,amountKopecks:-1},today));
  await assert.rejects(personalWrite(env,anna,'cash',{date:'2026-12-01',amountKopecks:100},today));
  await assert.rejects(personalIdentity(env,{id:30303},false),{status:403});
  await assert.rejects(personalIdentity(env,{id:60606},false),{status:403});
  assert.deepEqual(await personalIdentity(env,{id:50505},true),{id:'50505',name:'Александр'});
});
function auth(env,id){
  const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id,first_name:'Test'})});
  const key=createHmac('sha256','WebAppData').update(env.TELEGRAM_BOT_TOKEN).digest();
  const hash=createHmac('sha256',key).update([...p.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>k+'='+v).join('\n')).digest('hex');
  p.set('hash',hash);return p.toString();
}
test('real Worker routes authorize each identity; supplied target id cannot access someone else',async()=>{
  const {env}=fixture();
  const request=(id,path,body)=>worker.fetch(new Request('https://test'+path,{method:body?'POST':'GET',headers:{'X-Telegram-Init-Data':auth(env,id),'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})}),env);
  const a=await request(10101,'/api/personal?month=2026-12&telegram_id=20202');assert.equal(a.status,200);assert.equal(a.headers.get('Cache-Control'),'no-store');assert.equal((await a.json()).name,'Анна');
  const w=await request(10101,'/api/personal/adjust',{telegramId:'20202',employeeName:'Снежа',month:'2026-12',delta:{card:500,cash:0,wage:0}});assert.equal(w.status,200);
  assert.equal((await read(env)).adjustments.card,500);assert.equal((await read(env,snezha)).adjustments.card,0);
  assert.equal((await request(30303,'/api/personal')).status,403);
  const unauth=await worker.fetch(new Request('https://test/api/personal'),env);assert.equal(unauth.status,403);
});
