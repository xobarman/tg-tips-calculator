import { readFileSync } from 'node:fs';
import { runScheduledReports } from './scheduled-reports.js';
import { renderPng } from './report-png.js';
const env=process.env;
const target=env.REPORT_ENV;
if(!['dev','prod'].includes(target)) throw Error('Invalid report environment');
if(target==='prod'&&env.GITHUB_REF!=='refs/heads/main') throw Error('Production report requires main');
const groupId=target==='prod'?env.TIPS_GROUP_CHAT_ID:env.TIPS_TEST_GROUP_CHAT_ID;
if(!groupId){console.log('Group not configured; no reports sent.');process.exit(0);}
if(!/^-\d{5,20}$/.test(groupId)||!env.TELEGRAM_BOT_TOKEN) throw Error('Invalid Telegram report configuration');
const account=env.CLOUDFLARE_ACCOUNT_ID,token=env.CLOUDFLARE_API_TOKEN,dbId=env.REPORT_DB_ID;
if(!account||!token||!dbId) throw Error('D1 report configuration missing');
const endpoint='https://api.cloudflare.com/client/v4/accounts/'+account+'/d1/database/'+dbId+'/query';
const query=async(sql,params)=>{
  const r=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({sql,params}),signal:AbortSignal.timeout(20000)});
  const data=await r.json();
  if(!r.ok||!data.success||!data.result?.[0]?.success) throw Error('D1 report query failed: HTTP '+r.status);
  return data.result[0];
};
const DB={prepare(sql){return {bind(...args){return {all:()=>query(sql,args),first:async()=>(await query(sql,args)).results?.[0]||null,run:()=>query(sql,args)};}}}};
const parts=new Intl.DateTimeFormat('en-US',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));
let today=p.year+'-'+p.month+'-'+p.day;
if(env.REPORT_DAY) {
  const d=new Date(env.REPORT_DAY+'T00:00:00Z');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(env.REPORT_DAY)||Number.isNaN(d.getTime())||d.toISOString().slice(0,10)!==env.REPORT_DAY||env.REPORT_DAY>=today) throw Error('Report day must be a completed Moscow business day');
  d.setUTCDate(d.getUTCDate()+1);today=d.toISOString().slice(0,10);
}
const fonts=['400Regular/NotoSans_400Regular.ttf','700Bold/NotoSans_700Bold.ttf'].map(p=>readFileSync(new URL('../node_modules/@expo-google-fonts/noto-sans/'+p,import.meta.url)));
const result=await runScheduledReports({DB,TELEGRAM_BOT_TOKEN:env.TELEGRAM_BOT_TOKEN,TIPS_GROUP_CHAT_ID:groupId},today,card=>renderPng(card,fonts));
console.log(JSON.stringify(result));
if(result.some(r=>r.status==='failed')) process.exitCode=1;
