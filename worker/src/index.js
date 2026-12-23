import { isBusinessDate } from './business-date.js';
import { personalRoute } from './personal-income.js';
import { EMPLOYEES, FEE_PERCENT, calculateDistribution, dayIntervalFromCumulative } from './calc.js';
import { auditHistory } from './audit-history.js';
import { deliverReport, formatCalculationReport } from './group-report.js';
import { runScheduledReports } from './scheduled-reports.js';
import { canCreateCalculationForDate } from './day-access.js';
import { accrualPeriod, closedPeriodsBefore, FIRST_AUTO_PERIOD_START, periodOutstandingKopecks } from './accruals.js';
import { STAFF_ACCESS_NAMES, listStaffAccess, resolveStaffAccess, saveStaffAccess, validateTelegramId } from './staff-access.js';

const encoder = new TextEncoder();
const BUSINESS_TIME_ZONE = 'Europe/Moscow';

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!origin || allowed.includes(origin)) {
    return {
      'Access-Control-Allow-Origin': origin || '*',
      'Access-Control-Allow-Headers': 'Content-Type, X-Telegram-Init-Data',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Vary': 'Origin',
    };
  }
  return {};
}

function hex(bytes) {
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmac(keyBytes, data) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', key, encoder.encode(data));
}

async function validateTelegramInitData(initData, botToken, maxAgeSeconds = 86400) {
  if (!initData || !botToken) throw new ApiError(403, 'Telegram initData или bot token отсутствует.');
  const params = new URLSearchParams(initData);
  const receivedHash = params.get('hash');
  if (!receivedHash) throw new ApiError(403, 'Telegram hash отсутствует.');
  params.delete('hash');

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');

  const secretKey = await hmac(encoder.encode('WebAppData'), botToken);
  const calculatedHash = hex(await hmac(secretKey, dataCheckString));
  if (!timingSafeEqualHex(calculatedHash, receivedHash.toLowerCase())) throw new ApiError(403, 'Некорректная Telegram подпись.');

  const authDate = Number(params.get('auth_date'));
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || authDate <= 0 || now - authDate > maxAgeSeconds || authDate - now > 60) {
    throw new ApiError(403, 'Telegram-сессия устарела. Переоткрой приложение.');
  }

  let user;
  try { user = JSON.parse(params.get('user') || 'null'); } catch { user = null; }
  if (!user?.id) throw new ApiError(403, 'Telegram пользователь отсутствует.');
  return user;
}

function isOwner(user, env) {
  const ownerId = String(env.OWNER_TELEGRAM_USER_ID || '').trim();
  return Boolean(ownerId) && ownerId === String(user.id);
}

async function ensureAllowedUser(user, env) {
  if (isOwner(user, env)) return;
  const access = await resolveStaffAccess(env, String(user.id));
  if (!access.allowed) throw new ApiError(403, 'У вас пока нет доступа к истории чаевых.');
}

function ensureOwner(user, env) {
  if (!isOwner(user, env)) throw new ApiError(403, 'Это действие доступно только владельцу.');
}

function parseDate(value) {
  if (!isBusinessDate(value)) throw new ApiError(400, 'Некорректная дата.');
  return value;
}

function parseKopecks(value, field, { positive = false } = {}) {
  if (!Number.isInteger(value) || value < 0 || (positive && value === 0)) {
    throw new ApiError(400, `${field}: некорректная сумма.`);
  }
  return value;
}

function businessDateNow() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function monthBounds(dateString) {
  const date = parseDate(dateString);
  const [year, month] = date.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, '0');
  return { from: `${year}-${mm}-01`, to: `${year}-${mm}-${String(lastDay).padStart(2, '0')}` };
}

async function authenticate(request, env, { requireAllowlist = true } = {}) {
  const initData = request.headers.get('X-Telegram-Init-Data') || '';
  const user = await validateTelegramInitData(initData, env.TELEGRAM_BOT_TOKEN);
  if (requireAllowlist) await ensureAllowedUser(user, env);
  return user;
}

