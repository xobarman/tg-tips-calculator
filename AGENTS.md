# AGENTS.md

## Project
Telegram Mini App for calculating and recording staff tip distributions.

## Stable rules
- `main` is the currently used production version. Do not change or merge into `main` without explicit user approval.
- Develop new functionality on `dev` (or short-lived branches from `dev`) and verify it before production cutover.
- Do not commit Telegram bot tokens, Cloudflare tokens, D1 credentials, Telegram user IDs used for access control, or other secrets.
- Money is stored and calculated as integer kopecks.
- Commission is fixed at 8% unless the user explicitly changes the business rule.
- Four roles: Full shift 1 and 2, five-day schedule (3), shortened schedule (4). All four slots are independent and optional; at least one must be selected. A positive tip pool requires at least one eligible participant. Duplicate employees remain prohibited.
- Since 2026-12-23 the UI/API day checkpoint is cumulative (includes morning). Zero means no checkpoint; otherwise day interval = checkpoint minus morning. Evening remains a separate interval. Require explicit cumulative-v1 mode on positive-day API saves to reject stale clients. D1 day_kopecks and calculateDistribution always use disjoint intervals. Total minus morning, day and evening is the common pool. Common: slots 1/2/3; morning: 1/2/4; day: 1/2/3/4; evening: 1/2. Split each pool only among its selected eligible slots.
- Preserve historical rounding and amounts using rounding_version=1. New calculations use rounding_version=2: round 92% of total once and distribute remaining pool cents by largest fractional remainder. Morning/day/evening pools with identical recipients remain grouped. Store actual positions even when optional positions are empty; legacy rows have day_kopecks=0.
- Migration 0010 rebuilds both calculations and payouts with the new constraints. Preserve every historical value and check foreign keys; no production migration without a successful DEV deployment.
- Tip-eligible waiters only: Александр, Александра, Анна, Арсик, Снежа. Do not add non-waiter staff to this money-recipient list.
- Staff access identities additionally allow Инга, but Инга MUST NOT appear in waiter selectors, tip calculation participants, financial summaries or payout recipient selectors. Staff access is granted via owner's Telegram ID form; default correction permission stays false.
- The same employee cannot occupy two waiter positions in one calculation.
- Server-side code must recalculate payouts; never trust payout totals submitted by the client.
- Telegram `initData` must be validated server-side before reading or writing financial history.
- History and save access must be restricted to explicitly allowed Telegram user IDs.
- There is at most one active saved calculation per business date. Any allowed staff member may create the first save for the current Moscow business day; later saves for that day are blocked for other staff.
- The Telegram user who first saved/locked the current Moscow business day may replace that day's active calculation until 00:00 Europe/Moscow. That submitter identity must survive later corrections.
- The configured owner Telegram ID may create a missing calculation for a past business date or replace an existing active calculation for any past or current business date at any time. Owner corrections do not remove the original day submitter's same-day correction right before 00:00.
- Replaced calculation rows remain only as an audit trail and must not affect normal history, monthly counters, or outstanding balances.
- Actual employee payouts are a separate ledger from tip calculations. Only the configured owner Telegram ID may record payouts.
- In history, 'Выплачено' is the sum of ledger payment entries dated in the selected interval. 'Должны' is the outstanding part of the OPEN half-month overlapping that interval. Closed periods never consume new tips. October's initial close is a legacy exception.
- Historical corrections to existing calculations belong to owner-appointed administrators: an active D1 staff row with `can_correct = 1`. Administrators cannot backfill missing days, manage staff access or record payments.
- Keep one dashboard card: monthly distribution/payment totals, outstanding balance of the current open half-month. History never resets destructively.
- Automatically record scheduled `payments` ONLY after a Moscow period ends: first close 2026-10-31 (write on Nov 1), then each 15th and last day of a month. The first close must include the existing full October unpaid balance; do NOT retroactively close October 15.
- Automatic payment IDs are deterministic and each close is guarded by a D1 `automatic_period_closures` marker. A daily Worker cron at 21:05 UTC (00:05 Moscow) handles closing even when no app is open; finance reads also reconcile missed runs.
- These records are **scheduled bank payouts as reported by the owner, not verified bank transfers**. The application has no bank API integration, so never represent it as an externally confirmed transaction. Real recorded manual payments remain in the ledger and are subtracted before automatic close.
- All per-day calculations, manual payouts, corrections and audit history stay intact; no deletion or destructive resetting.
- Prefer minimal changes and a small vertical slice over additional infrastructure.

- D1 originally enforced participant_count IN (2,3) even after one-waiter UI/server logic shipped. Migration 0007 rebuilds BOTH calculations and payouts together to preserve their foreign-key relationship and historical rows; NEVER drop calculations while old payouts still reference it (ON DELETE CASCADE). Test the migration against populated financial data and verify PRAGMA foreign_key_check before production.

- Telegram group reporting is opt-in: only after an authorized calculation is successfully committed to D1, send ONE complete human-readable report for that saved version (including historical corrections); never post on local preview or failed save.
- Group reports show the actual current fixed 8% fee, common share 1/N and shift share 1/min(2,N), inputs (total/morning/evening), and per-employee net payouts. No configurable business coefficients have been introduced.
- The recipient group is configured per Cloudflare Worker with secret TIPS_GROUP_CHAT_ID (negative numeric Telegram group ID); DEV and PROD secrets are separate. Never hardcode chat IDs or tokens.
- Report delivery is best-effort and must not alter the financial transaction outcome; the API and UI report sent/failed/not_configured separately. Never encourage saving the same day again on Telegram failure.

- On 2026-12-01 owner clarified independent half-months: 1–15 and 16–last day. No global FIFO across closed periods. New periods start at zero. Historical corrections stay in their own period, with reconciliation differences shown in closing reports; do not debit the next period. Manual recording is limited to the open half-month. All reports use plain Telegram text. Immediate report after committed shift; existing daily Worker cron retries missing final shift notification, sends missing-shift warning, half-month closure and monthly totals. No rendering dependencies or additional scheduler. DEV and PROD chat secrets are separate.
