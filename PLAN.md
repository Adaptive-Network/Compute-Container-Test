# Rhino Compute on Vercel Sandbox — Prototype Plan

A stateless Hono API on Vercel that builds Rhino Compute templates in Vercel Sandbox microVMs as a chain of snapshots, then solves Grasshopper definitions in a fresh sandbox booted from a template for every solve. A Nuxt UI (`web/`) owns all state in Postgres: scripts, templates, runs, timings and batches. Every stage runs under its own network policy. Rhino setup follows the [Rhino Compute Linux guide](https://developer.rhino3d.com/guides/compute/compute-linux-getting-started/).

## 1. Architecture

```
Browser ──JWT──▶ Nuxt UI server (web/server) ──▶ Postgres (scripts, templates, runs, batches, timings)
                     │ same JWT
                     ▼
                 Hono API (stateless) ──start()──▶ Vercel Workflow ──SDK──▶ Vercel Sandbox (Firecracker VM)
                                                                             ubuntu:noble + rhino-compute
```

- **Hono** with Vercel's zero-config detection: `src/index.ts` exports the app.
- **Sandbox base image:** `ubuntu:noble` (Ubuntu 24.04, one of the two distros the guide tested). If Sandbox won't accept the public image, push a one-line `FROM ubuntu:noble` to Vercel Container Registry.
- **Sandbox size:** 4 vCPU / 8 GB, matching the guide's suggested sizing.
- **Compute is never exposed publicly.** No ports are opened. Every Compute call is `curl` inside the VM to `localhost:5000`.
- **The network policy can only be changed from outside the VM,** by Hono or a workflow calling the SDK. Every sandbox is **created with its stage's policy already set** (`networkPolicy` passed to `create`), so it never boots with open internet.
- **Every operation is a Vercel Workflow** (base, script, plugins, solve) and returns a `runId` straight away, so nothing is limited by the function time limit. While a workflow waits it is suspended and uses no compute.
- **The API stores nothing.** Progress lives in the workflow run, templates live in sandbox snapshots (a stage "exists" if its sandbox has a snapshot), and callers keep the IDs they get back. Postgres moved to the UI.
- **Events and logs** are written to each run's workflow stream and served as SSE at `GET /runs/:runId/events` (resumable with `Last-Event-ID`). Stream writes don't count toward the workflow's per-run event limit.

## 2. Authentication

- **Incoming requests:** every route checks a JWT from the identity provider with `hono/jwk`, using `JWT_JWKS_URL`. It also checks `exp`, `iss` (`JWT_ISSUER`) and `aud` (`JWT_AUDIENCE`).
- **Identity provider for the prototype:** Keycloak, run locally in Docker (see "Local dev stack" below). Hono only knows the three `JWT_*` env vars, so switching to Clerk, Auth0 or Cognito later is a config change.
- **`sub` from the verified token (`c.get('jwtPayload')`) is used for:**
  - **Access checks.** Snapshots are shared between users and keyed by `ScriptId`, so having a snapshot proves nothing about who may use it. Before any route boots or reuses a script's images (stage 2 reuse, stage 3, `/solves`), Hono asks the provider whether the caller can access that `ScriptId`. It does this by requesting the signed URL with the caller's JWT and throwing the URL away, or through a dedicated access-check endpoint if the provider adds one. 403 if denied.
  - Ownership of batches and runs, and billing attribution, in the **UI's** database (the UI server verifies the same JWT). The stateless API has no owner check on `runId`: run IDs are unguessable and act as the capability.
- **The Core-Hour billing token** (`CORE_HOUR_BILLING_TOKEN`): Rhino reads it as `RHINO_TOKEN` from `/etc/rhino-compute/environment`. It is not a header on outbound requests. It's written into each solve sandbox **at boot** and is never baked into a snapshot, so rotating the token never needs a rebuild.
- **`RHINO_COMPUTE_KEY`:** written into the same file at boot, and sent by the in-VM `curl` calls. Header name assumed to be `RhinoComputeKey` (verify).

## 3. Sandbox stages

Each stage gets a **persistent sandbox with a fixed name**, and the snapshot it saves on `stop()` is that stage's output. The next stage boots from it:

```ts
const prev = await Sandbox.get({ name: prevName, resume: false });
const box  = await Sandbox.create({
  name: nextName,
  source: { type: "snapshot", snapshotId: prev.currentSnapshotId! },
  networkPolicy: policyForStage,
  keepLastSnapshots: { count: 1 },
  resources: { vcpus: 4 },
});
// ...stage work...
await box.stop(); // persistent → auto-snapshot → box.currentSnapshotId
```

So the Sandbox SDK tracks snapshots for us, with no table. A stage "exists" if `Sandbox.get({ name })` doesn't return 404. Pass `?force=true` to rebuild.

| # | Stage | Sandbox name | Boots from | Network policy | Output |
|---|---|---|---|---|---|
| 1 | Install Compute + Yak | `base-v1` | `ubuntu:noble` | Install hosts only (hardcoded) | S1, `snapshotExpiration: 0` |
| 2 | Download script | `s2-{baseVersion}-{ScriptId}` | S1 | `SCRIPT_PROVIDER_URL` host (JWT added by brokering) + `DOWNLOAD_HOST` | S2 |
| 3 | Install plugins (the **template**) | `s3-{baseVersion}-{ScriptId}-{pluginsHash}` | S2 | Yak hosts | S3 = `imageKey` |
| 4 | Solve | `run-{runId}`, not persistent | S3 | `SOLVE_ALLOW_HOSTS` (empty = `deny-all`) | Workflow outcome (result + timings) |

`pluginsHash` = the first 12 hex characters of sha256 of the sorted list of `name@version` entries. Names stay within the 128-character limit and the allowed characters `[a-zA-Z0-9_-]`.

### Stage 1: base (`vm/install.sh`, run as a workflow)

1. Switch apt sources to an **https** Ubuntu mirror. Domain rules work by reading the hostname from the TLS handshake (SNI), so plain-http apt traffic is blocked.
2. `dotnet-install.sh --version 10.0.102 --install-dir /usr/share/dotnet`.
3. Add the McNeel apt key and repo (`mcneel-packages.s3.amazonaws.com`), then `apt install -y rhino-compute yak-cli`.
4. Create the unprivileged `solver` user with `sandbox.createUser("solver")`. It's stored in the snapshot, and every solve runs as this user (see stage 4).
5. Create `/opt/definitions` (owned by root, `0755`).
6. Build the plugin parser (see section 3a) with `dotnet publish` from source uploaded from `vm/gh-plugins/`, and install it at `/opt/scripts/gh-plugins`. It references the `GH_IO.dll` that ships with `rhino-compute`, so no NuGet download is needed.
7. Install the fetch script at `/opt/scripts/fetch-definition` (owned by root, `0755`, so `solver` can't change it). The repo's copy is uploaded only here, so every sandbox built from S1 has the same script. Changing it (or anything in `vm/`) means bumping `BASE_VERSION` and rebuilding. Stage 2 and 3 names include the base version, so after a bump every script and template is rebuilt on the new base automatically; `?force=true` is only for rebuilding on the same base.
8. `stop()` saves S1.

Hosts allowed: the .NET install hosts, `mcneel-packages.s3.amazonaws.com`, and the https Ubuntu mirror. Confirm the exact list by running once and reading the failures.

### Stage 2: script download (sandbox created in the request, then a workflow)

Request: `{ "ScriptId": "<guid>" }`. Checked against a GUID regex, 400 if it fails.

1. Policy:
   ```ts
   { allow: {
       [new URL(SCRIPT_PROVIDER_URL).host]: [{ transform: [{ headers: { Authorization: `Bearer ${callerJwt}` } }] }],
       ...Object.fromEntries(DOWNLOAD_HOST.split(",").map(h => [h.trim(), []])),
   } }
   ```
   The caller's JWT is added by the firewall and **never enters the VM**. The route creates the sandbox with this policy inside the request, then starts the `scriptBuild` workflow with only the sandbox name, so the JWT is never saved in workflow history. After the download the workflow switches the policy to `deny-all`.
2. Run `/opt/scripts/fetch-definition` (installed in stage 1) with env vars `SCRIPT_ID`, `PROVIDER_URL`, `DOWNLOAD_HOST`, `DEST=/opt/definitions/{ScriptId}.gh` (owned by root, `0644`: the solver can read it but not change it).
3. The script (**you write it; the repo ships a stub that exits 1**):
   - calls the provider (unauthenticated from the script's side; the firewall adds the JWT) and gets back a signed URL,
   - checks the signed URL's host against `DOWNLOAD_HOST`, with a clear error if it doesn't match,
   - downloads with a size cap and timeout, checks it's a `.gh`/`.ghx`, and moves it into `DEST`,
   - prints `{ bytes, sha256 }` on stdout. It never logs the signed URL.
4. Run `/opt/scripts/gh-plugins /opt/definitions/{ScriptId}.gh`, which needs no network, so the caller knows which plugins to send to stage 3.
5. `stop()` saves S2.

Stage 2 response: `202 { ScriptId, runId }`. The workflow outcome (`GET /runs/:runId`) is `{ status, ScriptId, path, bytes, sha256, plugins: [{ name, version, author, id }] }`.

Open question: does the provider accept the IdP token's `aud` as-is, or does it need token exchange first?

### Stage 3: plugins → template (workflow)

Request: `{ "packages": [{ "name", "version" }] }`. An empty list is allowed. Names and versions must match `^[\w.-]+$`. Returns `202 { imageKey, runId }`; the imageKey is known up front.

1. Policy: the Yak hosts only. Compute doesn't run in this stage any more.
2. One workflow step per package: `yak install name version` as `solver`, its output streamed as `Log` events. Caveat from the guide: only `-any` packages with Grasshopper add-ons load. Third-party plugins "will not work at this time".
3. `stop()` saves S3, the template.

**No `/io` capture.** The definition's inputs aren't read before a solve. Payloads go to Compute unchecked and Compute reports bad inputs in the result.

### Stage 4: solve (workflow)

- `POST /solves?imageKey=…` with the **raw Compute payload as the body**. The API never parses it; `vm/solve-one.sh` only adds `algo` (the definition, base64) and `pointer` with `jq`.
- Boots `run-{runId}` from S3 with `persistent: false`, so a run never changes the template. **One solve per VM, always.**
- **Runs as the unprivileged `solver` user.** Compute and `solve-one` run as `solver` (`sandbox.asUser("solver")`). Grasshopper definitions can contain C# or Python script components, which is arbitrary code, so the solve is limited to what `solver` can touch:
  - payloads and results go in `/home/solver/run/` (`0700`),
  - the script is read-only at `/opt/definitions/{ScriptId}.gh`,
  - it has no sudo and no write access to the rest of the system.
- **What the `solver` user doesn't protect:** the network policy covers the whole VM. And `RHINO_TOKEN` is in Compute's environment, so script code running inside Compute can read it.
- Policy: `SOLVE_ALLOW_HOSTS`, or `deny-all` when it's empty. `cloudzoo.rhino3d.com` is the licensing host (verified). The VM never calls the API: events come from the workflow, outside.
- **Steps and events:**
  1. Create the sandbox → `SandboxReady`
  2. Write `/etc/rhino-compute/environment`, start `run-compute.sh`, run `wait-healthy.sh` → `RhinoStarting`, Compute's startup log, `RhinoReady` (with `startupMs`)
  3. Write the payload, start `solve-one.sh` **detached** → `SolveStarted` ("script starting")
  4. Poll the command every 2 s, backing off to 15 s, forwarding new lines of `compute.log` as `Log` events. The workflow sleeps between polls, so a long solve holds no request open and has no timeout except the sandbox's (`SOLVE_TIMEOUT_MIN`).
  5. Read `out.json`, stop Compute → `SolveFinished` ("script finished") or `SolveFailed`
  6. Stop the sandbox, close the stream.
- **Outcome** (`GET /solves/:runId/result`): `{ status, result | error, timings: { sandboxBootMs, rhinoStartupMs, solveMs, totalMs }, computeStartedAt, computeEndedAt }`. `rhinoStartupMs` vs `solveMs` is the waiting-for-Rhino vs solving split (the first solve in a sandbox also includes compute.geometry's ~10 s load, see section 9); the compute window is the billing figure, recorded outside the VM.

## 3a. Plugin extraction (`vm/gh-plugins/`)

A small C# console app (`net10.0`, one `Program.cs`) that lists the plugins a definition needs.

- **Input:** a path to a `.gh` (binary, compressed) or `.ghx` (XML) file. `GH_IO`'s `GH_Archive.ReadFromFile` reads both.
- **Logic:** walk `Definition → GHALibraries → Library` chunks and read `Name`, `Version`, `Author` and `Id` from each (chunk names to verify against a real file).
- **Output** on stdout: `[{ "name", "version", "author", "id" }]`. Exit code 1 if the file can't be read.
- **Built and installed in stage 1,** and run in stage 2.
- **Check:** `vm/gh-plugins/fixtures/` holds one known `.ghx` with one plugin, and `gh-plugins --self-test` asserts the parser extracts it.
- **Library names aren't Yak package names.** A library's name doesn't always match its Yak package name or version. For now the caller maps them when calling stage 3. A later upgrade: `yak search` to suggest matches.

## 4. Batches (in the UI)

The API has no batches. In the UI a batch is a list of payloads in Postgres (`batches`, `batch_payloads`), each solved with its own `POST /solves`, at most `concurrency` at a time (1–20). Starting a batch locks it and starts the first solves; every `GET /api/batches/:id` stores finished solves and starts the next ones (`pumpBatch`, with `FOR UPDATE SKIP LOCKED` so concurrent polls can't double-start a payload). A failing payload is marked failed and the batch continues; the batch ends `completed` or `completed_with_errors`. Limits: 500 payloads per batch, 5 MB per payload.

## 5. API

All routes need the JWT. Every operation is a workflow and returns `202` with a `runId`.

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/images/base` | — | `{ runId }` |
| POST | `/scripts` | `{ ScriptId }` | `{ ScriptId, runId }`, or `{ cached: true }` if S2 exists (`?force=true` rebuilds) |
| POST | `/scripts/:ScriptId/plugins` | `{ packages: [{ name, version }] }` | `{ imageKey, runId }`, or `{ imageKey, cached: true }` |
| POST | `/solves?imageKey=…` | raw Compute payload | `{ runId }` (start) |
| GET | `/solves/:runId` | — | status |
| GET | `/solves/:runId/result` | — | `202` while running, then the solve outcome |
| GET | `/runs/:runId` | — | any run's status, plus `outcome` once completed |
| GET | `/runs/:runId/events` | — | SSE: RunEvents (`src/events.ts`), then `end` |
| DELETE | `/runs/:runId` | — | cancel |

## 6. Database (web UI only)

The API has no database. The UI's server (`web/server/`) uses **Drizzle** (`drizzle-orm` on the `postgres` driver) with `DATABASE_URL`. The schema is `web/server/db/schema.ts`; `drizzle-kit generate` writes SQL migrations to `web/server/db/migrations` and `drizzle-kit migrate` applies them:

- `scripts`: stage 2 outcomes (bytes, sha256, plugins)
- `images`: templates (`key` = imageKey, packages)
- `runs`: one row per workflow run started from the UI, with `sub`, status, result, and the timings (`sandbox_boot_ms`, `rhino_startup_ms`, `solve_ms`, `total_ms`) and compute window used for analytics and billing
- `batches`, `batch_payloads`: see section 4

The UI server stores a run's outcome the first time it sees the run finished (`GET /runs/:runId` on the API).

### Local dev stack (`docker-compose.yml`)

| Service | Image | Port | Notes |
|---|---|---|---|
| `postgres` | `postgres:17` | 5432 | Databases `app` and `keycloak`, both created by an init script |
| `keycloak` | `quay.io/keycloak/keycloak` | 8080 | `start-dev --import-realm`, stores its data in the `keycloak` database. `KC_HOSTNAME=https://${TS_HOST}:8443`, `KC_PROXY_HEADERS=xforwarded`, `KC_HTTP_ENABLED=true` |
| `provider` | `node:24` running `provider/index.ts` | 8787 | Mock script provider (see below) |
| `tailscale` | `tailscale/tailscale` | — | Funnel sidecar: `TS_AUTHKEY`, `TS_HOSTNAME=rhino-dev`, and `TS_SERVE_CONFIG=/config/serve.json` |

`keycloak/realm.json` is imported on first start and sets up:
- realm **`rhino`**
- client **`rhino-api`**: confidential, with service accounts (client-credentials grant) and direct-access grants enabled, plus an audience mapper so tokens carry `aud: rhino-api`
- one test user, whose credentials live only in `realm.json` (test values only)

Getting a token for testing:

```bash
curl -s -X POST http://localhost:8080/realms/rhino/protocol/openid-connect/token   -d grant_type=password -d client_id=rhino-api -d client_secret=$KC_CLIENT_SECRET   -d username=$KC_TEST_USER -d password=$KC_TEST_PASSWORD | jq -r .access_token
```

Direct-access grants (the password grant above) are for local testing only. Real clients use the authorization-code flow or client credentials.

### Public URLs through Tailscale Funnel

Funnel gives each machine one public hostname (`rhino-dev.<tailnet>.ts.net`, called `TS_HOST` here) and lets it publish ports 443, 8443 and 10000. `tailscale/serve.json` publishes:

| Public URL | Goes to |
|---|---|
| `https://${TS_HOST}` (443) | `provider:8787` |
| `https://${TS_HOST}:8443` | `keycloak:8080` |

- **Both the sandbox and a deployed Hono can now reach both services:** the sandbox calls the provider, and Hono fetches Keycloak's JWKS.
- **The Keycloak issuer must be the public URL.** `KC_HOSTNAME` pins `iss` to `https://${TS_HOST}:8443/realms/rhino`, whether tokens are requested through localhost or through the Funnel. So `JWT_ISSUER` and `JWT_JWKS_URL` use the public URL everywhere.
- **The provider checks tokens against Keycloak's JWKS inside Docker** (`http://keycloak:8080/...`), and checks `iss` against the public URL.
- **One-time tailnet setup (yours):** turn on HTTPS certificates and MagicDNS, give the node the `funnel` attribute in the tailnet policy, and create an auth key and put it in `.env` as `TS_AUTHKEY`.
- **Limit:** the public URLs only work while your machine and the compose stack are running. That's fine for a prototype; host them properly before anyone else depends on them.

### Mock script provider (`provider/index.ts`)

A Hono app (`@hono/node-server`) with **one endpoint** that runs the full signed-URL flow:

`GET /scripts/:ScriptId`
- **Without `sig`:** requires a Keycloak JWT (checked with `hono/jwk`) and checks `ScriptId` is a GUID. If `provider/scripts/{ScriptId}.gh` exists, it returns `{ "url": "https://${TS_HOST}/scripts/{ScriptId}?exp=<unix+300>&sig=<HMAC-SHA256(PROVIDER_SIGNING_KEY, id.exp)>" }`, otherwise 404.
- **With `sig` and `exp`:** no JWT needed. It checks the HMAC with `timingSafeEqual` and that the link hasn't expired, then streams the file as `application/octet-stream`.
- **So for local runs,** `SCRIPT_PROVIDER_URL=https://${TS_HOST}` and `DOWNLOAD_HOST=${TS_HOST}`. The firewall adds the JWT to the download request too, since it's the same host, and the provider ignores it when `sig` is present.
- **The access check** (section 2) uses the same call without following the URL.
- **Check:** `provider/index.test.ts` (`node:test`) covers a valid signature, a tampered signature, and an expired link.

## 7. Environment variables

| Var | Used for |
|---|---|
| `JWT_JWKS_URL`, `JWT_ISSUER`, `JWT_AUDIENCE` | Checking the incoming JWT against the IdP. Locally: `http://localhost:8080/realms/rhino/protocol/openid-connect/certs`, `http://localhost:8080/realms/rhino`, `rhino-api` |
| `CORE_HOUR_BILLING_TOKEN` | Written as `RHINO_TOKEN` at Compute boot |
| `RHINO_COMPUTE_KEY` | Compute's API key (only used inside the VM) |
| `SCRIPT_PROVIDER_URL` | Provider API; its host is the brokered rule in stage 2 |
| `DOWNLOAD_HOST` | Signed-URL storage host(s), comma-separated. Locally: `${TS_HOST}` |
| `TS_AUTHKEY`, `TS_HOST` | Tailscale sidecar auth key and its public hostname (compose only) |
| `PROVIDER_SIGNING_KEY` | Mock provider's key for signing download links (compose only) |
| `SOLVE_ALLOW_HOSTS` | Hosts allowed while Compute runs (licensing); empty = `deny-all` |
| `SOLVE_TIMEOUT_MIN` | Lifetime of each solve sandbox (default 45) |
| `API_BASE`, `DATABASE_URL` | Web UI only: where the API is, and its Postgres |

Sandbox SDK auth uses the deployment's OIDC token on Vercel. Locally, `vercel link && vercel env pull`.

## 8. Repo layout

```
src/index.ts         Hono app, JWT middleware, routes, SSE (no database)
src/sandbox.ts       sh() helper, stage operations, log reading, Compute lifecycle
src/policy.ts        sandbox names + network policies (pure)
src/names.ts         run sandbox name (no Node imports: used inside workflow bodies)
src/events.ts        RunEvent and outcome types, shared with web/
src/policy.test.ts   node:test: names + policies
workflows/stages.ts  baseBuild, scriptBuild, imageBuild, solve
vm/install.sh        stage 1
vm/fetch-definition  installed in stage 1 at /opt/scripts/ (stub; you write the real one)
vm/run-compute.sh    compute start wrapper
vm/wait-healthy.sh   polls /healthcheck
vm/solve-one.sh      single solve (raw payload + algo)
vm/gh-plugins/       .gh/.ghx plugin parser (C#, built in stage 1)
web/                 Nuxt UI; web/server owns Postgres via Drizzle (server/db/schema.ts + migrations), batches, analytics
provider/index.ts    mock script provider (one endpoint)
provider/scripts/    .gh files served by the mock, named {ScriptId}.gh
tailscale/serve.json Funnel config
docker-compose.yml   postgres + keycloak + provider + tailscale
keycloak/realm.json  realm, clients, test user
postgres/init.sql    creates app (UI) + keycloak databases
.env.example
```

Dependencies: `hono`, `@vercel/sandbox`, `workflow`, `@hono/node-server` (mock provider). The UI adds `drizzle-orm` + `postgres`, `drizzle-kit` (dev) and `jose`.

## 9. To verify on the first real run

Not covered by the guide or the docs:

- [x] Licensing host: `cloudzoo.rhino3d.com` is the only host Rhino contacts (captured with tcpdump). With just that allowed, Compute licenses and serves. Without it, Grasshopper fails to load with `NotLicensedException`
- [ ] Exact host lists for stage 1 (.NET, https Ubuntu mirror) and stage 3 (Yak + package storage)
- [ ] The custom image `image/Dockerfile` (ubuntu:noble with ca-certificates, sudo, jq and https apt) pushed to Vercel Container Registry works as a sandbox image, including `createUser`
- [x] Health check is `/healthcheck`, and it needs the `RhinoComputeKey` header like every other route
- [x] `/healthcheck` passes as soon as rhino.compute listens. rhino.compute only starts a compute.geometry child (Rhino + Grasshopper, ~10 s to load) when the first proxied request arrives, so a solve's first `/grasshopper` call includes that load: `rhinoStartupMs` is rhino.compute's startup and `solveMs` includes the child's. (Compute is started without priming, by choice.)
- [x] `/io` takes `{ algo }` and returns `Inputs[]` with `Name`, `AtLeast`, `AtMost`, `ParamType`, `Default` (no longer used: inputs aren't read before a solve)
- [x] `/grasshopper` takes `{ algo, pointer: null, values }` and returns `values[]` in the same InnerTree format (checked: `Name="Jack"` gave `Text="Hello, Jack"`)
- [ ] Whether `pointer` can be a local file path (would avoid base64-encoding the definition on every solve)
- [ ] `yak install` version syntax on Linux
- [ ] Provider accepts the IdP token's `aud`, or token exchange is needed
- [ ] Allow-list supports wildcard domains (otherwise list exact hosts in `DOWNLOAD_HOST`)
- [x] Vercel Workflow integration with a Hono project (Nitro + `workflow/nitro`; built and run on the local workflow backend)
- [x] Polling a detached command and reading `compute.log` from a workflow step on a real sandbox (`getCommand` + `wait` with a timeout): Compute's log streamed as `Log` events, and a finished solve was collected with its result
- [ ] How Core-Hour billing applies on Linux (the billing docs only describe Windows Server)
- [x] `rhino-compute-start` runs as `solver`, reading `RHINO_TOKEN` from the env file (`root:solver 0640`). Versions installed: rhino3d 9.3, rhino-compute 9.0 WIP, yak-cli 0.15 WIP
- [ ] Where Yak installs plugins on Linux. If it's the installing user's home directory, stage 3 installs them as `solver` or into a system-wide location
- [x] `GHALibraries` chunk layout: checked on real Rhino 8 `.gh` files (`Definition > GHALibraries > Library { Name, Version, Author, Id }`)
- [ ] `GH_IO.dll` location in the `rhino-compute` package (stage 1 searches `/usr` and `/opt`). The parser also needs `System.Drawing.Common` from NuGet, so stage 1 allows `api.nuget.org`
- [ ] Tailscale Funnel on ports 443 and 8443 from the sidecar, and the Keycloak issuer staying on the public URL
- [ ] The cheapest way to ask the provider "can this caller access `ScriptId`?"

## 10. Known limits and later upgrades

- **Cold start on every solve** (boot plus Compute startup, now measured as `sandboxBootMs` + `rhinoStartupMs`). Upgrade: keep one sandbox per `imageKey` warm.
- **No owner check on `runId` in the API.** It has no database; run IDs are unguessable and act as the capability. The UI enforces ownership. Upgrade: record `sub` in a start hook's metadata and check it.
- **Batches only advance while someone polls** `GET /api/batches/:id` (the Batches tab does every 4 s). Upgrade: a cron or queue consumer that runs `pumpBatch`.
- **Stage order** is script → plugins. If plugin sets are shared across many scripts, plugins → script reuses more snapshots.
- **Session limits:** Hobby allows 45-minute sessions and 4 vCPUs; Pro allows 24 hours and 8 vCPUs.
- **No admin check on `/images/base`.** Add a role check on a JWT claim before anyone else gets access.

## Appendix: diagrams

Detail diagrams moved from the README (which keeps the overview, the stage pipeline and the solve sequence).

### A1. Swimlane: downloading a script (stage 2)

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

### A2. Swimlane: a batch (in the UI)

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

### A3. UI database (ER)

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

### A4. Inside a solve sandbox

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

### A5. Local dev stack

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
