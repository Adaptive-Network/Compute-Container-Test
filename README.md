# Compute-Container-Test

A Hono API on Vercel that runs Rhino Compute inside Vercel Sandbox microVMs. Each stage boots from the previous stage's snapshot under its own network policy. The full design is in [PLAN.md](PLAN.md).

```
base-v1 (Compute + Yak + scripts)  →  s2-{ScriptId} (definition)  →  s3-{ScriptId}-{hash} (plugins + /io)  →  throwaway solve sandboxes
```

## Layout

| Path | What |
|---|---|
| `src/index.ts` | Hono routes, JWT check against Keycloak |
| `src/sandbox.ts` | Stage operations (create, run, snapshot, solve, callback) |
| `src/policy.ts` | Sandbox names, network policies, payload validation (pure, tested) |
| `workflows/stages.ts` | Durable workflows: base build, multisolve |
| `vm/` | Files installed into the base sandbox (`install.sh`, solve scripts, `gh-plugins` parser, `fetch-definition`) |
| `image/Dockerfile` | Sandbox base image (`ubuntu:noble` + https apt) |
| `provider/` | Mock script provider (signed download links) and mock callback receiver (`POST /hooks/multisolve`; set `CALLBACK_URL=https://<TS_HOST>/hooks/multisolve`, deliveries listed at `GET /hooks/deliveries`) |
| `docker-compose.yml` | Postgres, Keycloak, mock provider, Tailscale Funnel sidecar |
| `schema.sql` | Database schema (applied automatically by compose) |
| `openapi.json` | OpenAPI 3.0 spec for the API (import into Postman) |
| `api.http` | Request collection for the VS Code REST Client extension |

## Setup

1. **Install:** `npm install`
2. **Tailscale (one time):** in the admin console, turn on MagicDNS and HTTPS certificates, add the `funnel` node attribute in the tailnet policy, and create an auth key.
3. **Env:** `cp .env.example .env`, then fill in:
   - `TS_AUTHKEY` and `TS_HOST` (`rhino-dev.<tailnet>.ts.net`)
   - `KC_ADMIN_PASSWORD` and `PROVIDER_SIGNING_KEY` (any random strings)
   - `CORE_HOUR_BILLING_TOKEN` and `RHINO_COMPUTE_KEY`
   - the `JWT_*`, `SCRIPT_PROVIDER_URL` and `DOWNLOAD_HOST` values, with your `TS_HOST` swapped in
