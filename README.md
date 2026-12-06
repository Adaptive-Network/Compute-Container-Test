# Compute-Container-Test

Run Rhino Compute (Grasshopper) on demand, one isolated microVM per solve, on Vercel Sandbox, orchestrated by Vercel Workflows.

- **Setting it up or running it?** Follow [INSTRUCTIONS.md](INSTRUCTIONS.md).
- **Design detail and open questions:** [PLAN.md](PLAN.md)
- **API reference:** [openapi.json](openapi.json) (import into Postman), [api.http](api.http) (VS Code REST Client)

## Intent

Four problems drive the design:

| Goal | How it's met |
|---|---|
| **Minimise Rhino Compute uptime** | There's no always-on Compute server. Each solve boots a fresh sandbox from a prebuilt snapshot, starts Compute, solves, and is discarded, so Compute only runs for the length of one solve. Everything slow (installing .NET, rhino-compute, Yak, the definition, plugins) happens once, ahead of time, in the snapshot chain. Workflows suspend while they wait, so waiting costs nothing either. Every solve reports `sandboxBootMs`, `rhinoStartupMs`, `solveMs` and a Compute uptime window, so you can see where the time goes before deciding whether to keep anything warm. |
| **Isolate Rhino Compute** | Every solve gets its own Firecracker microVM, with one caller per VM. Compute is never exposed: no ports are opened, and it's only called on `localhost` inside its VM. The solve runs as an unprivileged `solver` user, because definitions can contain C# or Python. Each sandbox is created with its network policy already set: solves are deny-all except Rhino licensing (`cloudzoo.rhino3d.com`). Secrets stay outside the VM where possible: no caller token or storage key ever enters a VM (the API copies each definition in from Garage while the sandbox has no network at all), and the billing token is written at boot, never baked into a snapshot. |
| **Distribute solves** | Each solve is an independent durable workflow plus sandbox, so many run in parallel and survive restarts. The API is stateless (no database), so it scales horizontally. Batches fan out N payloads as N solves under a concurrency limit. Results are pulled out of each sandbox when it finishes, and progress streams as events and logs. |
| **Isolate plugins** | Plugins are installed into a **template** snapshot keyed by script and plugin set: `s3-{base}-{ScriptId}-{hash of packages}`. Different scripts, plugin sets or plugin versions never share a process or a filesystem. The plugins a definition needs are read from the `.gh` file itself (`gh-plugins`). Yak's hosts are only reachable while a template is being built; solves can't install anything. |

## Architecture

```mermaid
flowchart LR
  browser["Browser<br/>web/app"]
  subgraph ui["Nuxt UI server (web/server)"]
    uisrv["Routes, batch pump"]
    pg[("Postgres<br/>script files, scripts, templates,<br/>runs, batches, timings")]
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
  garage[("Garage (S3)<br/>uploaded .gh/.ghx")]

  browser -- "JWT" --> uisrv
  uisrv -- "SQL (Drizzle)" --> pg
  uisrv -- "same JWT; start, status, SSE" --> api
  api -- "start(), getRun()" --> wf
  wf -- "SDK: create, run, read logs, snapshot" --> sbx
  api -- "JWKS" --> kc
  api -- "access check" --> prov
  uisrv -- "upload (ui key)" --> garage
  wf -- "read definition (reader key),<br/>write into stage 2 sandbox" --> garage
  prov -- "exists?" --> garage
```

