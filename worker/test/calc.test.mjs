import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateDistribution } from '../src/calc.js';

test('three waiters: first two receive shift share, third only common share', () => {
  const result = calculateDistribution({
    totalKopecks: 1590600,
    morningKopecks: 200000,
    eveningKopecks: 300000,
    employees: ['Александр', 'Анна', 'Снежа'],
  });
  assert.equal(result.participantCount, 3);
  assert.equal(result.distributedKopecks, result.commonNetKopecks + result.shiftNetKopecks);
  assert.equal(result.payouts.length, 3);
  assert.ok(result.payouts[0].amountKopecks > result.payouts[2].amountKopecks);
  assert.ok(result.payouts[1].amountKopecks > result.payouts[2].amountKopecks);
});

test('two waiters: common part and shift part are both split between two', () => {
  const result = calculateDistribution({
    totalKopecks: 1000000,
    morningKopecks: 100000,
    eveningKopecks: 100000,
    employees: ['Александр', 'Анна', ''],
  });
  assert.equal(result.participantCount, 2);
  assert.equal(result.payouts.length, 2);
  assert.equal(result.payouts[0].amountKopecks + result.payouts[1].amountKopecks, result.distributedKopecks);
  assert.equal(result.distributedKopecks, result.commonNetKopecks + result.shiftNetKopecks);
});

test('duplicate employees are rejected', () => {
  assert.throws(() => calculateDistribution({
    totalKopecks: 100000,
    morningKopecks: 0,
    eveningKopecks: 0,
    employees: ['Анна', 'Анна', ''],
  }), /нельзя выбрать дважды/);
});

test('one waiter gets the entire net amount after 8% commission', () => {
  const result = calculateDistribution({
    totalKopecks: 540000,
    morningKopecks: 150000,
    eveningKopecks: 50000,
    employees: ['Анна', '', ''],
  });
  assert.equal(result.participantCount, 1);
  assert.equal(result.payouts.length, 1);
  assert.equal(result.payouts[0].employeeName, 'Анна');
  assert.equal(result.payouts[0].position, 1);
  assert.equal(result.payouts[0].amountKopecks, 496800);
  assert.equal(result.distributedKopecks, result.commonNetKopecks + result.shiftNetKopecks);
});

test('one waiter without morning or evening still receives the whole net', () => {
  const result = calculateDistribution({
    totalKopecks: 540000,
    morningKopecks: 0,
    eveningKopecks: 0,
    employees: ['Александр', '', ''],
  });
  assert.deepEqual(result.payouts, [
    { employeeName: 'Александр', position: 1, amountKopecks: 496800 },
  ]);
});

