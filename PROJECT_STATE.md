# PROJECT_STATE.md

## Current production
- Repository: `xobarman/tg-tips-calculator`.
- Live Telegram Mini App uses Cloudflare Worker production: `https://tg-tips-calculator.xobarman.workers.dev`.
- Telegram Menu Button and Main App point to the Cloudflare production URL.
- Production D1 is separate from DEV and must remain isolated from DEV/test data.
- Production deployed and passed CI/health on 2026-10-19 (`2ed4511`). Owner reports the production calculator has operated successfully for about 1.5 months (2026-10-19).

## Production functionality
- Branding: `Encore Café City · Чаевые`, developer mark `by Novikov Development`.
- Employee selection: Александр, Александра, Анна, Арсик, Снежа; waiter 3 may be empty for a 2-person shift.
- Money is stored and calculated as integer kopecks; server-side code recalculates distributions.
- Commission is 8%.
- Telegram `initData` is validated server-side.
- Month balance is `distributed - paid`; new calendar months start at zero while old history remains stored.
- Daily lock, correction, audit history, and owner-only payouts are live in production.

## Daily lock / correction / payout rules
- There is at most one active saved calculation per Moscow business date.
- The first allowed employee who saves locks that day for other employees.
- The original submitter may replace the current-day calculation until 00:00 `Europe/Moscow`.
- The configured owner may replace an existing current or historical calculation at any time.
- Replaced rows remain as an audit trail but do not affect active history, counters, or balances.
- Actual employee payouts are stored separately from calculations.
- Only the configured owner may record payouts.
- Payment history stores who recorded each payout.

## Staff access release candidate
- `dev` deploys to `https://tg-tips-calculator-dev.xobarman.workers.dev` and uses isolated `tg-tips-calculator-dev` D1.
- Staff access is now managed through D1 table `staff_access` instead of relying on a single mutable GitHub Secret as the primary source of truth.
- `OWNER_TELEGRAM_USER_ID` remains a separate secret and owner access remains fail-closed.
- Owner-only UI `Доступ сотрудников` supports Telegram ID + employee name, add/update, and deactivate without deleting history.
- Telegram ID is the access key; username/display name are not used for authorization.
- Existing legacy allowlist remains as a temporary fallback for IDs that do not yet have a D1 row, allowing a safe staged migration.
- Once an ID has a D1 row, that row takes precedence and its active/inactive state controls access.
- Staff-access Beta was manually verified in Telegram by the owner on 2026-09-17: the owner card rendered correctly and adding/updating an employee through D1 worked.
- DEV deployment packaging was fixed to include `staff-access-ui.js`.
- Production deployment packaging was also fixed to include `staff-access-ui.js` before promotion.
- Production must reuse existing D1 `tg-tips-calculator-prod-20260916`; DEV data must never be imported.

## Feature development 2026-10-19 (NOT production)
- Branch: `feature/admin-accrual-periods-20261019`, based on `dev`.
- Owner-managed admin permission: `staff_access.can_correct` (migration `0005_staff_can_correct.sql`). Admins may correct existing calculations for any date but cannot record payments or manage staff.
- Derived tip balances: current Moscow half-month (1–15 or 16–last) and separately previously accrued unpaid money. Amounts switch at 00:00 on 16th and 1st; no cron, history deletion, or destructive zeroing.
- Actual payments settle older accrued balances first. Changes to old calculations automatically reflow into the accrued amount; negative due after retroactive corrections stays visible.
- CAUTION: The current historical data may contain payments actually made outside the app and not entered in the payment ledger. The initial accrued amount must be reconciled before production release.
- Feature-branch tests pass; no feature deployment to production has been performed.

