# Compute-Container-Test

A stateless Hono API on Vercel that runs Rhino Compute inside Vercel Sandbox microVMs, plus a Nuxt UI that owns all the state. The API does two things, both as Vercel Workflows:

1. **Build a template:** a chain of snapshots with Compute, the definition and its plugins installed.
2. **Solve:** boot a fresh sandbox from a template for every solve, stream events and logs while it runs, and return the result.

```
base-{v} (Compute + Yak + scripts)  →  s2-{v}-{ScriptId} (definition)  →  s3-{v}-{ScriptId}-{hash} (plugins = template)  →  one throwaway sandbox per solve
```

The full design is in [PLAN.md](PLAN.md).

## Layout

| Path | What |
|---|---|
| `src/index.ts` | Hono routes (stateless), JWT check against Keycloak, SSE events |
| `src/sandbox.ts` | Stage operations: create, run commands, read logs, snapshot, solve |
| `src/policy.ts` | Sandbox names, network policies (pure, tested) |
| `src/events.ts` | Event and outcome types, shared with the UI |
| `workflows/stages.ts` | One workflow per operation: base, script, plugins (template), solve |
| `vm/` | Files installed into the base sandbox (`install.sh`, solve scripts, `gh-plugins` parser, `fetch-definition`) |
| `image/Dockerfile` | Sandbox base image (`ubuntu:noble` + https apt + jq) |
| `web/` | Nuxt UI. `web/server/` owns Postgres through Drizzle (`web/server/db/schema.ts`, migrations in `web/server/db/migrations`): scripts, templates, runs, batches, timings |
| `provider/` | Mock script provider (signed download links). Has its own `package.json` and `Dockerfile`, so compose doesn't use your host's `node_modules` |
| `docker-compose.yml` | Postgres (Keycloak + UI), Keycloak, mock provider, Tailscale Funnel sidecar |
| `openapi.json` | OpenAPI 3.0 spec for the API (import into Postman) |
| `api.http` | Request collection for the VS Code REST Client extension |

## Setup

1. **Install:** `pnpm install`, and `pnpm -C web install`. The repo uses **pnpm** (pinned in `packageManager`; `corepack enable` gets you the same version). Allowed dependency build scripts are listed under `pnpm.onlyBuiltDependencies` in each `package.json`.
2. **Tailscale (one time):** in the admin console, turn on MagicDNS and HTTPS certificates, add the `funnel` node attribute in the tailnet policy, and create an auth key.
3. **Env:** `cp .env.example .env`, then fill in:
   - `TS_AUTHKEY` and `TS_HOST` (`rhino-dev.<tailnet>.ts.net`)
   - `KC_ADMIN_PASSWORD` and `PROVIDER_SIGNING_KEY` (any random strings)
   - `CORE_HOUR_BILLING_TOKEN` and `RHINO_COMPUTE_KEY`
   - the `JWT_*`, `SCRIPT_PROVIDER_URL` and `DOWNLOAD_HOST` values, with your `TS_HOST` swapped in
