-- Apply with: psql "$DATABASE_URL" -f schema.sql

-- Stage 2 output. A row here means the s2-{script_id} snapshot is built.
create table if not exists scripts (
  script_id uuid primary key,
  path text not null,                -- /opt/definitions/{id}.gh(x) inside the sandbox
  bytes int not null,
  sha256 text not null,
  plugins jsonb not null,            -- [{ name, version, author, id }] from gh-plugins
  created_at timestamptz not null default now()
);

-- Stage 3 output. A row here means the image snapshot is built.
create table if not exists images (
  key text primary key,              -- s3-{script_id}-{plugins_hash}
  script_id uuid not null references scripts(script_id),
  packages jsonb not null,
  io jsonb not null,
  created_at timestamptz not null default now()
);

-- Billing record: Compute uptime per run, attributed to the caller.
create table if not exists runs (
  id text primary key,               -- uuid created by the API
  workflow_run_id text,              -- set for base and multisolve runs
  sandbox text,                      -- sandbox running the long command (base, multisolve)
  cmd_id text,                       -- that command, for GET /runs/:id/logs
  sub text not null,
  kind text not null,                -- base | solve | multisolve
  image_key text,
  vcpus int not null,
  compute_started_at timestamptz,
  compute_ended_at timestamptz,
  status text not null,              -- running | completed | failed
  error text,
  created_at timestamptz not null default now()
);

create table if not exists batches (
  id uuid primary key,
  sub text not null,
  image_key text not null references images(key),
  status text not null,              -- open | running | completed | completed_with_errors | failed
  run_id text references runs(id),
  callback jsonb,                    -- { status, lastStatusCode }
  created_at timestamptz not null default now()
);

create table if not exists batch_payloads (
  batch_id uuid not null references batches(id) on delete cascade,
  n int not null,
  payload jsonb not null,
  status text not null default 'pending', -- pending | succeeded | failed
  result jsonb,
  error text,
  duration_ms int,
  primary key (batch_id, n)
);
