import test from 'node:test';
import assert from 'node:assert/strict';
import * as calc from '../../calc.mjs';

test('cumulative day checkpoint excludes morning from the daytime pool', ()=>{
  const employees=['\u0410\u043d\u043d\u0430','','\u0421\u043d\u0435\u0436\u0430','\u0410\u0440\u0441\u0438\u043a'];
  const dayKopecks=calc.dayIntervalFromCumulative(200000,900000);
  assert.equal(dayKopecks,700000);
  const r=calc.calculateDistribution({totalKopecks:1200000,morningKopecks:200000,dayKopecks,eveningKopecks:0,employees});
  assert.deepEqual(r.payouts.map(p=>p.amountKopecks),[444667,352667,306666]);
  assert.equal(r.distributedKopecks,1104000);
  assert.equal(calc.dayIntervalFromCumulative(200000,0),0);
  assert.equal(calc.dayIntervalFromCumulative(200000,200000),0);
  assert.throws(()=>calc.dayIntervalFromCumulative(200000,199999));
  assert.throws(()=>calc.dayIntervalFromCumulative(100,-1));
  assert.equal(calc.dayCumulativeFromInterval(200000,700000),900000);
  assert.equal(calc.dayCumulativeFromInterval(200000,0),0);
});
