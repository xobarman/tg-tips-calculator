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
export function renderCardSvg(card) {
  const width=920, x=64, right=width-64;
  let y=166;
  const lines=[];
  const text=(x,y,v,opts={})=>'<text x="'+x+'" y="'+y+'" font-size="'+(opts.size||26)+'" fill="'+(opts.color||'#eef4f7')+'" font-weight="'+(opts.bold?700:400)+'" text-anchor="'+(opts.end?'end':'start')+'">'+esc(v)+'</text>';
  for (const r of card.rows) {
    lines.push(text(x,y,r.name,{size:31,color:'#9aaeb9'}),text(right,y,r.value,{size:40,bold:true,end:true}));
    if(r.detail){ y+=35; lines.push(text(x,y,r.detail,{size:23,color:'#a2b3bf'})); }
    if(r.extra){ y+=30; lines.push(text(x,y,r.extra,{size:22,color:'#f9c977'})); }
    y+=27;
    lines.push('<path d="M'+x+' '+y+'H'+right+'" stroke="#2d414e" stroke-width="2"/>');
    y+=49;
  }
  y+=4;
  for (let i=0;i<card.footer.length;i++) {
    const [label,value]=card.footer[i]; const last=i===card.footer.length-1;
    lines.push(text(x,y,label,{size:25,color:last?'#14d9aa':'#a2b3bf',bold:last}),
      text(right,y,value,{size:29,color:last?'#14d9aa':'#eef4f7',bold:true,end:true})); y+=44;
  }
  if(card.note){ y+=9; lines.push(text(x,y,card.note,{size:22,color:'#a2b3bf'})); y+=40; }
  const height=y+34;
  return '<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'" viewBox="0 0 '+width+' '+height+'"><rect width="'+width+'" height="'+height+'" fill="#111e28"/><rect x="24" y="24" width="'+(width-48)+'" height="'+(height-48)+'" rx="26" fill="#192832" stroke="#30434e" stroke-width="2"/><g font-family="Noto Sans">'+text(x,78,card.title,{size:36,bold:true})+text(x,117,card.subtitle,{size:24,color:'#9aaeb9'})+lines.join('')+'</g></svg>';
}
export function cardText(card) {
  return [card.title,card.subtitle,'',...card.rows.flatMap(r=>[r.name+' — '+r.value,...(r.detail?[r.detail]:[]),...(r.extra?[r.extra]:[])]),'',...card.footer.map(([k,v])=>k+(v?': '+v:'')),...(card.note?[card.note]:[])].join('\n');
}
