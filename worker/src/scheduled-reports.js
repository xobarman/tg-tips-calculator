import { accrualPeriod } from './accruals.js';
import { EMPLOYEES, calculateDistribution } from './calc.js';
import { missingDayCard, totalsCard, cardText } from './report-card.js';
import { deliverReport, formatCalculationReport } from './group-report.js';

export function yesterdayIso(today) {
  const d=new Date(today+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()-1); return d.toISOString().slice(0,10);
}
export function reportWindows(today) {
  const day=yesterdayIso(today), period=accrualPeriod(day);
  const windows=[{key:'day-'+day,kind:'day',from:day,to:day}];
  if(day===period.to) windows.push({key:'period-'+day,kind:'period',from:period.from,to:day});
  if(today.endsWith('-01')) windows.push({key:'month-'+day.slice(0,7),kind:'month',from:day.slice(0,7)+'-01',to:day});
  return windows;
}
export async function buildScheduledCard(env, window) {
  const {kind,from,to}=window;
  if(kind==='day') {
    const c=await env.DB.prepare('SELECT id,total_kopecks,morning_kopecks,evening_kopecks,day_kopecks,created_by_name,rounding_version FROM calculations WHERE business_date=? AND is_active=1').bind(from).first();
    if(!c) return missingDayCard(from);
    const rows=(await env.DB.prepare('SELECT position,employee_name,amount_kopecks FROM payouts WHERE calculation_id=? ORDER BY position').bind(c.id).all()).results||[];
    const employees=[1,2,3,4].map(i=>rows.find(r=>r.position===i)?.employee_name||'');
    const result=calculateDistribution({totalKopecks:c.total_kopecks,morningKopecks:c.morning_kopecks,dayKopecks:c.day_kopecks,eveningKopecks:c.evening_kopecks,employees,roundingVersion:c.rounding_version});
    if(result.payouts.some(p=>rows.find(r=>r.position===p.position)?.amount_kopecks!==p.amountKopecks)) {
      throw new Error('Stored calculation does not match payout distribution');
    }
    return {text:formatCalculationReport({businessDate:from,createdByName:c.created_by_name,totalKopecks:c.total_kopecks,morningKopecks:c.morning_kopecks,dayKopecks:c.day_kopecks,eveningKopecks:c.evening_kopecks,result})};
  }
  const rows=(await env.DB.prepare(`WITH ledger AS (
    SELECT p.employee_name,p.amount_kopecks AS earned,0 AS scheduled,0 AS manual
    FROM payouts p JOIN calculations c ON c.id=p.calculation_id
    WHERE c.is_active=1 AND c.business_date BETWEEN ? AND ?
    UNION ALL SELECT employee_name,0,
      CASE WHEN created_by_telegram_id='AUTO_BANK_SCHEDULE' THEN amount_kopecks ELSE 0 END,
      CASE WHEN created_by_telegram_id='AUTO_BANK_SCHEDULE' THEN 0 ELSE amount_kopecks END
    FROM payments WHERE business_date BETWEEN ? AND ?
  ) SELECT employee_name,SUM(earned) AS earned,SUM(scheduled) AS scheduled,SUM(manual) AS manual
    FROM ledger GROUP BY employee_name`).bind(from,to,from,to).all()).results||[];
  const byName=new Map(rows.map(r=>[r.employee_name,r]));
  return totalsCard(kind,from,to,EMPLOYEES.map(employeeName=>({employeeName,earned:0,scheduled:0,manual:0,...byName.get(employeeName)})));
}

export async function runScheduledReports(env,today,send=fetch) {
  if(!/^-\d{5,20}$/.test(String(env.TIPS_GROUP_CHAT_ID||'').trim())||!env.TELEGRAM_BOT_TOKEN) return [];
  const outcomes=[];
  for(const window of reportWindows(today)) {
    let key=window.key;
    // A committed shift is reported immediately. Cron retries the same active
    // calculation only if its immediate report was not acknowledged.
    if(window.kind==='day') {
      const row=await env.DB.prepare('SELECT id FROM calculations WHERE business_date=? AND is_active=1').bind(window.from).first();
      if(row) key='shift-'+row.id;
    }
    const result=await deliverReport(env,key,async()=>{
      if(window.kind!=='day') {
        const close=await env.DB.prepare('SELECT close_date FROM automatic_period_closures WHERE close_date=?').bind(window.to).first();
        if(!close) throw Error('Automatic period close has not completed');
      }
      const report=await buildScheduledCard(env,window);
      return report.text || cardText(report);
    },send);
    if(result.status!=='skipped') outcomes.push({key,status:result.status});
  }
  return outcomes;
}