4. **Local stack:** `docker compose up -d`. If ports 5432, 8080 or 8787 are taken, set `PG_PORT`, `KC_PORT` or `PROVIDER_PORT`. Then create the UI's tables: `pnpm -C web db:migrate` (Drizzle; reads `DATABASE_URL` from `.env`).
5. **Scripts:** put definitions in `provider/scripts/{ScriptId}.gh` (or `.ghx`). A test definition is included as ScriptId `11111111-1111-4111-8111-111111111111`; it takes one text input, `Name`, and uses no third-party plugins.
6. **Sandbox image:** run `vercel vcr login docker`, then `vercel vcr create rhino-base` once, then `vercel vcr build docker image rhino-base:noble --push -- --provenance=false`. Set `BASE_IMAGE` to match. The Vercel project name must be lowercase letters, digits and hyphens: the registry rejects names with dots or underscores ("invalid project slug").
7. **Vercel:** `vercel link`, then `vercel env pull` (gives local dev the sandbox OIDC token), and add the API env vars from `.env.example` to the project.
8. **Base version:** everything in `vm/` (including `vm/fetch-definition`) is installed into the base in stage 1. After changing it, bump `BASE_VERSION` and rebuild the base. Script and template names include the base version (`s2-{v}-…`, `s3-{v}-…`), so the next download and template build happen on the new base by themselves, with no force needed.
9. **Run:** `pnpm dev:local` (API on http://localhost:3000), then `pnpm -C web dev` (UI on http://localhost:3100). The files in `vm/` are bundled when the API starts: after editing them, run `pnpm embed-vm`.

## API

Every route except `/healthz` needs a Keycloak JWT. Every operation returns a `runId` straight away; the API keeps nothing, so the caller stores the IDs.

| Method | Path | What |
|---|---|---|
| POST | `/images/base` | Stage 1 workflow → `{ runId }` |
| POST | `/scripts` `{ ScriptId }` | Stage 2 workflow → `{ runId }` (outcome: bytes, sha256, plugins) |
| POST | `/scripts/:ScriptId/plugins` `{ packages }` | Stage 3 workflow → `{ imageKey, runId }`. The imageKey is the template. |
| POST | `/solves?imageKey=…` | **Start.** Raw Compute payload as the body, forwarded unchanged → `{ runId }` |
| GET | `/solves/:runId` | **Status** |
| GET | `/solves/:runId/result` | **Result:** `202` while running, then `{ status, result \| error, timings, computeStartedAt, computeEndedAt }` |
| GET | `/runs/:runId` | Any run's status, plus its outcome once completed |
| GET | `/runs/:runId/events` | Live events and logs as SSE; resume with `Last-Event-ID` |
| DELETE | `/runs/:runId` | Cancel |

`?force=true` on stages 2 and 3 rebuilds a snapshot that already exists.

### Events

Each run streams `RhinoStarting`, `RhinoReady`, `SolveStarted` (script starting), `SolveFinished` (script finished), `SolveFailed`, stage events, and `Log` lines (install output, Yak output, Compute's log). Timestamps are taken outside the VM. The solve outcome splits the time into `sandboxBootMs`, `rhinoStartupMs` (waiting for Rhino), `solveMs` and `totalMs`, and the UI stores them for analytics.

## Postman and REST Client

- **Postman:** Import → `openapi.json`. Under the collection's Authorization, pick OAuth 2.0 with the password grant: the token URL is already in the spec, client ID `rhino-api`, and the client secret, username and password are in `keycloak/realm.json`.
- **VS Code REST Client:** open `api.http`. It reads `KC_CLIENT_SECRET`, `KC_TEST_USER` and `KC_TEST_PASSWORD` from `.env`; copy those three values from `keycloak/realm.json`. Run "Get token" first.

## Getting a token

The test user and client secret are test values in `keycloak/realm.json`:

```bash
TOKEN=$(node -e "
const r=require('./keycloak/realm.json'),c=r.clients[0],u=r.users[0];
fetch('http://localhost:8080/realms/rhino/protocol/openid-connect/token',{method:'POST',body:new URLSearchParams({
  grant_type:'password',client_id:c.clientId,client_secret:c.secret,username:u.username,password:u.credentials[0].value})})
.then(r=>r.json()).then(j=>console.log(j.access_token))")
```

Tokens carry `iss: https://$TS_HOST:8443/realms/rhino` even when requested through localhost, because `KC_HOSTNAME` pins the issuer.

## Flow

```bash
A=http://localhost:3000; H="Authorization: Bearer $TOKEN"; J="Content-Type: application/json"
curl -X POST -H "$H" $A/images/base                                              # stage 1 → runId
curl -N -H "$H" $A/runs/<runId>/events                                             # watch it (SSE)
curl -X POST -H "$H" -H "$J" -d '{"ScriptId":"<guid>"}' $A/scripts                 # stage 2 → runId
curl -H "$H" $A/runs/<runId>                                                       # outcome: plugins found in the .gh
curl -X POST -H "$H" -H "$J" -d '{"packages":[]}' $A/scripts/<guid>/plugins        # stage 3 → imageKey + runId
curl -X POST -H "$H" -H "$J" -d '{"values":[...]}' "$A/solves?imageKey=<key>"      # start → runId
curl -H "$H" $A/solves/<runId>                                                     # status
curl -H "$H" $A/solves/<runId>/result                                              # result (202 until done)
```

Batches live in the UI: a batch is a list of payloads, each solved with `POST /solves`, at most `concurrency` at a time.

## Diagrams

1. [System overview](#1-system-overview)
2. [Stage pipeline and network policies](#2-stage-pipeline-and-network-policies)
3. [Swimlane: downloading a script (stage 2)](#3-swimlane-downloading-a-script-stage-2)
4. [Swimlane: a solve](#4-swimlane-a-solve)
5. [Swimlane: a batch (in the UI)](#5-swimlane-a-batch-in-the-ui)
6. [UI database (ER)](#6-ui-database-er)
7. [Inside a solve sandbox](#7-inside-a-solve-sandbox)
8. [Local dev stack](#8-local-dev-stack)

### 1. System overview

The API holds no state: workflow runs hold progress, sandbox snapshots hold templates, and the UI's Postgres holds everything a person wants to look back at. Compute is only ever called from inside its own sandbox.

```mermaid
flowchart LR
  browser["Browser<br/>web/app"]
  subgraph ui["Nuxt UI server (web/server)"]
    uisrv["Routes, batch pump"]
    pg[("Postgres<br/>scripts, images, runs,<br/>batches, timings")]
  end
  subgraph vercel["Vercel"]
    api["Hono API (stateless)<br/>src/index.ts"]
    wf["Vercel Workflow<br/>workflows/stages.ts"]
    subgraph sbx["Vercel Sandbox microVM"]
      fw{{"Egress firewall<br/>(network policy)"}}
      compute["Rhino Compute<br/>localhost:5000"]
    end
  end
  kc["Keycloak"]
  prov["Script provider"]

  browser -- "JWT" --> uisrv
  uisrv -- "SQL" --> pg
  uisrv -- "same JWT; start, status, SSE" --> api
  api -- "start(), getRun()" --> wf
  wf -- "SDK: create, run, read logs, snapshot" --> sbx
  api -- "JWKS" --> kc
  api -- "access check" --> prov
  fw -- "JWT added by firewall (stage 2)" --> prov
```

### 2. Stage pipeline and network policies

Each stage boots from the previous snapshot with only the network access it needs. Solve sandboxes are throwaway and never change the template.

```mermaid
flowchart LR
  img["Container image<br/>rhino-base:noble"]
  s1["base-v1<br/>Compute, Yak, scripts,<br/>gh-plugins, solver user"]
  s2["s2-v-ScriptId<br/>definition"]
  s3["s3-v-ScriptId-hash<br/>plugins installed<br/>(the template)"]
  run["run-{runId}<br/>throwaway, persistent: false"]

  img -- "Stage 1<br/>allow: .NET, NuGet, McNeel, Ubuntu mirror" --> s1
  s1 -- "Stage 2<br/>allow: provider (JWT brokered), DOWNLOAD_HOST<br/>then deny-all after download" --> s2
  s2 -- "Stage 3<br/>allow: Yak hosts" --> s3
  s3 -- "Solve<br/>SOLVE_ALLOW_HOSTS (cloudzoo) or deny-all" --> run

  s1 -. "snapshot" .- snap1[("S1, never expires")]
  s2 -. "snapshot" .- snap2[("S2")]
  s3 -. "snapshot" .- snap3[("S3")]
```

### 3. Swimlane: downloading a script (stage 2)

The sandbox is created inside the request so the caller's JWT only ever lives in the network policy. The workflow does the rest.

```mermaid
sequenceDiagram
  autonumber
  actor C as Client
  participant API as Hono API
  participant P as Script provider
  participant WF as Workflow (scriptBuild)
  box Vercel Sandbox s2-v-ScriptId
    participant FW as Firewall
    participant VM as fetch-definition / gh-plugins
  end

  C->>API: POST /scripts { ScriptId } + JWT
  API->>P: GET /scripts/:id (caller JWT) as access check
  API->>FW: create from S1, policy: provider + JWT, DOWNLOAD_HOST
  API->>WF: start(scriptBuild, [ScriptId, name])
  API-->>C: 202 { runId }
  WF->>VM: fetch-definition
  VM->>FW: GET provider /scripts/:id (no token)
  FW->>P: same + Authorization: Bearer JWT
  P-->>VM: signed URL, then .gh bytes
  WF->>FW: policy → deny-all
  WF->>VM: gh-plugins
  WF->>FW: stop, which saves snapshot S2
  C->>API: GET /runs/:runId → outcome { bytes, sha256, plugins }
```

### 4. Swimlane: a solve

The workflow drives Compute from outside the VM through the SDK. While the solve runs it is suspended between polls, so a long solve costs nothing and holds no request open.

```mermaid
sequenceDiagram
  autonumber
  actor C as Client
  participant API as Hono API
  participant WF as Workflow (solve)
  box Throwaway sandbox run-{runId}
    participant ROOT as root
    participant SOL as solver (Compute)
  end

  C->>API: POST /solves?imageKey (raw payload)
  API-->>C: 202 { runId }
  C->>API: GET /runs/:runId/events (SSE)
  API->>WF: start(solve)
  WF->>ROOT: create from S3, policy: SOLVE_ALLOW_HOSTS
  WF-->>C: SandboxReady
  WF->>ROOT: write env file (token, key)
  WF-->>C: RhinoStarting
  WF->>SOL: run-compute.sh, wait-healthy.sh
  WF-->>C: Log (Compute output), RhinoReady
  WF->>SOL: write payload, solve-one.sh (detached)
  WF-->>C: SolveStarted
  loop every 2–15 s
    WF->>SOL: finished? new log lines?
    WF-->>C: Log …
  end
  WF->>SOL: read out.json, stop Compute
  WF-->>C: SolveFinished, end
  WF->>ROOT: stop sandbox (discarded)
  C->>API: GET /solves/:runId/result
  API-->>C: { result, timings, computeStartedAt, computeEndedAt }
```

### 5. Swimlane: a batch (in the UI)

A batch is just many solves. The UI server stores the payloads and starts at most `concurrency` solves at a time; each poll of the batch stores finished solves and starts the next ones.

```mermaid
sequenceDiagram
  autonumber
  actor B as Browser
  participant UI as UI server
  participant DB as Postgres
  participant API as Hono API

  B->>UI: POST /api/batches { imageKey, concurrency }
  B->>UI: POST /api/batches/:id/payloads { payloads }
  UI->>DB: insert batch_payloads (pending)
  B->>UI: POST /api/batches/:id/start
  UI->>DB: lock batch (running)
  loop pump: until concurrency solves are running
    UI->>API: POST /solves (raw payload)
    UI->>DB: payload running, runs row
  end
  loop every 4 s while running
    B->>UI: GET /api/batches/:id
    UI->>API: GET /runs/:runId (each running payload)
    UI->>DB: store result + timings
    UI->>API: POST /solves (next pending payloads)
  end
  UI->>DB: batch completed / completed_with_errors
```

### 6. UI database (ER)

```mermaid
erDiagram
  scripts ||--o{ images : "built from"
  batches ||--|{ batch_payloads : contains
  batches ||--o{ runs : "solved by"

  scripts {
    uuid script_id PK
    int bytes
    text sha256
    jsonb plugins
  }
  images {
    text key PK
    uuid script_id
    jsonb packages
  }
  runs {
    text run_id PK
    text sub
    text kind
    text image_key
    text status
    int sandbox_boot_ms
    int rhino_startup_ms
    int solve_ms
    int total_ms
    timestamptz compute_started_at
    timestamptz compute_ended_at
  }
  batches {
    uuid id PK
    text sub
    text image_key
    int concurrency
    text status
  }
  batch_payloads {
    uuid batch_id PK
    int n PK
    jsonb payload
    text status
    text run_id
    jsonb result
  }
```

### 7. Inside a solve sandbox

What the `solver` user can and can't touch. Grasshopper definitions can run C# or Python, so the solve runs as an unprivileged user.

```mermaid
flowchart TB
  subgraph vm["Solve sandbox (one caller)"]
    subgraph rootown["Owned by root"]
      scripts["/opt/scripts/*<br/>0755, run only"]
      defs["/opt/definitions/id.gh<br/>0644, read only"]
      envf["/etc/rhino-compute/environment<br/>root:solver 0640"]
    end
    subgraph solverown["solver user"]
      run["/home/solver/run/<br/>payload, result (0700)"]
      log["/home/solver/compute.log<br/>streamed as Log events"]
      comp["Rhino Compute process<br/>localhost:5000"]
    end
  end
  comp -- "reads token + key" --> envf
  comp -- "reads" --> defs
  comp -- "reads/writes" --> run
  comp -- "writes" --> log
  scripts -- "solve-one.sh" --> comp
  vm -. "egress only via network policy" .-> net(("SOLVE_ALLOW_HOSTS<br/>or none"))
```

### 8. Local dev stack

```mermaid
flowchart LR
  subgraph internet["Internet"]
    sbx["Vercel Sandbox"]
    vapi["Deployed Hono API"]
  end
  subgraph compose["docker compose"]
    ts["tailscale<br/>Funnel :443, :8443"]
    prov["provider :8787"]
    kc["keycloak :8080"]
    pg[("postgres :5432<br/>dbs: app (UI), keycloak")]
  end
  dev["pnpm dev:local<br/>API on :3000"]
  web["pnpm -C web dev<br/>UI on :3100"]

  sbx -- "https://TS_HOST" --> ts
  vapi -- "https://TS_HOST:8443 (JWKS)" --> ts
  ts -- ":443" --> prov
  ts -- ":8443" --> kc
  prov -- "JWKS (internal)" --> kc
  kc --> pg
  web -- "SQL" --> pg
  web -- "localhost" --> dev
  dev -- "JWKS" --> ts
```

## Checks

- `pnpm test` covers sandbox names, network policies and provider link signing.
- `pnpm typecheck` and `pnpm -C web typecheck`

## Changing the UI database

The schema lives in `web/server/db/schema.ts` (Drizzle). After editing it:

```bash
pnpm -C web db:generate   # writes a SQL migration to web/server/db/migrations (review it, commit it)
pnpm -C web db:migrate    # applies pending migrations to DATABASE_URL
pnpm -C web db:studio     # optional: browse the data
```
- `gh-plugins --self-test` runs at the end of stage 1. Locally: `dotnet build vm/gh-plugins -p:GhIoPath="C:\Program Files\Rhino 8\Plug-ins\Grasshopper\GH_IO.dll"`.

## What's been run, and what hasn't

**Run locally:**
- Keycloak tokens, and the mock provider's token check, signed link, download, tampering and 404 cases
- `gh-plugins` on real Rhino 8 `.gh` files
- The API on the local workflow backend: auth, validation, a workflow run's events over SSE (including resuming with `Last-Event-ID`) and its stored outcome
- The UI server against Postgres and the API: pipeline outcomes, solve timings and results, per-user ownership, and the batch pump keeping to its concurrency
- `solve-one.sh`'s payload handling (caller fields kept, only `algo` and `pointer` added)

**Not run yet:** anything inside a Vercel Sandbox. That needs `vercel link`, the custom image, and a real fetch script. The open questions for that first run are in PLAN.md section 9.