async function activeCalculationForDate(env, businessDate) {
  return env.DB.prepare(`SELECT id, business_date, total_kopecks, morning_kopecks, evening_kopecks, day_kopecks,
      participant_count, created_by_telegram_id, created_by_name, created_at, day_submitter_telegram_id
    FROM calculations
    WHERE business_date = ? AND is_active = 1
    LIMIT 1`).bind(businessDate).first();
}

async function replacementAccess(existing, businessDate, user, env) {
  const owner = isOwner(user, env);
  const canCorrect = owner || (await resolveStaffAccess(env, String(user.id))).canCorrect;
  if (!existing) return { owner, canCorrect, daySubmitter: false, canReplace: false };
  const submitterId = String(existing.day_submitter_telegram_id || existing.created_by_telegram_id || '');
  const daySubmitter = submitterId === String(user.id);
  const sameBusinessDay = businessDate === businessDateNow();
  return {
    owner,
    canCorrect,
    daySubmitter,
    canReplace: canCorrect || (daySubmitter && sameBusinessDay),
  };
}

async function dayStatus(url, env, user) {
  const businessDate = parseDate(url.searchParams.get('date'));
  const existing = await activeCalculationForDate(env, businessDate);
  const today = businessDateNow();
  const access = await replacementAccess(existing, businessDate, user, env);
  const positions = existing ? ((await env.DB.prepare(`SELECT employee_name, position FROM payouts WHERE calculation_id = ? ORDER BY position`).bind(existing.id).all()).results || []) : [];
  return {
    businessDate,
    currentBusinessDate: today,
    hasCalculation: Boolean(existing),
    canSave: canCreateCalculationForDate(Boolean(existing), businessDate, today, access.owner),
    canReplace: access.canReplace,
    isOwner: access.owner,
    canCorrect: access.canCorrect,
    isAdmin: access.canCorrect && !access.owner,
    isDaySubmitter: access.daySubmitter,
    calculation: existing ? {
      id: existing.id,
      totalKopecks: Number(existing.total_kopecks),
      morningKopecks: Number(existing.morning_kopecks),
      dayKopecks: Number(existing.day_kopecks || 0),
      eveningKopecks: Number(existing.evening_kopecks),
      participantCount: Number(existing.participant_count),
      employees: [1, 2, 3, 4].map(position => positions.find(row => Number(row.position) === position)?.employee_name || ''),
      createdByName: existing.created_by_name || '',
      createdAt: existing.created_at,
    } : null,
  };
}

