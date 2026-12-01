const fmt = new Intl.NumberFormat('ru-RU', {minimumFractionDigits:2, maximumFractionDigits:2});
export const money = n => fmt.format(n / 100) + ' ₽';
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const date = iso => iso.split('-').reverse().join('.');
export function shiftCard(details, daily = false) {
  const {businessDate, replaced, result} = details;
  return { title: daily ? 'Итог дня' : replaced ? 'Исправление за смену' : 'Распределено за смену',
    subtitle: date(businessDate), rows: result.payouts.map(p=>({name:p.employeeName, value:money(p.amountKopecks)})),
    footer:[['Общая часть после 8%',money(result.commonNetKopecks)],
      ['Утро + вечер после 8%',money(result.shiftNetKopecks)],
      ['Всего распределено',money(result.distributedKopecks)]] };
}
export function missingDayCard(day) {
  return {title:'Итог дня', subtitle:date(day), rows:[], footer:[['Расчёт не сохранён','']], note:'Проверьте смену: начисления отсутствуют.'};
}
export function totalsCard(kind, from, to, rows) {
  const sum = key => rows.reduce((a,r)=>a+Number(r[key]||0),0);
  const difference = sum('earned') - sum('scheduled') - sum('manual');
  return {title:kind==='month'?'Итог месяца':'Закрытие периода', subtitle:date(from)+' — '+date(to),
    rows:rows.map(r=>({name:r.employeeName,value:money(r.earned),
      detail:'По графику: '+money(r.scheduled)+' · записано вручную: '+money(r.manual),
      extra:r.earned!==r.scheduled+r.manual?'Расхождение учёта: '+money(r.earned-r.scheduled-r.manual):''})),
    footer:[['Всего начислено',money(sum('earned'))],['Уходит в выплаты по графику',money(sum('scheduled'))],
      ['Записано вручную',money(sum('manual'))],['Остаток закрытого периода',money(0)],
      ...(difference?[['Расхождение учёта',money(difference)]]:[])],
    note:'По графику — без подтверждения банка.'};
}
export function cardText(card) {
  return [card.title,card.subtitle,'',...card.rows.flatMap(r=>[r.name+' — '+r.value,...(r.detail?[r.detail]:[]),...(r.extra?[r.extra]:[])]),'',...card.footer.map(([k,v])=>k+(v?': '+v:'')),...(card.note?[card.note]:[])].join('\n');
}
