import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateDistribution } from '../src/calc.js';
import { formatCalculationReport, notifyCalculationGroup, reportEntities } from '../src/group-report.js';

const detail = (overrides = {}) => {
  const totalKopecks = 540000;
  const morningKopecks = 50000;
  const eveningKopecks = 100000;
  const result = calculateDistribution({
    totalKopecks, morningKopecks, eveningKopecks,
    employees: ['Анна', 'Снежа', ''],
  });
  return {
    businessDate: '2026-10-21', replaced: false,
    createdByName: 'Администратор', totalKopecks, morningKopecks, eveningKopecks, result,
    ...overrides,
  };
};

test('compact report contains only date, gross inputs, fee and payouts', () => {
  const report = formatCalculationReport(detail());
  const normalize = s => s.replace(/\s(?=\d{3},|₽)/gu, ' ');
  assert.equal(normalize(report), [
    '🧾 ЧАЕВЫЕ · 21.10.2026', '',
    'Итого: 5 400,00 ₽', 'Утро: 500,00 ₽', 'День: 0,00 ₽', 'Вечер: 1 000,00 ₽',
    'Комиссия 8%: 432,00 ₽', '', 'Распределение:',
    '• Анна — 2 484,00 ₽', '• Снежа — 2 484,00 ₽',
  ].join('\n'));
  assert.doesNotMatch(report, /Коэффициент|Общая часть|Сохранил|Всего начислено|×0,92/);
});

test('correction is explicitly distinguishable from first save', () => {
  assert.match(formatCalculationReport(detail({replaced:true})), /ИСПРАВЛЕНИЕ/);
  assert.doesNotMatch(formatCalculationReport(detail()), /ИСПРАВЛЕНИЕ/);
});

test('four roles show day and actual stored payout amounts without coefficients', () => {
  const totalKopecks=1000000,morningKopecks=100000,dayKopecks=300000,eveningKopecks=200000;
  const result=calculateDistribution({totalKopecks,morningKopecks,dayKopecks,eveningKopecks,employees:['Александр','Александра','Анна','Снежа']});
  const report=formatCalculationReport(detail({totalKopecks,morningKopecks,dayKopecks,eveningKopecks,result}));
  assert.match(report,/День: 3\s000,00\s₽/u);
  assert.match(report,/Комиссия 8%: 800,00\s₽/u);
  assert.equal(report.split('\n').filter(l=>l.startsWith('• ')).length,4);
  assert.match(report,/Снежа — 996,66\s₽/u);
  assert.doesNotMatch(report,/Коэффициент|Общая часть/);
});

test('unconfigured bot group sends nothing; no Telegram request', async () => {
  let calls = 0;
  const r = await notifyCalculationGroup({ TELEGRAM_BOT_TOKEN: 'secret' }, detail(), async () => { calls++; throw Error('must not call'); });
  assert.deepEqual(r, { status: 'not_configured' });
  assert.equal(calls, 0);
});

test('sent message uses the configured group once', async () => {
  const calls = [];
  const r = await notifyCalculationGroup({ TELEGRAM_BOT_TOKEN:'secret', TIPS_GROUP_CHAT_ID:'-1001234567890' },
    detail(), async (url, options) => {
      calls.push({url,options});
      return { ok:true, json:async()=>({ok:true, result:{message_id:123}}) };
    });
  assert.deepEqual(r, {status:'sent'});
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /sendMessage$/);
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.chat_id, '-1001234567890');
  assert.match(body.text, /Анна/);
});

test('Telegram fails: financial save status can still report failure, without leaking token', async () => {
  for (const fail of [
    async () => {throw new Error('secret');},
    async () => ({ok:false,json:async()=>({ok:false,description:'forbidden'})}),
    async () => ({ok:true,json:async()=>({ok:false,description:'group missing'})}),
  ]) {
    const r = await notifyCalculationGroup({ TELEGRAM_BOT_TOKEN:'secret', TIPS_GROUP_CHAT_ID:'-1001234567890' }, detail(), fail);
    assert.deepEqual(r, { status:'failed' });
    assert.doesNotMatch(JSON.stringify(r), /secret/);
  }
});

test('untrusted non-group chat identifiers are rejected before network request', async () => {
  let calls=0;
  const r = await notifyCalculationGroup({TELEGRAM_BOT_TOKEN:'secret',TIPS_GROUP_CHAT_ID:'12345678'}, detail(),
    async()=>{calls++;});
  assert.equal(r.status, 'failed');
  assert.equal(calls,0);
});

test('gross, commission and distribution heading use correct Telegram UTF-16 bold entities', () => {
  const text=formatCalculationReport(detail());
  const lines=reportEntities(text).map(e=>text.slice(e.offset,e.offset+e.length));
  assert.equal(lines.length,3);
  assert.match(lines[0],/^Итого:/);
  assert.match(lines[1],/^Комиссия 8%:/);
  assert.equal(lines[2],'Распределение:');
  assert.match(text.split('\n').at(-1),/^• Снежа/);
});
