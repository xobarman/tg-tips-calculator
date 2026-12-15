-- Existing rows used pool-level rounding; new saves explicitly use version 2.
ALTER TABLE calculations ADD COLUMN rounding_version INTEGER NOT NULL DEFAULT 1 CHECK(rounding_version IN (1,2));
