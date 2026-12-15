import test from 'node:test';
import assert from 'node:assert/strict';
import { isBusinessDate } from '../src/business-date.js';
import { auditHistory } from '../src/audit-history.js';

test('business dates must be real Gregorian calendar dates', () => {
  for (const date of ['2026-12-15', '2028-02-29', '2026-04-30']) assert.equal(isBusinessDate(date), true);
  for (const date of ['2026-02-29', '2026-02-30', '2026-04-31', '2026-13-01', '2026-00-01', '2026-12-00', '2026-1-01', null, 20261215]) assert.equal(isBusinessDate(date), false);
});
test('audit history rejects invalid date before any database access', async () => {
  await assert.rejects(auditHistory(new URL('https://test/api/audit-history?from=2026-02-30&to=2026-12-01'), {}), /Некорректная дата/);
});
