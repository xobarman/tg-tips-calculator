export const EMPLOYEES = ['Александр', 'Александра', 'Анна', 'Арсик', 'Снежа'];
export const FEE_PERCENT = 8;
export const ROLE_LABELS = ['Полная смена 1', 'Полная смена 2', 'Пятидневка', 'Сокращённый график'];
export function splitEvenly(totalKopecks, count) {
  if (!Number.isSafeInteger(totalKopecks) || totalKopecks < 0) throw new Error('invalid amount');
  if (!Number.isInteger(count) || count < 1) throw new Error('invalid count');
  const base = Math.floor(totalKopecks / count);
  let remainder = totalKopecks % count;
  return Array.from({ length: count }, () => base + (remainder-- > 0 ? 1 : 0));
}
export function applyFee(grossKopecks) {
  return Math.round(grossKopecks * (100 - FEE_PERCENT) / 100);
}
export function calculateDistribution({ totalKopecks, morningKopecks, dayKopecks = 0, eveningKopecks, employees }) {
  const amounts = [totalKopecks, morningKopecks, dayKopecks, eveningKopecks];
  if (amounts.some(v => !Number.isSafeInteger(v) || v < 0 || v > 1000000000)) throw new Error('Суммы должны быть целыми копейками и не меньше нуля (до 10 млн ₽).');
  if (morningKopecks + dayKopecks + eveningKopecks > totalKopecks) throw new Error('Утро + день + вечер не могут быть больше итога.');
  if (!Array.isArray(employees) || ![3,4].includes(employees.length)) throw new Error('Нужно передать три или четыре позиции официантов.');
  const slots = [...employees, ...Array(4-employees.length).fill('')];
  const selected = slots.filter(Boolean);
  if (!selected.length) throw new Error('Выбери хотя бы одного официанта.');
  if (selected.some(name => !EMPLOYEES.includes(name))) throw new Error('Неизвестный сотрудник.');
  if (new Set(selected).size !== selected.length) throw new Error('Одного сотрудника нельзя выбрать дважды.');
  const eligible = ids => ids.filter(i => slots[i]);
  const commonGross = totalKopecks - morningKopecks - dayKopecks - eveningKopecks;
  const common = eligible([0,1,2]), morning = eligible([0,1,3]), day = eligible([0,1,2,3]), evening = eligible([0,1]);
  for (const [label, amount, ids] of [['Общие',commonGross,common],['Утро',morningKopecks,morning],['День',dayKopecks,day],['Вечер',eveningKopecks,evening]]) {
    if (amount > 0 && !ids.length) throw new Error(label + ': нет сотрудников, участвующих в распределении этой суммы.');
  }
  const sums = [0,0,0,0];
  const distribute = (amount, ids) => {
    if (!ids.length) return 0;
    const net = applyFee(amount);
    splitEvenly(net,ids.length).forEach((value,i)=>sums[ids[i]] += value);
    return net;
  };
  const commonNet = distribute(commonGross,common);
  // Preserve legacy rounding for morning + evening whenever they share the same recipients.
  const groups = new Map();
  for (const [amount,ids] of [[morningKopecks,morning],[dayKopecks,day],[eveningKopecks,evening]]) {
    const key=ids.join(',');
    const group=groups.get(key)||{amount:0,ids};
    group.amount+=amount; groups.set(key,group);
  }
  let shiftNet=0;
  for (const {amount,ids} of groups.values()) shiftNet+=distribute(amount,ids);
  const payouts=slots.flatMap((employeeName,i)=>employeeName?[{employeeName,position:i+1,amountKopecks:sums[i]}]:[]);
  return {participantCount:selected.length,commonGrossKopecks:commonGross,commonNetKopecks:commonNet,
    shiftGrossKopecks:morningKopecks+dayKopecks+eveningKopecks,shiftNetKopecks:shiftNet,
    distributedKopecks:payouts.reduce((sum,p)=>sum+p.amountKopecks,0),payouts,
    coefficients:{common:common.length,morning:morning.length,day:day.length,evening:evening.length}};
}