## October 19 correction / current work
- Owner rejected the second "Начислено" card. Restore exactly one original monthly outstanding card with employee names, distributed amounts and paid amounts.
- October 2026 currently remains open throughout Oct 31, including its pre-existing balance. The first automatic bank-scheduled ledger payout is recorded only after Moscow midnight on Nov 1, with `business_date = 2026-10-31`.
- Future closes: Nov 15 -> Nov 16, Nov 30 -> Dec 1, and continuing on every 15th / month end.
- New no-data-loss `0006_auto_period_closures.sql`; existing production D1 is never replaced. Payments are inserted only for still-unpaid amounts and uniquely keyed per employee and close date.
- Daily Worker scheduled trigger (21:05 UTC -> 00:05 MSK), plus idempotent reconciliation on authenticated financial API reads.
- Automatic payment rows indicate bank-payment schedule only. No bank transaction verification is connected.
- Do not release to production before DEV tests and explicit user approval.

## Fix 2026-10-19: owner missed-day backfill and summary overflow
- Owner screenshot showed an unsaved calculation for historical date 2026-10-18. Existing API prevented *creating* historical entries even for owner. Allow owner-only creation of missing past days, while preserving one active saved entry per date, audit, Telegram identity and current-day staff restrictions.
- The payment ledger editing UI is a separate feature and remains unchanged; no payment amounts have been modified.
- Mobile summary negative balances now keep amount and RUB unit on a single line using a two-column minmax/max-content grid.
- Work on feature branch; verify DEV before production promotion.

## Current blocker
Validate the corrected one-card display and automatic payout closing logic in DEV; do not modify or delete any historical production ledger rows.

## NEXT_ACTION
Test idempotent auto-payment settlement in DEV and verify original monthly UI; then request production approval.

## One-waiter calculation (2026-10-19)
- New owner request: a shift may have only waiter 1 selected, with waiter 2 and 3 empty.
- All net common and net `morning + evening` tips go to that one waiter; 8% fee, historical 2/3 person rules, integer kopeck rounding and server-side recalculation are unchanged.
- UI allows `Нет второго` and disables the third selector until waiter 2 is selected.
- Validate unit tests and DEV live page before production release; no schema changes, no modifications to existing financial data.

## 2026-10-21: Инга — доступ без участия в распределении чаевых
- В `Доступ сотрудников` можно выбрать имя `Инга` и выдать Telegram-доступ через существующую форму владельца.
- Имя `Инга` отсутствует в `EMPLOYEES` калькулятора, выборе официантов, выплатах и распределении сумм.
- Отдельные списки: `STAFF_ACCESS_NAMES` разрешает Ингу для авторизации, `EMPLOYEES` остаётся неизменным для начислений.
- Назначение существующих административных прав остаётся отдельным явным флажком (по умолчанию выключен).
- Для реальной выдачи доступа требуется Telegram ID Инги. Поскольку ID не предоставлен, никакой доступ в production не создавался.
- Изменения проверяются в DEV до отдельного разрешения на production.

## 2026-10-21: История / Период — выплаты и долг, без «Распределено»
- Скриншот: период 16–31.10 показывал отрицательные долги из-за вычитания выплат за более ранние начисления (дата перевода ≠ период заработка).
- Новый отдельный read-only `GET /api/period-balance?from=&to=` возвращает по пяти официантам `paidKopecks` (выплаты, датированные выбранным периодом) и `dueKopecks` (непогашенная часть чаевых, заработанных в выбранном периоде, на текущую московскую дату).
- Погашение долгов распределяется FIFO: сначала по более ранним заработанным чаевым, затем по выбранному периоду. Выплаты, сделанные в периоде за более ранние начисления, не превращают долг текущего периода в отрицательный.
- Верхняя граница расчёта автоматически ограничивается текущим московским днём, даже если выбран конец будущего периода. Долг не может быть отрицательным; избыточные выплаты не представляются как долг сотрудника.
- В карточке «Итог периода» только «Выплачено» и «Должны». Существующий фильтр сотрудника действует и для карточки/истории выплат.
- Главная карточка «Остаток месяца» использует старый `GET /api/summary` без изменений. Финансовые записи не меняются. Никаких миграций.
- Только DEV до отдельного явного разрешения на релиз.

