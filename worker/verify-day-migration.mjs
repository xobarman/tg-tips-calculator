import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { calculateDistribution, dayIntervalFromCumulative } from '../calc.mjs';

// Existing CI authorization only. No financial records are written to logs or artifacts.
const config=process.argv[2];
if(!['wrangler.prod.toml','wrangler.ci.toml'].includes(config)) throw Error('Unexpected config');
const run=(args)=>{
  const p=spawnSync(process.execPath,['node_modules/wrangler/bin/wrangler.js',...args],{encoding:'utf8',maxBuffer:16*1024*1024});
  if(p.error||p.status!==0) throw Error('D1 command failed: '+args.slice(0,3).join(' '));
  return p.stdout;
};
const query=sql=>{
  const result=JSON.parse(run(['d1','execute','DB','--remote','--config',config,'--json','--command',sql]));
  if(!Array.isArray(result)||!result.every(r=>r.success)) throw Error('D1 read failed');
  return result[0].results;
};
const totals=()=>query(`SELECT
  (SELECT COUNT(*) FROM calculations) AS calculations,
  (SELECT COUNT(*) FROM calculations WHERE is_active=1) AS active,
  (SELECT COUNT(*) FROM payouts) AS payouts,
  (SELECT COUNT(*) FROM payments) AS payments,
  (SELECT COALESCE(SUM(amount_kopecks),0) FROM payments) AS payment_kopecks,
  (SELECT COUNT(*) FROM automatic_period_closures) AS closures,
  (SELECT COUNT(*) FROM staff_access) AS staff`)[0];
const group=rows=>{
  const grouped=new Map();
  for(const row of rows){if(!grouped.has(row.id))grouped.set(row.id,[]);grouped.get(row.id).push(row);}
  return grouped;
};
const fields='c.id,c.business_date,c.total_kopecks,c.morning_kopecks,c.day_kopecks,c.evening_kopecks,c.rounding_version,p.position,p.employee_name,p.amount_kopecks';
const isNew=!query("SELECT name FROM sqlite_master WHERE type='table' AND name='day_cumulative_corrections'").length;
const before=totals();
let targets=new Map();
if(isNew){
  // The owner is correcting earlier records and was asked not to save the
  // current preview in the old UI. Stop rather than reinterpret a possibly
  // already-corrected current-day entry.
  if(config==='wrangler.prod.toml' && query("SELECT 1 FROM calculations WHERE is_active=1 AND business_date='2026-12-23' AND day_kopecks>0").length)
    throw Error('TODAY_REVIEW_REQUIRED: current-day checkpoint must be inspected before migration');
  targets=group(query(`SELECT ${fields} FROM calculations c JOIN payouts p ON p.calculation_id=c.id
    WHERE c.is_active=1 AND c.business_date>='2026-12-15' AND c.day_kopecks>0 AND c.morning_kopecks>0 ORDER BY c.id,p.position`));
  for(const rows of targets.values()){
    const r=rows[0],employees=Array.from({length:4},(_,i)=>rows.find(p=>p.position===i+1)?.employee_name||'');
    const oldInput={totalKopecks:r.total_kopecks,morningKopecks:r.morning_kopecks,dayKopecks:r.day_kopecks,eveningKopecks:r.evening_kopecks,employees,roundingVersion:r.rounding_version};
    const old=calculateDistribution(oldInput);
    if(!old.payouts.every(p=>rows.find(q=>q.position===p.position)?.amount_kopecks===p.amountKopecks))throw Error('Legacy payout mismatch');
    calculateDistribution({...oldInput,dayKopecks:dayIntervalFromCumulative(r.morning_kopecks,r.day_kopecks),roundingVersion:2});
  }
}
run(['d1','migrations','apply','DB','--remote','--config',config]);
const map=query('SELECT old_id,new_id,old_day_kopecks,new_day_kopecks FROM day_cumulative_corrections');
const old=group(query(`SELECT ${fields} FROM day_cumulative_corrections m JOIN calculations c ON c.id=m.old_id JOIN payouts p ON p.calculation_id=c.id ORDER BY c.id,p.position`));
const fixed=group(query(`SELECT ${fields} FROM day_cumulative_corrections m JOIN calculations c ON c.id=m.new_id JOIN payouts p ON p.calculation_id=c.id ORDER BY c.id,p.position`));
const state=query(`SELECT COUNT(*) AS invalid FROM day_cumulative_corrections m JOIN calculations old ON old.id=m.old_id JOIN calculations c ON c.id=m.new_id
  WHERE old.is_active<>0 OR c.day_input_version<>1 OR c.day_kopecks<>m.new_day_kopecks OR old.day_kopecks<>m.old_day_kopecks OR old.day_kopecks-c.day_kopecks<>old.morning_kopecks OR c.day_submitter_telegram_id<>COALESCE(old.day_submitter_telegram_id,old.created_by_telegram_id)`)[0];
if(state.invalid)throw Error('Migration metadata mismatch');
if(map.length!==old.size||map.length!==fixed.size)throw Error('Migration missing rows');
for(const m of map){
  const original=old.get(m.old_id), replacement=fixed.get(m.new_id);
  const a=original[0],b=replacement[0];
  const employees=Array.from({length:4},(_,i)=>original.find(p=>p.position===i+1)?.employee_name||'');
  const expected=calculateDistribution({totalKopecks:a.total_kopecks,morningKopecks:a.morning_kopecks,dayKopecks:dayIntervalFromCumulative(a.morning_kopecks,a.day_kopecks),eveningKopecks:a.evening_kopecks,employees,roundingVersion:2});
  if(a.total_kopecks!==b.total_kopecks||a.morning_kopecks!==b.morning_kopecks||a.evening_kopecks!==b.evening_kopecks||replacement.length!==expected.payouts.length||
    !expected.payouts.every(p=>replacement.some(q=>q.position===p.position&&q.employee_name===p.employeeName&&q.amount_kopecks===p.amountKopecks)))
    throw Error('Replacement payout mismatch');
}
if(isNew){
  const after=totals();
  if(map.length!==targets.size||!map.every(m=>targets.has(m.old_id)))throw Error('Target set changed');
  // Compare all original inputs and each preserved payout without logging them.
  for(const [id,rows] of targets){if(JSON.stringify(rows)!==JSON.stringify(old.get(id)))throw Error('Original financial row changed');}
  const payoutCount=[...targets.values()].reduce((sum,r)=>sum+r.length,0);
  if(after.calculations!==before.calculations+targets.size||after.payouts!==before.payouts+payoutCount||after.active!==before.active||
     ['payments','payment_kopecks','closures','staff'].some(k=>after[k]!==before[k]))throw Error('Ledger counts changed unexpectedly');
  // Ensure the replacement is still the active calculation at initial cutover.
  if(query("SELECT COUNT(*) AS n FROM day_cumulative_corrections m JOIN calculations c ON c.id=m.new_id WHERE c.is_active=1")[0].n!==targets.size)throw Error('Replacement not active');
  console.log('DAY_CORRECTION_VERIFIED originals='+targets.size+' preserved_payouts='+payoutCount+' payments_unchanged=true exact_payouts=true');
}else{
  console.log('DAY_CORRECTION_ALREADY_APPLIED verified_replacements='+map.length);
}
