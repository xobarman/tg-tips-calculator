-- Owner-approved cumulative-day correction. Existing records/payouts remain
-- intact as inactive audit versions; replacement rows store disjoint intervals.
ALTER TABLE calculations ADD COLUMN day_input_version INTEGER NOT NULL DEFAULT 0 CHECK(day_input_version IN (0,1));

CREATE TABLE day_cumulative_corrections (
  old_id TEXT PRIMARY KEY,
  new_id TEXT NOT NULL UNIQUE,
  old_day_kopecks INTEGER NOT NULL,
  new_day_kopecks INTEGER NOT NULL,
  corrected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE day_correction_guard (ok INTEGER NOT NULL CHECK(ok=1));

-- Fail closed if a positive day checkpoint is impossible or if the old
-- active calculation's actual role rows don't reconcile.
INSERT INTO day_correction_guard
SELECT CASE WHEN NOT EXISTS (
  SELECT 1 FROM calculations c WHERE c.is_active=1
    AND c.business_date >= '2026-12-15' AND c.day_kopecks>0
    AND (c.day_kopecks<c.morning_kopecks OR c.day_kopecks+c.evening_kopecks>c.total_kopecks
      OR c.participant_count<>(SELECT COUNT(*) FROM payouts p WHERE p.calculation_id=c.id)
      OR (c.total_kopecks-c.day_kopecks-c.evening_kopecks>0 AND NOT EXISTS
        (SELECT 1 FROM payouts p WHERE p.calculation_id=c.id AND p.position IN (1,2,3))))
) THEN 1 ELSE 0 END;

-- Rows with morning=0 are already equivalent; no duplicate audit row needed.
INSERT INTO day_cumulative_corrections(old_id,new_id,old_day_kopecks,new_day_kopecks)
SELECT id,id||':cumulative-day-v1',day_kopecks,day_kopecks-morning_kopecks
FROM calculations
WHERE is_active=1 AND business_date >= '2026-12-15' AND day_kopecks>0 AND morning_kopecks>0;

UPDATE calculations SET is_active=0, replaced_at=CURRENT_TIMESTAMP,
  replaced_by_telegram_id='SYSTEM_DAY_CUMULATIVE'
WHERE id IN (SELECT old_id FROM day_cumulative_corrections);

INSERT INTO calculations(id,business_date,total_kopecks,morning_kopecks,evening_kopecks,
  day_kopecks,fee_percent,participant_count,created_by_telegram_id,created_by_name,
  is_active,day_submitter_telegram_id,rounding_version,day_input_version)
SELECT m.new_id,c.business_date,c.total_kopecks,c.morning_kopecks,c.evening_kopecks,
  m.new_day_kopecks,c.fee_percent,c.participant_count,'SYSTEM_DAY_CUMULATIVE',
  'Cumulative day correction',1,COALESCE(c.day_submitter_telegram_id,c.created_by_telegram_id),2,1
FROM day_cumulative_corrections m JOIN calculations c ON c.id=m.old_id;

-- Match the existing rounding_version=2 engine exactly using integer
-- arithmetic: group identical shift recipients; keep common separate;
-- allocate remainder cents by descending fractional part, then bucket order;
-- split each resulting pool evenly in original role order.
WITH base AS (
  SELECT m.old_id,m.new_id,c.total_kopecks,c.morning_kopecks,m.new_day_kopecks AS day_kopecks,
    c.evening_kopecks,SUM(1 << (p.position-1)) AS mask
  FROM day_cumulative_corrections m JOIN calculations c ON c.id=m.old_id
  JOIN payouts p ON p.calculation_id=m.old_id
  GROUP BY m.old_id
), raw AS (
  SELECT old_id,new_id,total_kopecks,0 AS bucket,mask&7 AS eligible,
    total_kopecks-morning_kopecks-day_kopecks-evening_kopecks AS gross FROM base
  UNION ALL SELECT old_id,new_id,total_kopecks,1,mask&11,morning_kopecks FROM base
  UNION ALL SELECT old_id,new_id,total_kopecks,2,mask&15,day_kopecks FROM base
  UNION ALL SELECT old_id,new_id,total_kopecks,3,mask&3,evening_kopecks FROM base
), grouped AS (
  SELECT old_id,new_id,total_kopecks,MIN(bucket) AS bucket,eligible,SUM(gross) AS gross
  FROM raw GROUP BY old_id,CASE WHEN bucket=0 THEN 0 ELSE 1 END,eligible
), floors AS (
  SELECT *,gross*92/100 AS base_net,gross*92%100 AS rem FROM grouped
), ranked AS (
  SELECT *, (total_kopecks*92+50)/100-SUM(base_net) OVER(PARTITION BY old_id) AS rest,
    ROW_NUMBER() OVER(PARTITION BY old_id ORDER BY rem DESC,bucket) AS rn
  FROM floors
), shares AS (
  SELECT r.old_id,r.new_id,r.bucket,p.position,p.employee_name,
    r.base_net+CASE WHEN r.rn<=r.rest THEN 1 ELSE 0 END AS net,
    COUNT(*) OVER(PARTITION BY r.old_id,r.bucket) AS n,
    ROW_NUMBER() OVER(PARTITION BY r.old_id,r.bucket ORDER BY p.position) AS role_rank
  FROM ranked r JOIN payouts p ON p.calculation_id=r.old_id
  WHERE (r.eligible & (1 << (p.position-1)))<>0
)
INSERT INTO payouts(calculation_id,employee_name,position,amount_kopecks)
SELECT m.new_id,p.employee_name,p.position,
  COALESCE(SUM(s.net/s.n + CASE WHEN s.role_rank<=s.net%s.n THEN 1 ELSE 0 END),0)
FROM day_cumulative_corrections m JOIN payouts p ON p.calculation_id=m.old_id
LEFT JOIN shares s ON s.old_id=m.old_id AND s.position=p.position
GROUP BY m.new_id,p.position,p.employee_name;

-- Assert one complete replacement and no cent loss. This guard fails the
-- migration transaction on any incomplete or inconsistent result.
INSERT INTO day_correction_guard
SELECT CASE WHEN NOT EXISTS (
  SELECT 1 FROM day_cumulative_corrections m JOIN calculations c ON c.id=m.new_id
  WHERE c.participant_count<>(SELECT COUNT(*) FROM payouts p WHERE p.calculation_id=m.new_id)
     OR (c.total_kopecks*92+50)/100<>(SELECT COALESCE(SUM(amount_kopecks),0)
       FROM payouts p WHERE p.calculation_id=m.new_id)
     OR c.is_active<>1
) THEN 1 ELSE 0 END;
DROP TABLE day_correction_guard;