## 2026-10-21: Критичный баг D1 — сохранение одиночной смены
- Screenshot: calculation for Анна, 1 waiter, gross 2933 ₽, net 2698.36 ₽; save fails with `CHECK constraint failed: participant_count IN (2, 3)`.
- Code supports 1 waiter, but original D1 table restriction still only allowed 2 or 3. Not a Telegram permission error and not a calculation error.
- Additive forward migration 0007 recreates `calculations` with participant_count IN (1,2,3), and recreates `payouts` as new child to avoid SQLite/D1 ON DELETE CASCADE wiping financial rows.
- Existing calculation history (including replaced audit rows), all payouts, payments, staff access and close markers must remain byte-equivalent. Indexes and foreign-key cascade recreated. No UI/business rule changes.
- Add populated-SQLite integrity regression test to CI. Verify D1 dev migration runs successfully before production release.

## 2026-10-21: Telegram group report after calculation save (DEV)
- User requested an automatic SINGLE message to the existing Telegram group whenever a shift calculation is saved, including each correction.
- Backend sends to Bot API `sendMessage` only AFTER successful D1 batch; never on preview/invalid save. Reports contain date, actor, gross total, morning/evening, common share, fee=8%, net share coefficients 1/N and 1/min(2,N), and final per-waiter distributions.
- Group notifications do not change calculations, payments, scheduled payouts or access controls.
- Opt-in Cloudflare Worker secret `TIPS_GROUP_CHAT_ID` per environment; absent => no message, no user-visible false success. Bot must be group member and permitted to send.
- Failed Telegram delivery returns `groupNotification.status=failed` in successful save response; UI reports it clearly WITHOUT suggesting re-saving, to avoid duplicate finance records.
- No group chat ID is known/provided yet; DEV can validate offline with injected send fetch. Need exact group ID and bot membership to run live group E2E. No production promotion before approval.

## 2026-12-01: Independent half-months and Telegram PNG reports (DEV candidate)
- Production D1 read-only audit: 30 active daily records in November, Anna 15 shifts, 65,238.60 RUB earned (30,840.71 + 34,397.89). The 9,137.75 RUB screenshot amount exactly equals September's unclosed amount; global FIFO incorrectly consumed newer periods. No missing saved Anna shift was identified. Unrecorded failed saves cannot be inferred from D1.
- Current open period is the only one with a payable outstanding balance. Closed historical periods cannot consume new earnings. Auto settlement uses period-local dates (preserving the October 31 legacy exception); all existing financial rows preserved. Historical corrections stay in the period and reports flag differences. Manual payments limited to current open period.
- UI invalidates stale calculation previews after any input change, renders server-confirmed result, refreshes counters/history, and prevents stale period results from being displayed. Same-origin API takes precedence in Cloudflare deployments.
- Existing group notification extended to PNG cards after committed saves. Cron at 00:05/00:20 MSK emits day/half-month/month reports, with a retry-safe delivery table; Telegram acknowledgement loss can still cause duplicates. No group token or ID in source. No real group delivery validated. Renderer CPU limit needs validation on deployed Worker before group configuration.
- Local tests: 42 passed, including SQLite regression with production-derived Anna amounts, PNG rendering and mocked Bot API, and cron dedup. Wrangler dry-run successful (1.52 MiB compressed). Production NOT changed. DEV group must remain unconfigured or use a dedicated test group.
- DEV deploy detected Cloudflare Free account cron limit (5/account). Keep one existing Worker cron at 00:05 MSK; do not render PNG on the financial Worker request. Immediate saved-shift notification remains lightweight text. Daily/half-month/month PNGs use existing GitHub-hosted Actions at 00:15 MSK (best-effort scheduler), separate DEV/PROD group secrets, and D1 closure verification before settlement reports. No paid upgrade or PC dependency.
- Owner confirmed text reports are sufficient; supersedes PNG plan. Removed image dependencies and extra workflow. Immediate post-commit full shift report; existing 00:05 MSK cron retries final shift notification if not delivered, warns if missing day, sends period close and monthly totals. Production chat ID supplied by owner, stored only in GitHub secret; DEV remains unconfigured for financial delivery.
## 2026-12-01 — Personal income cabinet
- Owner approved the third tab “Мой доход” and a private daily cash entry on “Расчёт”; remove displayed Telegram ID from production. Identity remains server-side and comes from signed Telegram data; the owner maps to Александр, other staff use existing staff_access. Inga remains access-only for common tips.
- Fixed rate 4,666 RUB per actually worked shift. Official active payout rows establish actual shifts; personal manual fact corrections and planned 2/2, 5/2 or floating schedule never modify common accounting. Planned days do not count as actual pay.
- Monthly adjustments are private signed deltas to each base amount; new automatic earnings still accrue. No individual shift card, no personal data in group messages. Daily cash upsert replaces the same date, no duplicates.
- Additive migration 0009 creates four private tables keyed by Telegram ID. 50 tests passed (including authenticated route isolation); local Chrome smoke with mocked backend passed cash, adjustments, scheduling and month navigation. Actual staff Mini App use still needs confirmation. No synthetic production financial writes.

