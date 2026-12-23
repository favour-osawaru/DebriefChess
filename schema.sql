-- The USAGE database (Cloudflare D1): one running total per day and event.
CREATE TABLE IF NOT EXISTS usage (
  day   TEXT NOT NULL,
  event TEXT NOT NULL,
  n     INTEGER NOT NULL,
  PRIMARY KEY (day, event)
) WITHOUT ROWID;
