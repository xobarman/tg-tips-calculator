CREATE TABLE IF NOT EXISTS report_deliveries (
  report_key TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK(status IN ('sending','sent','failed')),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