async function saveCalculation(request, env, user) {
  const body = await request.json();
  const businessDate = parseDate(body.businessDate);
  const today = businessDateNow();

  const totalKopecks = parseKopecks(body.totalKopecks, 'Итог');
  const morningKopecks = parseKopecks(body.morningKopecks, 'Утро');
  const eveningKopecks = parseKopecks(body.eveningKopecks, 'Вечер');
  const dayCumulativeKopecks = parseKopecks(body.dayKopecks ?? 0, 'День');
  if (dayCumulativeKopecks > 0 && body.dayInputMode !== 'cumulative-v1')
    throw new ApiError(400, 'Обновите мини-приложение: дневной итог теперь накопительный.');
  let dayKopecks;
  try { dayKopecks = dayIntervalFromCumulative(morningKopecks, dayCumulativeKopecks); }
  catch (error) { throw new ApiError(400, error.message); }
  const employees = Array.isArray(body.employees) ? body.employees.map(v => String(v || '')) : [];
  const replace = body.replace === true;
  const existing = await activeCalculationForDate(env, businessDate);

  if (!existing && !canCreateCalculationForDate(false, businessDate, today, isOwner(user, env))) {
    if (businessDate > today) throw new ApiError(400, 'Нельзя сохранить расчёт за будущую дату.');
    throw new ApiError(403, 'Заполнять пропущенные прошлые дни может только владелец.');
  }
  if (existing && !replace) {
    throw new ApiError(409, 'Расчёт за этот день уже сохранён. Используй исправление, если у тебя есть право на него.');
  }
  if (!existing && replace) {
    throw new ApiError(409, 'Сохранённого расчёта за этот день уже нет. Обнови приложение.');
  }

  if (existing && replace) {
    const access = await replacementAccess(existing, businessDate, user, env);
    if (!access.canReplace) {
      if (businessDate !== today) {
        throw new ApiError(403, 'После 00:00 исправлять прошлые дни может только владелец или назначенный администратор.');
      }
      throw new ApiError(403, 'До 00:00 исправить расчёт может автор смены, владелец или назначенный администратор.');
    }
  }

  const result = calculateDistribution({ totalKopecks, morningKopecks, dayKopecks, eveningKopecks, employees });
  const id = crypto.randomUUID();
  const displayName = [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username || String(user.id);
  const daySubmitterId = existing
    ? String(existing.day_submitter_telegram_id || existing.created_by_telegram_id || user.id)
    : String(user.id);

  const statements = [];
  if (existing) {
    statements.push(env.DB.prepare(`UPDATE calculations
      SET is_active = 0, replaced_at = CURRENT_TIMESTAMP, replaced_by_telegram_id = ?
      WHERE id = ? AND is_active = 1`).bind(String(user.id), existing.id));
  }

  statements.push(env.DB.prepare(`INSERT INTO calculations
    (id, business_date, total_kopecks, morning_kopecks, evening_kopecks, day_kopecks, fee_percent, participant_count,
     created_by_telegram_id, created_by_name, is_active, day_submitter_telegram_id, rounding_version, day_input_version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 2, 1)`)
    .bind(id, businessDate, totalKopecks, morningKopecks, eveningKopecks, dayKopecks, FEE_PERCENT, result.participantCount,
      String(user.id), displayName, daySubmitterId));

  statements.push(...result.payouts.map(p => env.DB.prepare(`INSERT INTO payouts
    (calculation_id, employee_name, position, amount_kopecks) VALUES (?, ?, ?, ?)`)
    .bind(id, p.employeeName, p.position, p.amountKopecks)));

  try {
    await env.DB.batch(statements);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/UNIQUE|idx_calculations_one_active_day/i.test(message)) {
      throw new ApiError(409, 'Расчёт за этот день уже успел изменить другой сотрудник. Обнови приложение.');
    }
    throw error;
  }

  let groupNotification = {status:'failed'};
  try { groupNotification = await deliverReport(env, 'shift-'+id, () => formatCalculationReport({
    businessDate,
    replaced: Boolean(existing),
    createdByName: displayName,
    totalKopecks,
    morningKopecks,
    dayKopecks,
    eveningKopecks,
    result,
  })); } catch { /* D1 save already committed */ }
  return { id, businessDate, replaced: Boolean(existing), ...result, groupNotification };
}

async function history(url, env) {
  const from = parseDate(url.searchParams.get('from'));
  const to = parseDate(url.searchParams.get('to'));
  const employee = url.searchParams.get('employee') || '';
  if (employee && !EMPLOYEES.includes(employee)) throw new ApiError(400, 'Неизвестный сотрудник.');

  const sql = `SELECT c.id, c.business_date, c.total_kopecks, c.morning_kopecks, c.evening_kopecks, c.day_kopecks,
      c.participant_count, c.created_at, c.created_by_name,
      p.employee_name, p.position, p.amount_kopecks
    FROM calculations c JOIN payouts p ON p.calculation_id = c.id
    WHERE c.is_active = 1 AND c.business_date BETWEEN ? AND ? ${employee ? 'AND p.employee_name = ?' : ''}
    ORDER BY c.business_date DESC, c.created_at DESC, p.position ASC`;
  const stmt = env.DB.prepare(sql).bind(...(employee ? [from, to, employee] : [from, to]));
  const rows = (await stmt.all()).results || [];

  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.id)) map.set(row.id, {
      id: row.id,
      businessDate: row.business_date,
      totalKopecks: row.total_kopecks,
      morningKopecks: row.morning_kopecks,
      dayKopecks: row.day_kopecks || 0,
      eveningKopecks: row.evening_kopecks,
      participantCount: row.participant_count,
      createdAt: row.created_at,
      createdByName: row.created_by_name,
      payouts: [],
    });
    map.get(row.id).payouts.push({ employeeName: row.employee_name, position: row.position, amountKopecks: row.amount_kopecks });
  }
  return [...map.values()];
}