| Component | Role |
|---|---|
| **Hono API** (`src/`) | Stateless. Starts a workflow for every operation and returns its `runId`; reads runs back; streams their events as SSE. Checks every caller's JWT and their access to the script with the provider. |
| **Workflows** (`workflows/stages.ts`) | `baseBuild`, `scriptBuild`, `imageBuild`, `scriptPipeline` (all three for an upload, skipping the base if it exists), `solve`. They drive sandboxes through the SDK from outside the VM, so the VM never calls back in. |
| **Sandboxes** | A persistent sandbox per build stage (its snapshot is the stage's output), and a throwaway one per solve. |
| **Web UI** (`web/`) | Owns all state in Postgres via Drizzle: uploaded script files (unique names), scripts, templates, runs, timings and batches. Takes drag-and-drop uploads into Garage and starts their pipeline. Runs the batch pump. Passes the user's token through to the API. |
| **Keycloak, Garage, mock provider, Tailscale** (`docker-compose.yml`) | Local stand-ins for the identity provider, script storage and the script provider; Keycloak and the provider are published to the API through Tailscale Funnel. |

### Templates: a chain of snapshots

Each stage boots from the previous stage's snapshot, under only the network access it needs. All names include `BASE_VERSION`, so bumping it rebuilds everything downstream on the new base.

```mermaid
flowchart LR
  img["Container image<br/>rhino-base:noble"]
  s1["base-{v}<br/>Compute, Yak, scripts,<br/>gh-plugins, solver user"]
  s2["s2-{v}-ScriptId<br/>definition"]
  s3["s3-{v}-ScriptId-hash<br/>plugins installed<br/>(the template)"]
  run["run-{runId}<br/>throwaway, persistent: false"]

  img -- "Stage 1<br/>allow: .NET, NuGet, McNeel, Ubuntu mirror" --> s1
  s1 -- "Stage 2<br/>deny-all: the API copies the<br/>definition in from Garage" --> s2
  s2 -- "Stage 3<br/>allow: Yak hosts" --> s3
  s3 -- "Solve<br/>SOLVE_ALLOW_HOSTS (cloudzoo) or deny-all" --> run
```

### A solve

The workflow drives Compute from outside the VM. Between polls it sleeps, so a long solve holds no request open and has no timeout except the sandbox's.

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
  WF->>ROOT: create from template, policy: SOLVE_ALLOW_HOSTS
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

Payloads are Compute's own `{ "values": [...] }` format, passed through unchanged; the VM only adds the definition (`algo`). Nothing is validated before the solve: Compute reports bad inputs in the result.

More diagrams (the script download, batches, the UI database, inside a solve sandbox, the local stack) are in the [PLAN.md appendix](PLAN.md#appendix-diagrams).

## API

Every route except `/healthz` needs a Keycloak JWT. Every operation returns a `runId` straight away; the API keeps nothing, so callers store the IDs.

| Method | Path | What |
|---|---|---|
| POST | `/images/base` | Build the base snapshot → `{ runId }` |
| POST | `/scripts/:ScriptId/pipeline` | **Upload pipeline**: base (if missing) → script → template with the plugins it uses, in one run → `{ runId }` (outcome: bytes, sha256, plugins, imageKey, packages) |
| POST | `/scripts` `{ ScriptId }` | Copy a definition from Garage into a snapshot → `{ runId }` (outcome: bytes, sha256, plugins) |
| POST | `/scripts/:ScriptId/plugins` `{ packages }` | Build a template → `{ imageKey, runId }` |
| POST | `/solves?imageKey=…` | **Start** a solve; the body is the raw Compute payload → `{ runId }` |
| GET | `/solves/:runId` | **Status** |
| GET | `/solves/:runId/result` | **Result:** `202` while running, then `{ status, result \| error, timings, computeStartedAt, computeEndedAt }` |
| GET | `/runs/:runId` | Any run's status, plus its outcome once completed |
| GET | `/runs/:runId/events` | Live events and logs (SSE); resume with `Last-Event-ID` |
| DELETE | `/runs/:runId` | Cancel |

**Events:** `SandboxReady`, `RhinoStarting`, `RhinoReady`, `SolveStarted` (script starting), `SolveFinished` (script finished), `SolveFailed`, stage events, and `Log` lines from installs, Yak and Compute. Timestamps are taken outside the VM. Types are in `src/events.ts`.

## Repo layout

```
src/                     Hono API (stateless)
  index.ts               routes, JWT check, provider access checks, SSE
  sandbox.ts             stage operations: create, run commands, read logs, Compute lifecycle
  garage.ts              reads uploaded definitions from Garage (S3)
  policy.ts              sandbox names and network policies (pure, unit tested)
  names.ts               run sandbox name (no Node imports: used inside workflow bodies)
  events.ts              event and outcome types, shared with web/
workflows/stages.ts      baseBuild, scriptBuild, imageBuild, scriptPipeline (upload: all three), solve
vm/                      installed into the base snapshot (stage 1)
  install.sh             .NET, rhino-compute, yak-cli, scripts, gh-plugins
  run-compute.sh         starts rhino-compute as `solver`
  wait-healthy.sh        waits for Compute's health check
  solve-one.sh           one solve: raw payload + algo → /grasshopper
  gh-plugins/            C# tool that lists the plugins a .gh/.ghx needs
image/Dockerfile         sandbox base image (ubuntu:noble)
scripts/embed-vm.mjs     bundles vm/ into the API so it can upload the files into sandboxes
web/                     Nuxt UI
  app/                   pages and components (Pipeline with uploads, Solve, Batches, Runs)
  server/api/            routes the browser calls; they call the Hono API
  server/db/             Drizzle schema and migrations (the only database)
  server/utils/runs.ts   storing outcomes, the batch pump
  server/utils/garage.ts writes uploads to Garage
provider/                mock script provider (access check: JWT + script exists in Garage), its own image
garage/                  Garage config and one-time bootstrap (bucket, ui and reader keys)
keycloak/                realm, API client (rhino-api), UI client (rhino-web), test user
postgres/init.sql        creates the keycloak and app databases
tailscale/serve.json     Funnel config: provider on 443, Keycloak on 8443
docker-compose.yml       Postgres, Keycloak, Garage, provider, Tailscale sidecar
openapi.json, api.http   API spec and request collection
INSTRUCTIONS.md          setup and day-to-day steps
PLAN.md                  design detail, checklist for the first real run, diagrams
```

## Requirements

**Tools**

| Tool | Version | For |
|---|---|---|
| Node.js | 24 | API, UI, provider (runs `.ts` directly) |
| pnpm | 10.28 (pinned; `corepack enable`) | Installing and scripts |
| Docker + Compose v2 | recent | Local stack |
| Vercel CLI | recent | `vercel link`, `vercel env pull`, pushing the sandbox image (`vercel vcr`) |
| Git | any | |
| .NET SDK 10 + Rhino 8 | optional | Building `vm/gh-plugins` locally (it's built inside the base snapshot anyway) |

**Accounts and services**

| What | Why |
|---|---|
| **Vercel** project with Sandbox and Workflow | Runs the API, the workflows and the sandboxes. Every sandbox here uses 1 vCPU (`VCPUS` in `src/sandbox.ts`). Hobby allows 45-minute sandboxes; Pro allows 24 hours. |
| **Rhino Core-Hour Billing token** | Licenses Rhino in each solve sandbox ([McNeel's guide](https://developer.rhino3d.com/guides/compute/core-hour-billing/)) |
| **Tailscale** account with Funnel | Public HTTPS URLs so the API on Vercel can reach the local provider and Keycloak |
| **Garage** (runs in the stack) | Stores uploaded scripts; the UI writes them, the API copies them into sandboxes |
| An identity provider | Keycloak runs locally in the stack; the API only needs `JWT_JWKS_URL`, `JWT_ISSUER` and `JWT_AUDIENCE`, so another OIDC provider is a config change |
| A script provider | The mock in `provider/` stands in for the real one (says whether a caller may use a `ScriptId`) |

## Status

**Verified:** the API on the local workflow backend (auth, workflows, SSE events, outcomes); the UI server against Postgres and the API (pipeline, solves, ownership, the batch pump); `gh-plugins` on real Rhino 8 files; and real runs of Compute in sandboxes (licensing via `cloudzoo.rhino3d.com`, the `RhinoComputeKey` header, `/grasshopper`).

**Still open:** exact host allow-lists, `yak install` syntax on Linux, and other items in the [PLAN.md checklist](PLAN.md#9-to-verify-on-the-first-real-run). Known limits are in [PLAN.md section 10](PLAN.md#10-known-limits-and-later-upgrades).

## License

[PolyForm Noncommercial 1.0.0](LICENSE): free for noncommercial use (personal, research, education, charities, government). Commercial use needs separate permission from the copyright holder.
