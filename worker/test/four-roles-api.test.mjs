import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync,readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import worker from '../src/index.js';
import { buildScheduledCard } from '../src/scheduled-reports.js';

test('authenticated Worker saves, restores and audits four slots in migrated D1 schema',async()=>{
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  const dir=new URL('../migrations/',import.meta.url);
  for(const name of readdirSync(dir).filter(x=>x.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(name,dir),'utf8'));
  const env={TELEGRAM_BOT_TOKEN:'test-only',OWNER_TELEGRAM_USER_ID:'10101',DB:{
    prepare(sql){return {bind(...args){const stmt=db.prepare(sql);return {first:async()=>stmt.get(...args),all:async()=>({results:stmt.all(...args)}),run:async()=>({meta:{changes:stmt.run(...args).changes}}),execute:()=>stmt.run(...args)};}};},
    async batch(stmts){db.exec('BEGIN');try{const result=stmts.map(s=>({meta:{changes:s.execute().changes}}));db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}
  }};
  const params=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id:10101,first_name:'Test'})});
  const key=createHmac('sha256','WebAppData').update(env.TELEGRAM_BOT_TOKEN).digest();
  params.set('hash',createHmac('sha256',key).update([...params.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>k+'='+v).join('\n')).digest('hex'));
  const call=(path,body)=>worker.fetch(new Request('https://test'+path,{method:body?'POST':'GET',headers:{'X-Telegram-Init-Data':params.toString(),'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})}),env);
  const businessDate='2026-12-01', employees=['Александр','Александра','Анна','Снежа'];
  const body={businessDate,totalKopecks:1000000,morningKopecks:100000,dayKopecks:400000,dayInputMode:'cumulative-v1',eveningKopecks:200000,employees};
  const stale=await call('/api/calculations',{...body,dayInputMode:undefined});assert.equal(stale.status,400);
  const save=await call('/api/calculations',body);const saved=await save.json();
  assert.equal(save.status,201,JSON.stringify(saved));
  assert.deepEqual(saved.payouts.map(p=>p.amountKopecks),[314334,314334,191666,99666]);
  const status=await (await call('/api/day-status?date='+businessDate)).json();
  assert.equal(status.calculation.dayKopecks,300000);assert.deepEqual(status.calculation.employees,employees);
  const range='?from='+businessDate+'&to='+businessDate;
  const history=await (await call('/api/history'+range)).json();assert.equal(history.items[0].dayKopecks,300000);assert.equal(history.items[0].payouts.length,4);
  const report=await buildScheduledCard(env,{kind:'day',from:businessDate,to:businessDate});assert.match(report.text,/День:/);assert.doesNotMatch(report.text,/Коэффициент/);
  const correction=await call('/api/calculations',{...body,dayKopecks:300000,replace:true});assert.equal(correction.status,201,await correction.text());
  const audit=await (await call('/api/audit-history'+range)).json();assert.equal(audit.items.length,2);assert.equal(audit.items.filter(x=>x.isActive).length,1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payouts').get().n,8); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calculations WHERE rounding_version=2').get().n,2); db.close();
});
