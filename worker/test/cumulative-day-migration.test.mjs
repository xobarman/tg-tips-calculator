import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { calculateDistribution, dayIntervalFromCumulative, EMPLOYEES } from '../../calc.mjs';
test('migration appends corrected exact distributions and preserves old payouts',()=>{
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  const dir=new URL('../migrations/',import.meta.url);
  for(const name of readdirSync(dir).filter(x=>x.endsWith('.sql') && x<'0012').sort()) db.exec(readFileSync(new URL(name,dir),'utf8'));
  const desired=[];
  for(let mask=1;mask<16;mask++){
    // Need recipients for common, morning and day; test different rounding
    // and evening recipients without changing any eligibility rule.
    if(!(mask&7)||!(mask&11))continue;
    const employees=EMPLOYEES.slice(0,4).map((e,i)=>mask&(1<<i)?e:'');
    const input={totalKopecks:120007+mask,morningKopecks:20101+mask,dayKopecks:90002,eveningKopecks:mask&3?201:0,employees};
    const old=calculateDistribution(input);
    const fixed=calculateDistribution({...input,dayKopecks:dayIntervalFromCumulative(input.morningKopecks,input.dayKopecks)});
    const id='old-'+mask;
    const date='2026-12-'+String(15+mask);
    db.prepare(`INSERT INTO calculations(id,business_date,total_kopecks,morning_kopecks,day_kopecks,evening_kopecks,participant_count,created_by_telegram_id,day_submitter_telegram_id,rounding_version) VALUES(?,?,?,?,?,?,?,?,?,2)`).run(id,date,input.totalKopecks,input.morningKopecks,input.dayKopecks,input.eveningKopecks,old.participantCount,'1001','1002');
    for(const r of old.payouts)db.prepare('INSERT INTO payouts VALUES(?,?,?,?)').run(id,r.employeeName,r.position,r.amountKopecks);
    desired.push({id,date,old,fixed,input});
  }
  const oldRows=db.prepare('SELECT * FROM payouts ORDER BY calculation_id,position').all();
  const originalCount=db.prepare('SELECT COUNT(*) AS n FROM calculations').get().n;
  db.exec(readFileSync(new URL('0012_cumulative_day_correction.sql',dir),'utf8'));
  for(const d of desired){
    const c=db.prepare('SELECT * FROM calculations WHERE business_date=? AND is_active=1').get(d.date);
    assert.equal(c.day_input_version,1);
    assert.equal(c.day_kopecks,d.input.dayKopecks-d.input.morningKopecks);
    assert.equal(c.day_submitter_telegram_id,'1002');
    assert.equal(db.prepare('SELECT is_active FROM calculations WHERE id=?').get(d.id).is_active,0);
    const payouts=db.prepare('SELECT position,amount_kopecks FROM payouts WHERE calculation_id=? ORDER BY position').all(c.id);
    assert.deepEqual(payouts.map(p=>[p.position,p.amount_kopecks]),d.fixed.payouts.map(p=>[p.position,p.amountKopecks]));
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calculations').get().n,originalCount*2);
  assert.deepEqual(db.prepare("SELECT * FROM payouts WHERE calculation_id LIKE 'old-%' AND calculation_id NOT LIKE '%:cumulative-day-v1' ORDER BY calculation_id,position").all(),oldRows);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM day_cumulative_corrections').get().n,desired.length);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  db.close();
});
