import { FEE_PERCENT } from './calc.js';

const formatter = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = kopecks => formatter.format(kopecks / 100) + ' ₽';

function displayDate(iso) {
  const [year, month, day] = iso.split('-');
  return [day, month, year].join('.');
}

export function formatCalculationReport({
  businessDate, replaced, createdByName, totalKopecks, morningKopecks, dayKopecks = 0, eveningKopecks, result,
}) {
  const commonCount = result.participantCount;
  const shiftCount = Math.min(2, commonCount);
  const commonGross = totalKopecks - morningKopecks - dayKopecks - eveningKopecks;
  const extended = dayKopecks > 0 || result.payouts.some(p => p.position === 4) || result.payouts.some((p,i) => p.position !== i+1);
  const coeff = result.coefficients;
  const share = n => n ? "1/"+n : "нет участников";
  const editor = String(createdByName || 'Сотрудник').replace(/[\r\n\t]+/g, ' ').slice(0, 90);
  const lines = [
    replaced ? '✏️ ЧАЕВЫЕ · ИСПРАВЛЕННЫЙ РАСЧЁТ' : '🧾 ЧАЕВЫЕ · НОВЫЙ РАСЧЁТ',
    'Дата смены: ' + displayDate(businessDate),
    'Сохранил: ' + editor,
    '',
    'Итого за день: ' + money(totalKopecks),
    'Утро: ' + money(morningKopecks),
    ...(extended ? ['День: ' + money(dayKopecks)] : []),
    'Вечер: ' + money(eveningKopecks),
    'Общая часть: ' + money(commonGross),
    '',
    'Общая часть после комиссии: ' + money(result.commonNetKopecks),
    (extended ? 'Утро + день + вечер после комиссии: ' : 'Утро + вечер после комиссии: ') + money(result.shiftNetKopecks),
    '',
    ...(extended ? ['Коэффициенты: общие '+share(coeff.common)+', утро '+share(coeff.morning)+', день '+share(coeff.day)+', вечер '+share(coeff.evening)] : [
      'Коэффициент общей части: 1/' + commonCount + ' на каждого',
      'Коэффициент утра/вечера: 1/' + shiftCount + ' первым ' + shiftCount]),
    '',
    'Распределение:',
    ...result.payouts.map(p => '• ' + p.employeeName + ' — ' + money(p.amountKopecks)),
    '',
    'Комиссия ' + FEE_PERCENT + '% — ' + money(totalKopecks - result.distributedKopecks) + ' (×0,92)',
    '',
    'Всего начислено за смену: ' + money(result.distributedKopecks),
  ];
  return lines.join('\n');
}

/**
 * Best-effort notification AFTER D1 commit. The absence/failure of Telegram
 * delivery must NEVER roll back tips or make the owner re-save the day.
 * The group ID is a Worker secret, intentionally isolated between DEV/PROD.
 */

export function reportEntities(text) {
  const entities = [];
  let offset = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('Комиссия ') || line.startsWith('Всего начислено за смену:')) {
      entities.push({ type:'bold', offset, length:line.length });
    }
    offset += line.length + 1;
  }
  return entities;
}

export async function sendReportText(env, text, send = fetch) {
  const groupId = String(env.TIPS_GROUP_CHAT_ID || '').trim();
  if (!groupId) return {status:'not_configured'};
  if (!/^-\d{5,20}$/.test(groupId) || !env.TELEGRAM_BOT_TOKEN) return {status:'failed'};
  try {
    const response = await send('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/sendMessage',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({chat_id:groupId,text,entities:reportEntities(text),disable_web_page_preview:true}),
      signal:AbortSignal.timeout(5000)
    });
    const data=await response.json();
    return {status:response.ok&&data?.ok===true?'sent':'failed'};
  } catch {return {status:'failed'};}
}
export async function notifyCalculationGroup(env, details, send=fetch) {
  return sendReportText(env,formatCalculationReport(details),send);
}
export async function deliverReport(env, key, getText, send=fetch) {
  if(!String(env.TIPS_GROUP_CHAT_ID||'').trim()) return {status:'not_configured'};
  const claim=await env.DB.prepare(`INSERT INTO report_deliveries(report_key,status) VALUES (?,'sending')
    ON CONFLICT(report_key) DO UPDATE SET status='sending',updated_at=CURRENT_TIMESTAMP
    WHERE status='failed' OR (status='sending' AND updated_at < datetime('now','-10 minutes'))`).bind(key).run();
  if(!claim.meta?.changes) return {status:'skipped'};
  let status='failed';
  try {
    const result=await sendReportText(env,await getText(),send);
    if(result.status==='sent') status='sent';
  } catch { /* delivery failure is separate from finance */ }
  await env.DB.prepare('UPDATE report_deliveries SET status=?,updated_at=CURRENT_TIMESTAMP WHERE report_key=?').bind(status,key).run();
  return {status};
}