async function summary(url, env) {
  const from = parseDate(url.searchParams.get('from'));
  const to = parseDate(url.searchParams.get('to'));
  const rows = (await env.DB.prepare(`WITH ledger AS (
      SELECT p.employee_name AS employee_name, p.amount_kopecks AS distributed_kopecks, 0 AS paid_kopecks, 1 AS entries
      FROM payouts p JOIN calculations c ON c.id = p.calculation_id
      WHERE c.is_active = 1 AND c.business_date BETWEEN ? AND ?
      UNION ALL
      SELECT employee_name, 0 AS distributed_kopecks, amount_kopecks AS paid_kopecks, 0 AS entries
      FROM payments
      WHERE business_date BETWEEN ? AND ?
    )
    SELECT employee_name,
           SUM(distributed_kopecks) AS distributed_kopecks,
           SUM(paid_kopecks) AS paid_kopecks,
           SUM(entries) AS entries
    FROM ledger
    GROUP BY employee_name
    ORDER BY employee_name`).bind(from, to, from, to).all()).results || [];

  const openBalances = new Map((await periodBalance(url, env)).items.map(item => [item.employeeName, item.dueKopecks]));
  return rows.map(r => {
    const distributedKopecks = Number(r.distributed_kopecks || 0);
    const paidKopecks = Number(r.paid_kopecks || 0);
    const dueKopecks = openBalances.get(r.employee_name) || 0;
    return {
      employeeName: r.employee_name,
      distributedKopecks,
      paidKopecks,
      dueKopecks,
      totalKopecks: dueKopecks,
      entries: Number(r.entries || 0),
    };
  });
}


/**
 * Independent half-months: closed periods have no outstanding balance.
 * paidKopecks reports transaction dates in the selected interval.
 */
export async function periodBalance(url, env, asOf = businessDateNow()) {
  const from = parseDate(url.searchParams.get('from'));
  const to = parseDate(url.searchParams.get('to'));
  if (from > to) throw new ApiError(400, 'Начальная дата не может быть позже конечной.');
  const current = accrualPeriod(asOf);
  const selectedFrom = from > current.from ? from : current.from;
  const selectedTo = to < asOf ? to : asOf;
  const overlaps = selectedFrom <= selectedTo;
  // Only the open half-month can carry debt. Historical paid amounts are
  // still shown by their transaction dates; old periods cannot consume new tips.
  const rows = (await env.DB.prepare(`WITH ledger AS (
    SELECT p.employee_name, c.business_date, p.amount_kopecks AS earned, 0 AS paid
    FROM payouts p JOIN calculations c ON c.id = p.calculation_id
    WHERE c.is_active = 1 AND c.business_date BETWEEN ? AND ?
    UNION ALL
    SELECT employee_name, business_date, 0 AS earned, amount_kopecks AS paid
    FROM payments WHERE business_date <= ?
  )
  SELECT employee_name,
    COALESCE(SUM(CASE WHEN business_date >= ? AND business_date < ? THEN earned ELSE 0 END), 0) AS earned_before,
    COALESCE(SUM(CASE WHEN business_date BETWEEN ? AND ? THEN earned ELSE 0 END), 0) AS earned_period,
    COALESCE(SUM(CASE WHEN business_date >= ? THEN paid ELSE 0 END), 0) AS paid_open,
    COALESCE(SUM(CASE WHEN business_date BETWEEN ? AND ? THEN paid ELSE 0 END), 0) AS paid_period
  FROM ledger GROUP BY employee_name`)
    .bind(current.from, asOf, asOf, current.from, selectedFrom, selectedFrom, selectedTo, current.from, from, selectedTo).all()).results || [];
  const byName = new Map(rows.map(row => [row.employee_name, {
    employeeName: row.employee_name,
    paidKopecks: Number(row.paid_period || 0),
    dueKopecks: overlaps ? periodOutstandingKopecks(Number(row.earned_before || 0),
      Number(row.earned_period || 0), Number(row.paid_open || 0)) : 0,
  }]));
  return { from, to, asOf, openPeriod: current,
    items: EMPLOYEES.map(employeeName => byName.get(employeeName) ||
      { employeeName, paidKopecks: 0, dueKopecks: 0 }) };
}

async function employeeOutstanding(env, employeeName) {
  const today = businessDateNow();
  const period = accrualPeriod(today);
  const url = new URL('https://internal/api/period-balance?from=' + period.from + '&to=' + today);
  return (await periodBalance(url, env, today)).items.find(row => row.employeeName === employeeName)?.dueKopecks || 0;
}