## 2026-12-15: four shift roles (development)
- Add day tips and four named positions; eligibility: common 1/2/3, morning 1/2/4, day 1/2/3/4, evening 1/2. Fixed 8% commission. Only the existing five eligible employees; no staff access changes.
- Shared browser/Worker calc.mjs; history, corrections, scheduled and immediate reports carry day tips. Migration 0010 preserves legacy calculations and payout rows and defaults day to zero.
- UI uses the existing blue/teal palette, three compact time inputs, one commission row and compact results with roles.
- The previous visual mockup had incorrect example payouts. Verified sample 10000 / 1000 / 3000 / 2000: 3143.34, 3143.34, 1916.66, 996.66 RUB; total 9200.00.
- Local tests: 57 PASS; populated SQLite migrations 0007 and 0010 PASS. DEV and production deployment must be verified separately.

## 2026-12-15: independent role selectors
- All four selectors offer the same blank label and all eligible staff, except employees already selected in other slots. All slots are independent; original role positions remain unchanged.
- At least one employee is required. A nonzero pool without eligible recipients is rejected explicitly instead of dropping tips or paying an ineligible role. Zero pools without recipients are valid.
- No D1 schema changes.

## 2026-12-15: exact total commission
- New calculations use rounding_version=2: net = round(total * 92/100); pool cents allocated by largest remainder, ties resolved by existing pool order. Eligibility and employee split rules unchanged.
- Migration 0011 adds a version column with default 1; old rows retain all amounts and scheduled reports reconstruct version 1. New inserts explicitly set version 2. No recalculation of historical payouts.

## 2026-12-15: compact Telegram shift reports
- New and corrected shift messages (including scheduled retries) show date, gross total, morning/day/evening, actual fee and recipient payouts only. Correction is explicitly marked. Remove author, coefficient rows, intermediate totals and redundant net total. Period/month reports and financial logic unchanged. No historical Telegram messages edited or deleted.

## 2026-12-23: cumulative daytime checkpoint correction
- Owner confirmed that day is the cumulative amount at the shortened shift's departure, including morning. UI labels this explicitly, subtracts morning only once, and reloads stored interval values as the cumulative checkpoint. The API independently converts the checkpoint and refuses a positive day amount from stale clients lacking cumulative-v1 mode. Evening remains separate.
- Migration 0012 appends recalculated active versions of saved positive-day, positive-morning calculations from Dec 15 onward and retains original calculations, payouts, day submitter and audit linkage; zero-morning cases are already equivalent. Existing rounding v2 and eligible role pools are unchanged. Payment records and closed periods are NOT rewritten; past-period corrections remain reconciliation differences.
- Exact role/rounding migration regression, authenticated API and historical preservation tests locally pass. DEV and PROD deployment/readback are separate gates.
