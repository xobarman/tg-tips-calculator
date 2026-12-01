import { resolveStaffAccess, STAFF_ACCESS_NAMES } from './staff-access.js';
export const SHIFT_RATE=466600;
const fail=(msg,status=400)=>{const e=new Error(msg);e.status=status;throw e;};
const validDate=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&!Number.isNaN(Date.parse(d+'T00:00:00Z'))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
export function bounds(month){
  if(typeof month!=='string'||!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month))fail('Некорректный месяц.');
  const from=month+'-01',d=new Date(from+'T00:00:00Z');d.setUTCMonth(d.getUTCMonth()+1);d.setUTCDate(0);
  return {from,to:d.toISOString().slice(0,10)};
}
const integer=(v,signed=false)=>{if(!Number.isSafeInteger(v)||Math.abs(v)>1000000000||(!signed&&v<0))fail('Некорректная сумма.');return v;};
const all=async(q)=> (await q.all()).results||[];
export async function personalIdentity(env,user,owner){
  const id=String(user.id);
  if(owner)return {id,name:'Александр'};
  const a=await resolveStaffAccess(env,id);
  if(!a.allowed||!STAFF_ACCESS_NAMES.includes(a.employeeName))fail('Для личного кабинета владелец должен привязать ваш аккаунт к сотруднику.',403);
  return {id,name:a.employeeName};
}
export function scheduledDay(date,schedule,manual){
  if(schedule.mode==='flex')return manual===1;
  if(!schedule.anchor_date)return false;
  const n=Math.round((Date.parse(date+'T00:00:00Z')-Date.parse(schedule.anchor_date+'T00:00:00Z'))/86400000);
  const cycle=schedule.mode==='22'?4:7;
  return ((n%cycle)+cycle)%cycle<(schedule.mode==='22'?2:5);
}
export async function personalSummary(env,identity,month,today){
  const {id,name}=identity,{from,to}=bounds(month);
  const [tips,cash,overrides,config,adj]=await Promise.all([
    all(env.DB.prepare('SELECT c.business_date AS day,SUM(p.amount_kopecks) AS amount FROM payouts p JOIN calculations c ON c.id=p.calculation_id WHERE c.is_active=1 AND p.employee_name=? AND c.business_date BETWEEN ? AND ? GROUP BY c.business_date').bind(name,from,to)),
    all(env.DB.prepare('SELECT business_date AS day,amount_kopecks AS amount FROM personal_cash WHERE telegram_id=? AND business_date BETWEEN ? AND ?').bind(id,from,to)),
    all(env.DB.prepare('SELECT business_date AS day,planned,worked FROM personal_days WHERE telegram_id=? AND business_date BETWEEN ? AND ?').bind(id,from,to)),
    env.DB.prepare('SELECT mode,anchor_date FROM personal_schedule WHERE telegram_id=?').bind(id).first(),
    env.DB.prepare('SELECT card_delta,cash_delta,wage_delta FROM personal_adjustments WHERE telegram_id=? AND month=?').bind(id,month).first()
  ]);
  const schedule=config||{mode:'flex',anchor_date:today};
  const t=new Map(tips.map(x=>[x.day,Number(x.amount)])),c=new Map(cash.map(x=>[x.day,Number(x.amount)])),o=new Map(overrides.map(x=>[x.day,x]));
  const days=[];
  for(let d=new Date(from+'T00:00:00Z');d.toISOString().slice(0,10)<=to;d.setUTCDate(d.getUTCDate()+1)){
    const day=d.toISOString().slice(0,10), row=o.get(day)||{};
    const automatic=day<=today&&t.has(day);
    const worked=day<=today&&(row.worked==null?automatic:Number(row.worked)===1);
    days.push({date:day,planned:scheduledDay(day,schedule,row.planned),worked,automatic,cardKopecks:t.get(day)||0,cashKopecks:c.get(day)||0});
  }
  const shifts=days.filter(x=>x.worked).length, planned=days.filter(x=>x.worked||x.planned).length;
  const base={card:days.reduce((a,x)=>a+x.cardKopecks,0),cash:days.reduce((a,x)=>a+x.cashKopecks,0),wage:shifts*SHIFT_RATE};
  const adjustments={card:Number(adj?.card_delta||0),cash:Number(adj?.cash_delta||0),wage:Number(adj?.wage_delta||0)};
  const income={card:base.card+adjustments.card,cash:base.cash+adjustments.cash,wage:base.wage+adjustments.wage};
  return {name,month,today,rate:SHIFT_RATE,schedule:{mode:schedule.mode,anchorDate:schedule.anchor_date},days,shifts,planned,base,adjustments,income,total:income.card+income.cash+income.wage};
}
export async function personalWrite(env,identity,action,body,today){
  const id=identity.id;
  if(action==='cash'){
    if(body.date!==today)fail('Наличные на главном экране вносятся за текущий день.');
    const amount=integer(body.amountKopecks);
    await env.DB.prepare('INSERT INTO personal_cash(telegram_id,business_date,amount_kopecks) VALUES(?,?,?) ON CONFLICT(telegram_id,business_date) DO UPDATE SET amount_kopecks=excluded.amount_kopecks').bind(id,today,amount).run();
  }else if(action==='schedule'){
    if(!['22','52','flex'].includes(body.mode)||!validDate(body.anchorDate))fail('Некорректный график.');
    await env.DB.prepare('INSERT INTO personal_schedule(telegram_id,mode,anchor_date) VALUES(?,?,?) ON CONFLICT(telegram_id) DO UPDATE SET mode=excluded.mode,anchor_date=excluded.anchor_date').bind(id,body.mode,body.anchorDate).run();
  }else if(action==='day'){
    if(!validDate(body.date)||!['planned','worked'].includes(body.field)||![null,true,false].includes(body.value))fail('Некорректная отметка.');
    if(body.field==='worked'&&body.date>today)fail('Будущая смена не может быть отработанной.');
    const col=body.field;
    await env.DB.prepare('INSERT INTO personal_days(telegram_id,business_date,'+col+') VALUES(?,?,?) ON CONFLICT(telegram_id,business_date) DO UPDATE SET '+col+'=excluded.'+col).bind(id,body.date,body.value===null?null:Number(body.value)).run();
  }else if(action==='adjust'){
    bounds(body.month);
    const delta=body.delta||{};
    await env.DB.prepare('INSERT INTO personal_adjustments(telegram_id,month,card_delta,cash_delta,wage_delta) VALUES(?,?,?,?,?) ON CONFLICT(telegram_id,month) DO UPDATE SET card_delta=excluded.card_delta,cash_delta=excluded.cash_delta,wage_delta=excluded.wage_delta').bind(id,body.month,integer(delta.card,true),integer(delta.cash,true),integer(delta.wage,true)).run();
  }else fail('Неизвестная операция.',404);
  return {ok:true};
}
export async function personalRoute(request,env,user,owner,today){
  const u=new URL(request.url),identity=await personalIdentity(env,user,owner);
  if(request.method==='GET'&&u.pathname==='/api/personal')return personalSummary(env,identity,u.searchParams.get('month')||today.slice(0,7),today);
  if(request.method==='POST'&&u.pathname.startsWith('/api/personal/'))return personalWrite(env,identity,u.pathname.slice('/api/personal/'.length),await request.json(),today);
  fail('Неизвестная операция.',404);
}
