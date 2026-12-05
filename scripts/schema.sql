-- Resource Manager schema. PostgreSQL 9.6-safe (cPanel's server): no identity columns.
-- Resources everywhere use these keys and base units:
--   cpu   % of one core (100 = 1 core)      mem   bytes
--   io    bytes read + written per second   iops  disk operations per second (from cPanel)
--   procs threads (CloudLinux NPROC)         ep    entry processes (concurrent requests)

-- One row per app the governor manages. Discovered automatically; settings are edited in the dashboard.
CREATE TABLE IF NOT EXISTS apps (
  key           text PRIMARY KEY,
  label         text NOT NULL,
  kind          text NOT NULL,                       -- node, python, site, postgres, self, other
  roots         text[] NOT NULL DEFAULT '{}',        -- folders whose processes belong to this app
  restart_root  text,                                -- Passenger app root (tmp/restart.txt), if restartable
  priority      text NOT NULL DEFAULT 'interactive', -- interactive | bulk
  mode          text NOT NULL DEFAULT 'observe',     -- observe | soft | hard
  protected     boolean NOT NULL DEFAULT false,      -- never paused, restarted or trimmed
  discovered_at timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Per-app caps in base units. No row = no cap.
CREATE TABLE IF NOT EXISTS budgets (
  app_key  text NOT NULL REFERENCES apps(key) ON DELETE CASCADE,
  resource text NOT NULL,
  cap      double precision NOT NULL,
  PRIMARY KEY (app_key, resource)
);

-- Account-wide target per resource, as a percentage of the CloudLinux limit.
CREATE TABLE IF NOT EXISTS targets (
  resource text PRIMARY KEY,
  pct      numeric NOT NULL
);
INSERT INTO targets (resource, pct)
SELECT * FROM (VALUES ('io', 90), ('iops', 85), ('cpu', 85), ('mem', 75), ('procs', 80), ('ep', 80)) AS d(resource, pct)
WHERE NOT EXISTS (SELECT 1 FROM targets);

-- Small key/value settings (kill switch).
CREATE TABLE IF NOT EXISTS settings (
  key   text PRIMARY KEY,
  value text NOT NULL
);

-- Per-minute average and peak per app; app_key '_account' holds the official account totals.
CREATE TABLE IF NOT EXISTS usage_minute (
  ts       timestamptz NOT NULL,
  app_key  text NOT NULL,
  cpu_avg  real, cpu_max  real,
  mem_avg  real, mem_max  real,
  io_avg   real, io_max   real,
  iops_avg real, iops_max real,
  procs_avg real, procs_max real,
  ep_avg   real, ep_max   real,
  PRIMARY KEY (ts, app_key)
);
CREATE INDEX IF NOT EXISTS usage_minute_app ON usage_minute (app_key, ts);

-- Hourly rollup of usage_minute, kept for a year.
CREATE TABLE IF NOT EXISTS usage_hour (LIKE usage_minute INCLUDING ALL);

CREATE TABLE IF NOT EXISTS events (
  id       bigserial PRIMARY KEY,
  ts       timestamptz NOT NULL DEFAULT now(),
  app_key  text,
  resource text,
  level    text NOT NULL,   -- info | warn | critical
  kind     text NOT NULL,   -- action | would | release | near_miss | likely_fault | config | governor
  detail   text NOT NULL,
  actor    text NOT NULL DEFAULT 'governor'
);
CREATE INDEX IF NOT EXISTS events_ts ON events (ts DESC);
