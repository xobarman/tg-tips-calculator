CREATE TABLE IF NOT EXISTS personal_cash (
  telegram_id TEXT NOT NULL, business_date TEXT NOT NULL,
  amount_kopecks INTEGER NOT NULL CHECK(amount_kopecks >= 0),
  PRIMARY KEY (telegram_id,business_date)
);
CREATE TABLE IF NOT EXISTS personal_schedule (
  telegram_id TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK(mode IN ('22','52','flex')),
  anchor_date TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS personal_days (
  telegram_id TEXT NOT NULL, business_date TEXT NOT NULL,
  planned INTEGER CHECK(planned IN (0,1)), worked INTEGER CHECK(worked IN (0,1)),
  PRIMARY KEY (telegram_id,business_date)
);
CREATE TABLE IF NOT EXISTS personal_adjustments (
  telegram_id TEXT NOT NULL, month TEXT NOT NULL,
  card_delta INTEGER NOT NULL DEFAULT 0, cash_delta INTEGER NOT NULL DEFAULT 0, wage_delta INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (telegram_id,month)
);