4. **Local stack:** `docker compose up -d`. If ports 5432, 8080 or 8787 are taken, set `PG_PORT`, `KC_PORT` or `PROVIDER_PORT`.
5. **Scripts:** put definitions in `provider/scripts/{ScriptId}.gh` (or `.ghx`). A test definition is included as ScriptId `11111111-1111-4111-8111-111111111111`; it uses no third-party plugins.
6. **Sandbox image:** run `vercel vcr login docker`, then `vercel vcr create rhino-base` once, then `vercel vcr build docker image rhino-base:noble --push -- --provenance=false`. Set `BASE_IMAGE` to match. The Vercel project name must be lowercase letters, digits and hyphens: the registry rejects names with dots or underscores ("invalid project slug").
7. **Vercel:** `vercel link`, then `vercel env pull` (gives local dev the sandbox OIDC token), and add the env vars from `.env.example` to the project.
8. **Fetch script:** `vm/fetch-definition` is installed into the base in stage 1. If you change it after building the base, bump `BASE_VERSION` and rebuild.
9. **Run:** `npm run dev:local` (Nitro + Workflow on http://localhost:3000, loading `.env` and `.env.local`). The files in `vm/` are bundled when the server starts: after editing them, run `npm run embed-vm` and the server reloads with the new copy.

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
curl -X POST -H "$H" $A/images/base                                            # stage 1 (workflow) -> runId
curl -H "$H" $A/runs/<runId>                                                     # poll until completed
curl -X POST -H "$H" -H "$J" -d '{"ScriptId":"<guid>"}' $A/scripts               # stage 2 -> plugins found in the .gh
curl -X POST -H "$H" -H "$J" -d '{"packages":[{"name":"X","version":"1.0"}]}' $A/scripts/<guid>/plugins   # stage 3 -> imageKey
curl -X POST -H "$H" -H "$J" -d '{"imageKey":"<key>","payload":{"values":[...]}}' $A/solve
# batches: POST /batches {imageKey} -> POST /batches/:id/payloads {payload} (repeat) -> POST /batches/:id/multisolve -> GET /batches/:id
```

## Diagrams

1. [System overview](#1-system-overview)
2. [Stage pipeline and network policies](#2-stage-pipeline-and-network-policies)
3. [Swimlane: downloading a script (stage 2)](#3-swimlane-downloading-a-script-stage-2)
4. [Swimlane: plugins and inputs (stage 3)](#4-swimlane-plugins-and-inputs-stage-3)
5. [Swimlane: a single solve](#5-swimlane-a-single-solve)
6. [Swimlane: a batch with multisolve and callback](#6-swimlane-a-batch-with-multisolve-and-callback)
7. [Swimlane: building the base image (stage 1)](#7-swimlane-building-the-base-image-stage-1)
8. [State: batches, payloads and runs](#8-state-batches-payloads-and-runs)
9. [UML: code modules](#9-uml-code-modules)
10. [Database (ER)](#10-database-er)
11. [Inside a solve sandbox](#11-inside-a-solve-sandbox)
12. [Local dev stack](#12-local-dev-stack)

### 1. System overview

Who talks to whom. The API is the only thing that touches the database, and Compute is only ever called from inside its own sandbox.

```mermaid
flowchart LR
  client["Client app"]
  subgraph vercel["Vercel"]
    api["Hono API<br/>src/index.ts"]
    wf["Vercel Workflow<br/>workflows/stages.ts"]
    subgraph sbx["Vercel Sandbox microVM"]
      fw{{"Egress firewall<br/>(network policy)"}}
      compute["Rhino Compute<br/>localhost:5000"]
    end
  end
  subgraph local["Your machine (docker compose)"]
    ts["Tailscale Funnel<br/>public HTTPS"]
    kc["Keycloak<br/>realm rhino"]
    prov["Mock script provider"]
    pg[("Postgres")]
  end
  cb["Callback receiver<br/>CALLBACK_URL"]

  client -- "JWT from Keycloak" --> api
  api -- "fetch JWKS" --> ts --> kc
  api -- "access check (caller JWT)" --> ts
  ts --> prov
  api -- "SQL" --> pg
  api -- "start()" --> wf
  api -- "SDK: create, run, snapshot" --> sbx
  wf -- "SDK" --> sbx
  fw -- "JWT added by firewall" --> ts
  fw -- "secret added by firewall" --> cb
```

### 2. Stage pipeline and network policies

Each stage boots from the previous snapshot with only the network access it needs. Solve sandboxes are throwaway and never change the image.

```mermaid
flowchart LR
  img["Container image<br/>rhino-base:noble"]
  s1["base-v1<br/>Compute, Yak, scripts,<br/>gh-plugins, solver user"]
  s2["s2-ScriptId<br/>definition + plugin list"]
  s3["s3-ScriptId-hash<br/>plugins installed + /io"]
  run["run-uuid / batch-id<br/>throwaway, persistent: false"]

  img -- "Stage 1<br/>allow: .NET, NuGet, McNeel, Ubuntu mirror" --> s1
  s1 -- "Stage 2<br/>allow: provider (JWT brokered), DOWNLOAD_HOST" --> s2
  s2 -- "Stage 3<br/>allow: Yak hosts, SOLVE_ALLOW_HOSTS" --> s3
  s3 -- "Stage 4<br/>SOLVE_ALLOW_HOSTS or deny-all" --> run
  run -. "Stage 5 (batches only)<br/>allow: callback host (secret brokered)" .-> cbk(["Callback sent"])

  s1 -. "snapshot" .- snap1[("S1, never expires")]
  s2 -. "snapshot" .- snap2[("S2")]
  s3 -. "snapshot" .- snap3[("S3")]
```

### 3. Swimlane: downloading a script (stage 2)

`POST /scripts`. The caller's JWT is added by the firewall on its way to the provider, so it never enters the VM.

```mermaid
sequenceDiagram
  autonumber
  actor C as Client
  participant API as Hono API
  participant P as Script provider
  participant DB as Postgres
  box Vercel Sandbox s2-ScriptId
    participant FW as Firewall
    participant VM as fetch-definition / gh-plugins
  end

  C->>API: POST /scripts { ScriptId } + JWT
  API->>API: verify JWT against Keycloak JWKS
  API->>P: GET /scripts/:id (caller JWT) as access check
  P-->>API: 200 { url } (discarded)
  API->>DB: already built?
  alt row exists and no ?force
    API-->>C: 200 cached plugins
  else build
    API->>FW: create from S1 with policy: provider + JWT, DOWNLOAD_HOST
    API->>VM: run /opt/scripts/fetch-definition (root)
    VM->>FW: GET provider /scripts/:id (no token)
    FW->>P: same request + Authorization: Bearer JWT
    P-->>VM: { url } signed, 5 min
    VM->>P: GET signed url
    P-->>VM: .gh bytes
    VM-->>API: { path, bytes, sha256 }
    API->>VM: gh-plugins path
    VM-->>API: [{ name, version, author, id }]
    API->>FW: stop, which saves snapshot S2
    API->>DB: upsert scripts row
    API-->>C: 201 { plugins }
  end
```

### 4. Swimlane: plugins and inputs (stage 3)

`POST /scripts/:id/plugins`. Installs Yak packages, then starts Compute once to record the definition's inputs so later payloads can be checked without booting a VM.

```mermaid
sequenceDiagram
  autonumber
  actor C as Client
  participant API as Hono API
  participant P as Script provider
  participant DB as Postgres
  box Vercel Sandbox s3-ScriptId-hash
    participant ROOT as root
    participant SOL as solver user
  end

  C->>API: POST /scripts/:id/plugins { packages }
  API->>API: check names/versions match ^[\w.-]+$
  API->>P: access check (caller JWT)
  API->>DB: script downloaded? image already built?
  API->>ROOT: create from S2, policy: Yak hosts + SOLVE_ALLOW_HOSTS
  loop each package
    API->>SOL: yak install name version
  end
  API->>ROOT: write /etc/rhino-compute/environment (token, key)
  API->>SOL: run-compute.sh, then wait-healthy.sh
  API->>SOL: compute-io.sh definition
  SOL-->>API: /io JSON (inputs)
  API->>ROOT: stop Compute, delete env file
  API->>ROOT: stop, which saves snapshot S3
  API->>DB: insert images { key, packages, io }
  API-->>C: 201 { imageKey, io }
```

### 5. Swimlane: a single solve

`POST /solve` runs inside the request. Billing timestamps are recorded by the API, outside the VM.

```mermaid
sequenceDiagram
  autonumber
  actor C as Client
  participant API as Hono API
  participant DB as Postgres
  box Throwaway sandbox run-uuid
    participant ROOT as root
    participant SOL as solver (Compute)
  end

  C->>API: POST /solve { imageKey, payload }
  API->>DB: load image io
  API->>API: access check, validate payload against io
  API->>DB: insert runs (running)
  API->>ROOT: create from S3, policy: SOLVE_ALLOW_HOSTS or deny-all
  API->>ROOT: write env file (root:solver 0640)
  API->>SOL: start Compute, wait for health
  API->>SOL: write ~/run/0.json
  API->>SOL: solve-one.sh, POST localhost:5000/grasshopper
  SOL-->>API: duration ms + result JSON
  API->>ROOT: stop Compute, stop sandbox (discarded)
  API->>DB: runs: completed, compute start/end
  API-->>C: { runId, durationMs, result }
```

### 6. Swimlane: a batch with multisolve and callback

The workflow keeps running after the request returns: it waits for the batch, switches the network policy to callback-only, and sends the callback from the VM.

```mermaid
sequenceDiagram
  autonumber
  actor C as Client
  participant API as Hono API
  participant DB as Postgres
  participant WF as Workflow (multisolve)
  box Throwaway sandbox batch-id
    participant FW as Firewall
    participant SOL as solver (Compute)
  end
  participant R as Callback receiver

  C->>API: POST /batches { imageKey }
  API->>DB: insert batch (open)
  loop up to 500 payloads
    C->>API: POST /batches/:id/payloads { payload }
    API->>API: validate against io
    API->>DB: insert batch_payloads
  end
  C->>API: POST /batches/:id/multisolve
  API->>DB: lock batch (open to running), insert runs
  API->>WF: start(multisolve, runId, batchId)
  API-->>C: 202 { runId }

  WF->>SOL: bootBatch: create from S3, start Compute, write payloads
  WF->>SOL: multisolve.sh (detached)
  loop every 15s
    WF->>SOL: command finished?
  end
  WF->>SOL: collect results/N.json + N.status
  WF->>DB: payload results, run end time, batch status
  WF->>FW: updateNetworkPolicy: callback host + secret
  SOL->>FW: curl POST summary (X-Delivery-Id = batchId)
  FW->>R: same + Authorization: Bearer secret
  R-->>SOL: 2xx
  WF->>DB: batches.callback = delivered
  WF->>SOL: stop sandbox

  C->>API: GET /batches/:id, GET /batches/:id/results/:n
  API->>DB: read
  API-->>C: statuses and results
```

### 7. Swimlane: building the base image (stage 1)

```mermaid
sequenceDiagram
  autonumber
  actor A as Admin
  participant API as Hono API
  participant DB as Postgres
  participant WF as Workflow (baseBuild)
  box Sandbox base-v1
    participant ROOT as root
  end

  A->>API: POST /images/base
  API->>DB: insert runs (base, running)
  API->>WF: start(baseBuild, runId)
  API-->>A: 202 { runId }
  WF->>ROOT: create from rhino-base:noble, policy: install hosts
  WF->>ROOT: upload vm/ files, create solver user
  WF->>ROOT: install.sh (detached): .NET, rhino-compute, yak-cli, scripts, gh-plugins + self-test
  loop every 15s
    WF->>ROOT: finished?
  end
  alt exit 0
    WF->>ROOT: stop, which saves snapshot S1
    WF->>DB: runs: completed
  else failure
    WF->>ROOT: delete sandbox
    WF->>DB: runs: failed + stderr
  end
  A->>API: GET /runs/:id
```

### 8. State: batches, payloads and runs

```mermaid
stateDiagram-v2
  direction LR
  state "Batch" as B {
    [*] --> open: POST /batches
    open --> open: POST payloads
    open --> running: POST multisolve
    running --> completed: all payloads ok
    running --> completed_with_errors: some failed
    running --> failed: workflow error
  }
  state "Payload" as P {
    [*] --> pending
    pending --> succeeded
    pending --> failed_p: Compute error
    state "failed" as failed_p
  }
  state "Run (billing)" as R {
    [*] --> run_running
    state "running" as run_running
    run_running --> run_completed: compute_ended_at set
    run_running --> run_failed
    state "completed" as run_completed
    state "failed" as run_failed
  }
```

### 9. UML: code modules

```mermaid
classDiagram
  direction LR
  class index_ts {
    <<Hono app>>
    jwk() middleware
    POST /images/base
    POST /scripts
    POST /scripts/:id/plugins
    POST /solve
    POST /batches, /payloads, /multisolve
    GET /batches/:id, /results/:n, /runs/:id
    -checkAccess(jwt, scriptId)
    -validate(io, payload)
  }
  class sandbox_ts {
    +startBase()
    +commandStatus(name, cmdId)
    +finishStage(name, ok)
    +buildScript(scriptId, jwt)
    +buildImage(scriptId, path, pkgs)
    +solveOnce(imageKey, path, payload)
    +startBatch(name, imageKey, path, payloads)
    +collectBatch(name, ns)
    +sendCallback(name, deliveryId, summary)
    +startCompute(box)
    +stopCompute(box)
    -createStage() / withStage() / createRun()
  }
  class policy_ts {
    <<pure, tested>>
    +names.base / script / image
    +basePolicy()
    +scriptPolicy(url, hosts, jwt)
    +pluginsPolicy(hosts)
    +solvePolicy(hosts)
    +callbackPolicy(url, secret)
    +validatePayload(io, payload)
  }
  class stages_ts {
    <<workflows>>
    +baseBuild(runId)
    +multisolve(runId, batchId)
    -steps: startBase, checkCommand, bootBatch, collect, callback, fail
  }
  class db_ts {
    +sql
  }
  class vm_assets_gen_ts {
    <<generated>>
    +vmAssets: path to base64
  }
  class provider_index_ts {
    <<separate service>>
    GET /scripts/:id
  }
  index_ts --> sandbox_ts
  index_ts --> policy_ts
  index_ts --> db_ts
  index_ts --> stages_ts : start()
  stages_ts --> sandbox_ts
  stages_ts --> db_ts
  sandbox_ts --> policy_ts
  sandbox_ts --> vm_assets_gen_ts
  index_ts ..> provider_index_ts : HTTP access check
```

### 10. Database (ER)

```mermaid
erDiagram
  scripts ||--o{ images : "built from"
  images ||--o{ batches : "solved by"
  runs |o--o| batches : "billed as"
  batches ||--|{ batch_payloads : contains

  scripts {
    uuid script_id PK
    text path
    int bytes
    text sha256
    jsonb plugins
  }
  images {
    text key PK
    uuid script_id FK
    jsonb packages
    jsonb io
  }
  runs {
    text id PK
    text workflow_run_id
    text sub
    text kind
    text image_key
    int vcpus
    timestamptz compute_started_at
    timestamptz compute_ended_at
    text status
  }
  batches {
    uuid id PK
    text sub
    text image_key FK
    text status
    text run_id FK
    jsonb callback
  }
  batch_payloads {
    uuid batch_id PK
    int n PK
    jsonb payload
    text status
    jsonb result
    int duration_ms
  }
```

### 11. Inside a solve sandbox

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
      run["/home/solver/run/<br/>payloads, results (0700)"]
      comp["Rhino Compute process<br/>localhost:5000"]
    end
  end
  comp -- "reads token + key" --> envf
  comp -- "reads" --> defs
  comp -- "reads/writes" --> run
  scripts -- "solve-one.sh, multisolve.sh" --> comp
  vm -. "egress only via network policy" .-> net(("SOLVE_ALLOW_HOSTS<br/>or none"))
```

### 12. Local dev stack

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
    pg[("postgres :5432<br/>dbs: app, keycloak")]
  end
  dev["npm run dev<br/>Hono on :3000"]

  sbx -- "https://TS_HOST" --> ts
  vapi -- "https://TS_HOST:8443 (JWKS)" --> ts
  ts -- ":443" --> prov
  ts -- ":8443" --> kc
  prov -- "JWKS (internal)" --> kc
  kc --> pg
  dev -- "localhost" --> pg
  dev -- "JWKS" --> ts
```

## Checks

- `npm test` covers policy builders, payload validation, and provider link signing.
- `npm run typecheck`
- `gh-plugins --self-test` runs at the end of stage 1. Locally: `dotnet build vm/gh-plugins -p:GhIoPath="C:\Program Files\Rhino 8\Plug-ins\Grasshopper\GH_IO.dll"`.

## What's been run, and what hasn't

**Run locally:**
- Keycloak tokens, and the mock provider's token check, signed link, download, tampering and 404 cases
- The API's auth, input validation, provider access checks, and not-found responses
- `gh-plugins` on real Rhino 8 `.gh` files
- The Nitro build

**Not run yet:** anything inside a Vercel Sandbox. That needs `vercel link`, the custom image, and a real fetch script. The open questions for that first run are in PLAN.md section 9.
