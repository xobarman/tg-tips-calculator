import { accrualPeriod } from './accruals.js';
import { EMPLOYEES, calculateDistribution } from './calc.js';
import { shiftCard, missingDayCard, totalsCard } from './report-card.js';
import { sendReportCard } from './group-report.js';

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
    const c=await env.DB.prepare('SELECT id,total_kopecks,morning_kopecks,evening_kopecks FROM calculations WHERE business_date=? AND is_active=1').bind(from).first();
    if(!c) return missingDayCard(from);
    const rows=(await env.DB.prepare('SELECT position,employee_name,amount_kopecks FROM payouts WHERE calculation_id=? ORDER BY position').bind(c.id).all()).results||[];
    const employees=[1,2,3].map(i=>rows.find(r=>r.position===i)?.employee_name||'');
    const result=calculateDistribution({totalKopecks:c.total_kopecks,morningKopecks:c.morning_kopecks,eveningKopecks:c.evening_kopecks,employees});
    if(result.payouts.some(p=>rows.find(r=>r.position===p.position)?.amount_kopecks!==p.amountKopecks)) {
      throw new Error('Stored calculation does not match payout distribution');
    }
    return shiftCard({businessDate:from,result},true);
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
// A retry may reclaim a failed or stale delivery. Telegram does not provide an
// idempotency key; a lost acknowledgement can still cause a duplicate.
export async function runScheduledReports(env,today,render,send=fetch) {
  if(!/^-\d{5,20}$/.test(String(env.TIPS_GROUP_CHAT_ID||'').trim())||!env.TELEGRAM_BOT_TOKEN) return [];
  const outcomes=[];
  for(const window of reportWindows(today)) {
    const claim=await env.DB.prepare(`INSERT INTO report_deliveries(report_key,status) VALUES (?,'sending')
      ON CONFLICT(report_key) DO UPDATE SET status='sending',updated_at=CURRENT_TIMESTAMP
      WHERE status='failed' OR (status='sending' AND updated_at < datetime('now','-10 minutes'))`).bind(window.key).run();
    if(!claim.meta?.changes) continue;
    let status='failed';
    try {
      if(window.kind!=='day') {
        const close=await env.DB.prepare('SELECT close_date FROM automatic_period_closures WHERE close_date=?').bind(window.to).first();
        if(!close) throw Error('Automatic period close has not completed');
      }
      const card=await buildScheduledCard(env,window);
      const result=await sendReportCard(env,card,render,send);
      if(result.status==='sent') status='sent';
    } catch { /* a retry must not affect financial data */ }
    await env.DB.prepare('UPDATE report_deliveries SET status=?,updated_at=CURRENT_TIMESTAMP WHERE report_key=?').bind(status,window.key).run();
    outcomes.push({key:window.key,status});
  }
  return outcomes;
}