const AUTO_SETTLEMENT_ACTOR = 'AUTO_BANK_SCHEDULE';
const AUTO_SETTLEMENT_LABEL = 'Автоматически · график банка (без подтверждения операции)';

// A single D1 transaction handles one closed period. Unique deterministic payment IDs
// and the closure marker make concurrent cron/read retries idempotent.
export async function settleClosedPeriods(env, today = businessDateNow()) {
  for (const closeDate of closedPeriodsBefore(today)) {
    const alreadyClosed = await env.DB.prepare(
      'SELECT close_date FROM automatic_period_closures WHERE close_date = ? LIMIT 1'
    ).bind(closeDate).first();
    if (alreadyClosed) continue;

    const periodStart = closeDate === '2026-10-31' ? FIRST_AUTO_PERIOD_START : accrualPeriod(closeDate).from;
    const statements = EMPLOYEES.map((employeeName, index) => env.DB.prepare(`
      INSERT OR IGNORE INTO payments
        (id, business_date, employee_name, amount_kopecks, created_by_telegram_id, created_by_name)
      SELECT ?, ?, ?, unpaid, ?, ?
      FROM (
        SELECT
          COALESCE((SELECT SUM(p.amount_kopecks)
            FROM payouts p JOIN calculations c ON c.id = p.calculation_id
            WHERE c.is_active = 1 AND c.business_date BETWEEN ? AND ?
              AND p.employee_name = ?), 0)
          -
          COALESCE((SELECT SUM(amount_kopecks) FROM payments
            WHERE business_date BETWEEN ? AND ? AND employee_name = ?), 0) AS unpaid
      )
      WHERE unpaid > 0
    `).bind(
      `auto-${closeDate}-${index + 1}`, closeDate, employeeName,
      AUTO_SETTLEMENT_ACTOR, AUTO_SETTLEMENT_LABEL,
      periodStart, closeDate, employeeName,
      periodStart, closeDate, employeeName
    ));

    statements.push(env.DB.prepare(
      'INSERT OR IGNORE INTO automatic_period_closures (close_date) VALUES (?)'
    ).bind(closeDate));
    await env.DB.batch(statements);
  }
}