test('any slot may be selected independently; empty shift is rejected', () => {
  const base = { totalKopecks: 100000, morningKopecks: 0, eveningKopecks: 0 };
  assert.throws(() => calculateDistribution({ ...base, employees: ['', '', ''] }), /хотя бы одного/);
  assert.deepEqual(calculateDistribution({ ...base, employees: ['', 'Анна', ''] }).payouts,[{employeeName:'Анна',position:2,amountKopecks:92000}]);
  assert.deepEqual(calculateDistribution({ ...base, employees: ['', '', 'Снежа'] }).payouts,[{employeeName:'Снежа',position:3,amountKopecks:92000}]);
  assert.deepEqual(calculateDistribution({ ...base, employees: ['Анна', '', 'Снежа'] }).payouts.map(p=>[p.position,p.amountKopecks]),[[1,46000],[3,46000]]);
});
test('all 15 nonempty role combinations allocate eligible pools and reject unallocated gross', () => {
  const names=['Александр','Александра','Анна','Снежа'];
  const eligibility=[7,11,15,3];
  for(let mask=1;mask<16;mask++){
    const employees=names.map((name,i)=>mask&(1<<i)?name:'');
    for(let pool=0;pool<4;pool++){
      const input={totalKopecks:100000,morningKopecks:pool===1?100000:0,dayKopecks:pool===2?100000:0,eveningKopecks:pool===3?100000:0,employees};
      if(!(mask&eligibility[pool])){assert.throws(()=>calculateDistribution(input),/нет сотрудников/);continue;}
      const r=calculateDistribution(input);
      assert.equal(r.distributedKopecks,92000);
      for(const p of r.payouts)assert.equal(p.amountKopecks>0,Boolean(eligibility[pool]&(1<<(p.position-1))));
    }
  }
});
test('four roles: agreed sample, correct cents and category coefficients', () => {
  const result = calculateDistribution({totalKopecks:1000000,morningKopecks:100000,dayKopecks:300000,eveningKopecks:200000,employees:['Александр','Александра','Анна','Снежа']});
  assert.deepEqual(result.payouts.map(p=>p.amountKopecks),[314334,314334,191666,99666]);
  assert.deepEqual(result.coefficients,{common:3,morning:3,day:4,evening:2});
  assert.equal(result.distributedKopecks,920000);
});
test('fourth role keeps slot 4 without second and third; daily splits adapt', () => {
  const result=calculateDistribution({totalKopecks:100000,morningKopecks:20000,dayKopecks:30000,eveningKopecks:10000,employees:['Анна','','','Снежа']});
  assert.deepEqual(result.payouts.map(p=>[p.position,p.amountKopecks]),[[1,69000],[4,23000]]);
});
test('all supported role combinations preserve payouts and old rounding', () => {
  const slots=['Александр','Александра','Анна','Снежа'];
  for(const mask of [1,3,7,9,11,15]){
    const employees=slots.map((name,i)=>mask&(1<<i)?name:'');
    for(let i=0;i<100;i++){
      const input={totalKopecks:100+i,morningKopecks:i,dayKopecks:0,eveningKopecks:3,employees};
      const r=calculateDistribution(input);
      assert.equal(r.distributedKopecks,r.payouts.reduce((sum,p)=>sum+p.amountKopecks,0));
      if(!employees[3])assert.deepEqual(r.payouts,calculateDistribution({...input,employees:employees.slice(0,3)}).payouts);
    }
  }
});
test('day amount participates in validation',()=> {
  assert.throws(()=>calculateDistribution({totalKopecks:100,morningKopecks:50,dayKopecks:51,eveningKopecks:0,employees:['Анна','','','']}),/больше итога/);
});
test('version 2 exact total commission, all cent residues and every role combination',()=>{
  const names=['Александр','Александра','Анна','Снежа'], masks=[7,11,15,3];
  for(let mask=1;mask<16;mask++){
    const employees=names.map((n,i)=>mask&(1<<i)?n:'');
    for(let a=0;a<25;a++)for(let b=0;b<25;b++)for(let c=0;c<25;c++){
      const pools=[a,b,c,(a+b+c)%25].map((v,i)=>mask&masks[i]?v:0);
      const totalKopecks=pools.reduce((x,y)=>x+y,0);
      const input={totalKopecks,morningKopecks:pools[1],dayKopecks:pools[2],eveningKopecks:pools[3],employees};
      const r=calculateDistribution(input);
      assert.equal(r.distributedKopecks,Number((92n*BigInt(totalKopecks)+50n)/100n));
      assert.equal(r.payouts.reduce((x,p)=>x+p.amountKopecks,0),r.distributedKopecks);
      assert.equal(r.commonNetKopecks+r.shiftNetKopecks,r.distributedKopecks);
      assert(r.payouts.every(p=>p.amountKopecks>=0));
    }
  }
});
test('version 1 historical cent rounding remains reproducible',()=>{
  const input={totalKopecks:1000001,morningKopecks:25506,dayKopecks:366606,eveningKopecks:1106,employees:['Александр','Александра','Анна','Снежа']};
  const old=calculateDistribution({...input,roundingVersion:1});
  assert.deepEqual(old.payouts.map(p=>p.amountKopecks),[278731,278731,270399,92141]);
  assert.equal(old.distributedKopecks,920002);
  const current=calculateDistribution(input);
  assert.equal(current.distributedKopecks,920001);
  assert.equal(input.totalKopecks-current.distributedKopecks,80000);
});
