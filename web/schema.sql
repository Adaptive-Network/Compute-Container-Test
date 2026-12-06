-- Web UI database. The API is stateless; everything the UI needs to remember lives here.
-- Apply with: psql "$DATABASE_URL" -f web/schema.sql (docker compose applies it on first start).

-- Stage 2 results (from the scriptBuild workflow's outcome). Snapshots are shared, so rows aren't per user;
-- the API still checks every caller against the script provider.
create table if not exists scripts (
  script_id uuid primary key,
  bytes int not null,
  sha256 text not null,
  plugins jsonb not null,            -- [{ name, version, author, id }] from gh-plugins
  created_at timestamptz not null default now()
);

-- Stage 3 results: templates a solve can boot from.
create table if not exists images (
  key text primary key,              -- s3-{script_id}-{plugins_hash}, the API's imageKey
  script_id uuid not null,
  packages jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists batches (
  id uuid primary key default gen_random_uuid(),
  sub text not null,
  image_key text not null,
  concurrency int not null,          -- max solve sandboxes running at once
  status text not null default 'open', -- open | running | completed | completed_with_errors | failed
  created_at timestamptz not null default now()
);

create table if not exists batch_payloads (
  batch_id uuid not null references batches(id) on delete cascade,
  n int not null,
  payload jsonb not null,
  status text not null default 'pending', -- pending | running | succeeded | failed
  run_id text,
  result jsonb,
  error text,
  duration_ms int,
  primary key (batch_id, n)
);

-- One row per API workflow run started from the UI: status, outcome, and the timings used for analytics
-- (Rhino startup vs solve) and billing (Compute uptime).
create table if not exists runs (
  run_id text primary key,           -- the API's workflow runId
  sub text not null,
  kind text not null,                -- base | script | image | solve
  script_id uuid,
  image_key text,
  batch_id uuid references batches(id) on delete set null,
  n int,
  status text not null default 'running', -- running | succeeded | failed
  error text,
  result jsonb,
  sandbox_boot_ms int,
  rhino_startup_ms int,
  solve_ms int,
  total_ms int,
  compute_started_at timestamptz,
  compute_ended_at timestamptz,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists runs_sub_created on runs (sub, created_at desc);