async function savePayment(request, env, user) {
  ensureOwner(user, env);
  const body = await request.json();
  const businessDate = parseDate(body.businessDate);
  if (businessDate > businessDateNow()) throw new ApiError(400, 'Нельзя записать выплату будущей датой.');
  if (businessDate < accrualPeriod(businessDateNow()).from) throw new ApiError(400, 'Расчётный период уже закрыт. Исторические выплаты не изменяются.');
  const employeeName = String(body.employeeName || '');
  if (!EMPLOYEES.includes(employeeName)) throw new ApiError(400, 'Неизвестный сотрудник.');
  const amountKopecks = parseKopecks(body.amountKopecks, 'Выплата', { positive: true });
  const dueKopecks = await employeeOutstanding(env, employeeName);
  if (amountKopecks > dueKopecks) {
    throw new ApiError(400, `Сумма выплаты больше невыплаченного остатка сотрудника (${dueKopecks} коп.).`);
  }

  const id = crypto.randomUUID();
  const displayName = [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username || String(user.id);
  await env.DB.prepare(`INSERT INTO payments
    (id, business_date, employee_name, amount_kopecks, created_by_telegram_id, created_by_name)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(id, businessDate, employeeName, amountKopecks, String(user.id), displayName).run();
  return { id, businessDate, employeeName, amountKopecks };
}

async function payments(url, env) {
  const from = parseDate(url.searchParams.get('from'));
  const to = parseDate(url.searchParams.get('to'));
  const rows = (await env.DB.prepare(`SELECT id, business_date, employee_name, amount_kopecks, created_by_name, created_at
    FROM payments
    WHERE business_date BETWEEN ? AND ?
    ORDER BY business_date DESC, created_at DESC`).bind(from, to).all()).results || [];
  return rows.map(row => ({
    id: row.id,
    businessDate: row.business_date,
    employeeName: row.employee_name,
    amountKopecks: Number(row.amount_kopecks),
    createdByName: row.created_by_name || '',
    createdAt: row.created_at,
  }));
}

async function staffAccessList(env, user) {
  ensureOwner(user, env);
  return listStaffAccess(env);
}

async function updateStaffAccess(request, env, user) {
  ensureOwner(user, env);
  const body = await request.json();
  let telegramId;
  try {
    telegramId = validateTelegramId(body.telegramId);
  } catch (error) {
    throw new ApiError(400, error.message);
  }

  if (telegramId === String(user.id)) {
    throw new ApiError(400, 'Доступ владельца управляется отдельно и всегда остаётся включённым.');
  }

  const employeeName = String(body.employeeName || '').trim();
  const active = body.active !== false;
  if (employeeName && !STAFF_ACCESS_NAMES.includes(employeeName)) throw new ApiError(400, 'Неизвестный сотрудник.');
  if (active && !employeeName) throw new ApiError(400, 'Выбери сотрудника для выдачи доступа.');

  const canCorrect = body.canCorrect === undefined ? undefined : body.canCorrect === true;
  return saveStaffAccess(env, { telegramId, employeeName, active, canCorrect }, String(user.id));
}

export default {
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil((async () => {
      const today=businessDateNow();
      await settleClosedPeriods(env,today);
      await runScheduledReports(env,today);
    })());
  },
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);

    try {
      if (url.pathname === '/api/health' && request.method === 'GET') return json({ ok: true }, 200, cors);
      if (url.pathname === '/api/whoami' && request.method === 'GET') {
        const user = await authenticate(request, env, { requireAllowlist: false });
        const owner = isOwner(user, env);
        const correctionAccess = owner ? null : await resolveStaffAccess(env, String(user.id));
        return json({
          id: String(user.id),
          firstName: user.first_name || '',
          lastName: user.last_name || '',
          username: user.username || '',
          isOwner: owner,
          canCorrect: owner || Boolean(correctionAccess?.canCorrect),
          isAdmin: Boolean(!owner && correctionAccess?.canCorrect),
          currentBusinessDate: businessDateNow(),
        }, 200, cors);
      }

      const user = await authenticate(request, env);
      if (url.pathname === '/api/personal' || url.pathname.startsWith('/api/personal/')) return json(await personalRoute(request,env,user,isOwner(user,env),businessDateNow()),200,{...cors,'Cache-Control':'no-store'});
      // Lazy reconciliation also closes periods if a scheduled trigger was delayed.
      if (['/api/summary', '/api/period-balance', '/api/payments', '/api/calculations'].includes(url.pathname)) {
        await settleClosedPeriods(env);
      }
      if (url.pathname === '/api/day-status' && request.method === 'GET') return json(await dayStatus(url, env, user), 200, cors);
      if (url.pathname === '/api/calculations' && request.method === 'POST') return json(await saveCalculation(request, env, user), 201, cors);
      if (url.pathname === '/api/history' && request.method === 'GET') return json({ items: await history(url, env) }, 200, cors);
      if (url.pathname === '/api/audit-history' && request.method === 'GET') return json({ items: await auditHistory(url, env) }, 200, cors);
      if (url.pathname === '/api/summary' && request.method === 'GET') return json({ items: await summary(url, env) }, 200, cors);
      if (url.pathname === '/api/period-balance' && request.method === 'GET') return json(await periodBalance(url, env), 200, cors);
      if (url.pathname === '/api/payments' && request.method === 'GET') return json({ items: await payments(url, env) }, 200, cors);
      if (url.pathname === '/api/payments' && request.method === 'POST') return json(await savePayment(request, env, user), 201, cors);
      if (url.pathname === '/api/staff-access' && request.method === 'GET') return json({ items: await staffAccessList(env, user) }, 200, cors);
      if (url.pathname === '/api/staff-access' && request.method === 'POST') return json(await updateStaffAccess(request, env, user), 200, cors);
      return json({ error: 'not_found' }, 404, cors);
    } catch (error) {
      const status = error instanceof ApiError ? error.status : (error?.status===403||error?.status===404?error.status:400);
      const message = error instanceof Error ? error.message : 'Ошибка сервера';
      return json({ error: message }, status, cors);
    }
  },
};