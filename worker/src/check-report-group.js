const token=process.env.TELEGRAM_BOT_TOKEN, group=process.env.TIPS_GROUP_CHAT_ID;
if(!group){console.log('Report group not configured');process.exit(0);}
if(!/^-\d{5,20}$/.test(group)||!token) throw Error('Invalid group configuration');
async function telegram(method, body) {
  try {
    const response=await fetch('https://api.telegram.org/bot'+token+'/'+method,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
    const data=await response.json();
    if(!response.ok||!data.ok){console.log(method+' failed: '+(data.description||'HTTP '+response.status));return null;}
    return data.result;
  }catch{console.log(method+' request failed');return null;}
}
const bot=await telegram('getMe',{});
const chat=await telegram('getChat',{chat_id:group});
const member=bot&&chat?await telegram('getChatMember',{chat_id:group,user_id:bot.id}):null;
if(!chat||!member){console.log('Group access not confirmed');process.exitCode=1;}
else{
  const canSend=['administrator','creator'].includes(member.status)||(member.status==='member'&&chat.permissions?.can_send_messages!==false)||(member.status==='restricted'&&member.is_member&&member.can_send_messages===true);
  console.log(JSON.stringify({title:chat.title,type:chat.type,botStatus:member.status,canSend}));
  if(!['group','supergroup'].includes(chat.type)||!canSend)process.exitCode=1;
}
