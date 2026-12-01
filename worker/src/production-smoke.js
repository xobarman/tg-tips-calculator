import assert from 'node:assert/strict';
const env=process.env;
assert.equal(env.GITHUB_REF,'refs/heads/main');
assert.ok(env.TELEGRAM_BOT_TOKEN && env.TIPS_GROUP_CHAT_ID);
const base='https://tg-tips-calculator.xobarman.workers.dev';
const health=await fetch(base+'/api/health');
assert.equal((await health.json()).ok,true);
const page=await (await fetch(base+'/?calendar-check='+Date.now())).text();
assert.ok(page.includes('id="rangeCalendar"') && page.includes('id="rangeToggle"'),'Live calendar missing');
console.log('Production calendar HTML verified.');
const token=env.TELEGRAM_BOT_TOKEN, group=env.TIPS_GROUP_CHAT_ID;
async function call(method,body){
  const r=await fetch('https://api.telegram.org/bot'+token+'/'+method,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
  const d=await r.json();if(!d.ok)throw Error(method+' rejected: '+d.description);return d.result;
}
const bot=await call('getMe',{});
const chat=await call('getChat',{chat_id:group});
assert.equal(String(chat.id),String(group));
const message=await call('sendMessage',{chat_id:group,text:'NVK Tips — технический тест доставки. Финансовые данные не изменены.'});
assert.equal(String(message.chat.id),String(group));
console.log(JSON.stringify({bot:bot.username,chatId:message.chat.id,title:message.chat.title,messageId:message.message_id,date:new Date(message.date*1000).toISOString(),threadId:message.message_thread_id??null}));
