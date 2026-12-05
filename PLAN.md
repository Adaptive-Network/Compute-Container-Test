# Rhino Compute on Vercel Sandbox — Prototype Plan

A Hono API on Vercel that builds Rhino Compute environments in Vercel Sandbox microVMs as a chain of snapshots, then solves Grasshopper definitions in throwaway sandboxes booted from them. Every stage runs under its own network policy. Rhino setup follows the [Rhino Compute Linux guide](https://developer.rhino3d.com/guides/compute/compute-linux-getting-started/).

## 1. Architecture

```
Client ──JWT──▶ Hono API (Vercel Function) ──SDK──▶ Vercel Sandbox (Firecracker VM)
                    │                                  ubuntu:noble + rhino-compute
                    ├─▶ Postgres (DATABASE_URL)
                    └─▶ Vercel Workflow (long-running stages)
```

- **Hono** with Vercel's zero-config detection: `src/index.ts` exports the app.
- **Sandbox base image:** `ubuntu:noble` (Ubuntu 24.04, one of the two distros the guide tested). If Sandbox won't accept the public image, push a one-line `FROM ubuntu:noble` to Vercel Container Registry.
- **Sandbox size:** 4 vCPU / 8 GB, matching the guide's suggested sizing.
- **Compute is never exposed publicly.** No ports are opened. Every Compute call is `curl` inside the VM to `localhost:5000`.
- **The network policy can only be changed from outside the VM,** by Hono or a workflow calling the SDK. Every sandbox is **created with its stage's policy already set** (`networkPolicy` passed to `create`), so it never boots with open internet.
- **Long-running work uses Vercel Workflow**: the base build (stage 1) and multisolve (stages 4 and 5). Stage 2, stage 3 and `/solve` run inside the request.

## 2. Authentication

- **Incoming requests:** every route checks a JWT from the identity provider with `hono/jwk`, using `JWT_JWKS_URL`. It also checks `exp`, `iss` (`JWT_ISSUER`) and `aud` (`JWT_AUDIENCE`).
- **Identity provider for the prototype:** Keycloak, run locally in Docker (see "Local dev stack" below). Hono only knows the three `JWT_*` env vars, so switching to Clerk, Auth0 or Cognito later is a config change.
- **`sub` from the verified token (`c.get('jwtPayload')`) is used for:**
  - **Access checks.** Snapshots are shared between users and keyed by `ScriptId`, so having a snapshot proves nothing about who may use it. Before any route boots or reuses a script's images (stage 2 reuse, stage 3, `/solve`, `/batches`), Hono asks the provider whether the caller can access that `ScriptId`. It does this by requesting the signed URL with the caller's JWT and throwing the URL away, or through a dedicated access-check endpoint if the provider adds one. 403 if denied.
  - Ownership of batches and runs in the database.
  - Billing attribution in `runs`.
- **The Core-Hour billing token** (`CORE_HOUR_BILLING_TOKEN`): Rhino reads it as `RHINO_TOKEN` from `/etc/rhino-compute/environment`. It is not a header on outbound requests. It's written into each solve sandbox **at boot (stage 4)** and is never baked into a snapshot, so rotating the token never needs a rebuild.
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
| 2 | Download script | `s2-{ScriptId}` | S1 | `SCRIPT_PROVIDER_URL` host (JWT added by brokering) + `DOWNLOAD_HOST` | S2 |
| 3 | Install plugins, capture `/io` | `s3-{ScriptId}-{pluginsHash}` | S2 | Yak hosts + `SOLVE_ALLOW_HOSTS` | S3 + `images` row |
| 4 | Solve | not persistent | S3 | `SOLVE_ALLOW_HOSTS` (empty = `deny-all`) | Results in database |
| 5 | Callback | same sandbox as 4 | — | `CALLBACK_URL` host (secret added by brokering) | Callback sent |

`pluginsHash` = the first 12 hex characters of sha256 of the sorted list of `name@version` entries. Names stay within the 128-character limit and the allowed characters `[a-zA-Z0-9_-]`.

### Stage 1: base (`vm/install.sh`, run as a workflow)

1. Switch apt sources to an **https** Ubuntu mirror. Domain rules work by reading the hostname from the TLS handshake (SNI), so plain-http apt traffic is blocked.
2. `dotnet-install.sh --version 10.0.102 --install-dir /usr/share/dotnet`.
3. Add the McNeel apt key and repo (`mcneel-packages.s3.amazonaws.com`), then `apt install -y rhino-compute yak-cli`.
4. Create the unprivileged `solver` user with `sandbox.createUser("solver")`. It's stored in the snapshot, and every solve runs as this user (see stage 4).
5. Create `/opt/definitions` (owned by root, `0755`).
6. Build the plugin parser (see section 3a) with `dotnet publish` from source uploaded from `vm/gh-plugins/`, and install it at `/opt/scripts/gh-plugins`. It references the `GH_IO.dll` that ships with `rhino-compute`, so no NuGet download is needed.
7. Install the fetch script at `/opt/scripts/fetch-definition` (owned by root, `0755`, so `solver` can't change it). The repo's copy is uploaded only here, so every sandbox built from S1 has the same script. Changing it means bumping the base version (`base-v2`) and rebuilding.
8. `stop()` saves S1.

Hosts allowed: the .NET install hosts, `mcneel-packages.s3.amazonaws.com`, and the https Ubuntu mirror. Confirm the exact list by running once and reading the failures.

### Stage 2: script download (inside the request)

Request: `{ "ScriptId": "<guid>" }`. Checked against a GUID regex, 400 if it fails.

1. Policy:
   ```ts
   { allow: {
       [new URL(SCRIPT_PROVIDER_URL).host]: [{ transform: [{ headers: { Authorization: `Bearer ${callerJwt}` } }] }],
       ...Object.fromEntries(DOWNLOAD_HOST.split(",").map(h => [h.trim(), []])),
   } }
   ```
   The caller's JWT is added by the firewall and **never enters the VM**. It's also never saved anywhere, because this stage runs inside the request rather than in a workflow.
2. Run `/opt/scripts/fetch-definition` (installed in stage 1) with env vars `SCRIPT_ID`, `PROVIDER_URL`, `DOWNLOAD_HOST`, `DEST=/opt/definitions/{ScriptId}.gh` (owned by root, `0644`: the solver can read it but not change it).
3. The script (**you write it; the repo ships a stub that exits 1**):
   - calls the provider (unauthenticated from the script's side; the firewall adds the JWT) and gets back a signed URL,
   - checks the signed URL's host against `DOWNLOAD_HOST`, with a clear error if it doesn't match,
   - downloads with a size cap and timeout, checks it's a `.gh`/`.ghx`, and moves it into `DEST`,
   - prints `{ bytes, sha256 }` on stdout. It never logs the signed URL.
4. Run `/opt/scripts/gh-plugins /opt/definitions/{ScriptId}.gh`, which needs no network. Save its JSON to `/opt/definitions/{ScriptId}.plugins.json` and include it in the response, so the caller knows which plugins to send to stage 3.
5. `stop()` saves S2.

Stage 2 response: `{ ScriptId, bytes, sha256, plugins: [{ name, version, author, id }] }`.

Open question: does the provider accept the IdP token's `aud` as-is, or does it need token exchange first?

### Stage 3: plugins + `/io` capture (inside the request)

Request: `{ "packages": [{ "name", "version" }] }`. An empty list is allowed; the stage still runs to capture `/io`. Names and versions must match `^[\w.-]+$`.

1. Policy: the Yak hosts (hardcoded, confirm them) plus `SOLVE_ALLOW_HOSTS`, so Compute can license itself during step 3.
2. Run `yak install` once per package and collect a result for each. Caveat from the guide: only `-any` packages with Grasshopper add-ons load. Third-party plugins "will not work at this time".
3. Write `/etc/rhino-compute/environment` (temporary), start Compute, call `/io` for the definition, stop Compute, then **delete the environment file**.
4. Save the `/io` result to the `images` table, so Hono can check payloads without booting a VM.
5. `stop()` saves S3. Returns `imageKey` (the S3 sandbox name).

### Stage 4: solve

- Boots from S3 with `persistent: false`, so a run never changes the image. **One caller per VM, always.**
- **Runs as the unprivileged `solver` user.** Compute and `solve-one` run as `solver` (`sandbox.asUser("solver")`). Grasshopper definitions can contain C# or Python script components, which is arbitrary code, so the solve is limited to what `solver` can touch:
  - payloads and results go in `/home/solver/run/` (`0700`),
  - the script is read-only at `/opt/definitions/{ScriptId}.gh`,
  - it has no sudo and no write access to the rest of the system.
- **What the `solver` user doesn't protect:** the network policy covers the whole VM. And `RHINO_TOKEN` is in Compute's environment, so script code running inside Compute can read it. The environment file itself is owned by root (`0600`). If Compute can only read the token as root, start it as root and drop to `solver` before solving (verify).
- Policy: `SOLVE_ALLOW_HOSTS`, or `deny-all` when it's empty. **Blocker to verify:** Core-Hour licensing almost certainly needs McNeel hosts at startup and while solving. First runs use allow-all to find which hosts Rhino calls, then that list goes into `SOLVE_ALLOW_HOSTS`. Later, a Grasshopper plugin will handle the definition's inputs and outputs, which will need its own hosts here.
- At boot: write `/etc/rhino-compute/environment` (`RHINO_TOKEN`, `RHINO_COMPUTE_KEY`, mode 600), then run `vm/run-compute.sh` in the background (`rhino-compute-start 2>&1 | tee /var/log/rhino-compute/run.log`) and poll the health check until it answers (`/healthcheck` assumed, verify).
- **Runtime is recorded outside the VM**, by Hono or the workflow, in `runs.compute_started_at` / `compute_ended_at`. It stays accurate even if the VM dies.

### Stage 5: callback (multisolve only)

1. The workflow calls `sandbox.update({ networkPolicy })` with:
   ```ts
   { allow: { [new URL(CALLBACK_URL).host]: [{ transform: [{ headers: { Authorization: `Bearer ${CALLBACK_SECRET}` } }] }] } }
   ```
2. Write the summary JSON into the VM, then `curl --retry 3 --retry-all-errors -H "X-Delivery-Id: <uuid>" -d @summary.json $CALLBACK_URL`. **The secret never enters the VM.**
3. The receiver compares the bearer token with `timingSafeEqual` and ignores any `X-Delivery-Id` it has already processed.
4. Accepted trade-off: brokering can only add a fixed header, so there's no HMAC body signature. TLS covers the body in transit, and the delivery ID covers replays. Anything in the VM that calls the callback host arrives authenticated, so keep that endpoint narrow.

Callback body:

```json
{ "event": "batch.completed", "batchId": "…", "ScriptId": "…",
  "status": "completed | completed_with_errors | failed",
  "total": 40, "succeeded": 38, "failed": 2, "durationMs": 912345 }
```

## 3a. Plugin extraction (`vm/gh-plugins/`)

A small C# console app (`net10.0`, one `Program.cs`) that lists the plugins a definition needs.

- **Input:** a path to a `.gh` (binary, compressed) or `.ghx` (XML) file. `GH_IO`'s `GH_Archive.ReadFromFile` reads both.
- **Logic:** walk `Definition → GHALibraries → Library` chunks and read `Name`, `Version`, `Author` and `Id` from each (chunk names to verify against a real file).
- **Output** on stdout: `[{ "name", "version", "author", "id" }]`. Exit code 1 if the file can't be read.
- **Built and installed in stage 1,** and run in stage 2.
- **Check:** `vm/gh-plugins/fixtures/` holds one known `.ghx` with one plugin, and `gh-plugins --self-test` asserts the parser extracts it.
- **Library names aren't Yak package names.** A library's name doesn't always match its Yak package name or version. For now the caller maps them when calling stage 3. A later upgrade: `yak search` to suggest matches.

## 4. Solving

Both modes run the same `vm/solve-one.sh`: take a payload file, base64-encode the `.gh` into `algo` (or use a local `pointer` if Compute accepts one, verify), `POST localhost:5000/grasshopper`, write the result file and print the duration.

**Payload format:** Compute's own `values: [{ ParamName, InnerTree: { "{0}": [{ type, data }] } }]`, passed through unchanged. Hono checks it against `images.io` first: missing required inputs, unknown parameter names, item counts outside min/max. Any failures come back as a 400 listing every problem.

### `/solve` (synchronous)

`{ imageKey, payload }` → provider access check → validate → boot stage 4 → start Compute → `solve-one` → stop → return `{ result, durationMs }`, plus a `runs` row. It has to finish within the function time limit. Anything longer should be a one-payload batch.

### Batches + `/multisolve`

- **Payloads and results are stored in Postgres,** so no persistent batch sandbox is needed.
- `POST /batches/:id/payloads` validates and stores each payload. Limits: 500 payloads, 5 MB each, 200 MB per batch.
- `POST /batches/:id/multisolve` locks the batch (later uploads get 409) and starts a workflow:
  1. Boot stage 4 and start Compute.
  2. Write all payloads into the VM and run them **one after another**. A payload that fails is marked failed and the loop continues.
  3. Read the results back into `batch_payloads` and stop Compute.
  4. Run stage 5 if `CALLBACK_URL` is set.
  5. Stop the sandbox and finish the `runs` row.
- Status: `GET /batches/:id` returns status, per-payload status and duration, and the callback delivery status `{ status, attempts, lastStatusCode }`.

## 5. API

All routes need the JWT.

| Method | Path | Body | Runs as |
|---|---|---|---|
| POST | `/images/base` | — | Workflow (stage 1). Returns `runId`. |
| POST | `/scripts` | `{ ScriptId }` | Inside the request (stage 2) |
| POST | `/scripts/:ScriptId/plugins` | `{ packages: [{ name, version }] }` | Inside the request (stage 3). Returns `imageKey`. |
| POST | `/solve` | `{ imageKey, payload }` | Inside the request (stage 4) |
| POST | `/batches` | `{ imageKey }` | Returns `batchId` |
| POST | `/batches/:id/payloads` | `{ payload }` | Validate + store. Returns `payloadId`. |
| POST | `/batches/:id/multisolve` | — | Workflow (stages 4 + 5). Returns `runId`. |
| GET | `/batches/:id` | — | Batch status |
| GET | `/batches/:id/results/:payloadId` | — | One payload's output |
| GET | `/runs/:id` | — | Workflow and run status, runtime |

## 6. Database (`DATABASE_URL`)

Driver: `postgres`. The same code works against local Docker Postgres and a hosted one (e.g. Neon). Only Hono connects; sandboxes never do. Schema in `schema.sql`, applied with `psql "$DATABASE_URL" -f schema.sql`.

```sql
create table images (
  key text primary key,              -- s3-{ScriptId}-{pluginsHash}
  script_id uuid not null,
  packages jsonb not null,
  io jsonb not null,
  created_at timestamptz not null default now()
);

create table runs (
  id uuid primary key,
  sub text not null,
  kind text not null,                -- base | solve | multisolve
  image_key text,
  vcpus int not null,
  compute_started_at timestamptz,
  compute_ended_at timestamptz,
  status text not null,
  created_at timestamptz not null default now()
);

create table batches (
  id uuid primary key,
  sub text not null,
  image_key text not null references images(key),
  status text not null,              -- open | running | completed | completed_with_errors | failed
  run_id uuid references runs(id),
  callback jsonb,                    -- { status, attempts, lastStatusCode }
  created_at timestamptz not null default now()
);

create table batch_payloads (
  batch_id uuid not null references batches(id),
  n int not null,
  payload jsonb not null,
  status text not null default 'pending',
  result jsonb,
  error text,
  duration_ms int,
  primary key (batch_id, n)
);
```

Locally, Postgres runs from `docker-compose.yml` (see below). A deployed function can't reach your machine, so point `DATABASE_URL` at hosted Postgres when you deploy.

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
| `CALLBACK_URL`, `CALLBACK_SECRET` | Stage 5 destination and brokered secret |
| `DATABASE_URL` | Postgres |

Sandbox SDK auth uses the deployment's OIDC token on Vercel. Locally, `vercel link && vercel env pull`.

## 8. Repo layout

```
src/index.ts        Hono app, JWT middleware, routes
src/sandbox.ts      sh() helper (bash -c, exit-code check), policy builders, stage functions
src/workflows.ts    base build + multisolve workflows
src/db.ts           postgres client
src/policy.test.ts  node:test: policy builders + payload-vs-io validation
vm/install.sh       stage 1
vm/fetch-definition installed in stage 1 at /opt/scripts/ (stub; you write the real one)
vm/run-compute.sh   compute start wrapper
vm/solve-one.sh     single solve
vm/gh-plugins/      .gh/.ghx plugin parser (C#, built in stage 1)
provider/index.ts   mock script provider (one endpoint)
provider/scripts/   .gh files served by the mock, named {ScriptId}.gh
tailscale/serve.json Funnel config
schema.sql
docker-compose.yml  postgres + keycloak
keycloak/realm.json realm, client, test user
postgres/init.sql   creates app + keycloak databases
.env.example
```

Dependencies: `hono`, `@vercel/sandbox`, `workflow`, `postgres`, `@hono/node-server` (mock provider).

## 9. To verify on the first real run

Not covered by the guide or the docs:

- [x] Licensing host: `cloudzoo.rhino3d.com` is the only host Rhino contacts (captured with tcpdump). With just that allowed, Compute licenses and serves. Without it, Grasshopper fails to load with `NotLicensedException`
- [ ] Exact host lists for stage 1 (.NET, https Ubuntu mirror) and stage 3 (Yak + package storage)
- [ ] The custom image `image/Dockerfile` (ubuntu:noble with ca-certificates, sudo, jq and https apt) pushed to Vercel Container Registry works as a sandbox image, including `createUser`
- [x] Health check is `/healthcheck`, and it needs the `RhinoComputeKey` header like every other route
- [x] `/io` takes `{ algo }` and returns `Inputs[]` with `Name`, `AtLeast`, `AtMost`, `ParamType`, `Default`
- [x] `/grasshopper` takes `{ algo, pointer: null, values }` and returns `values[]` in the same InnerTree format (checked: `Name="Jack"` gave `Text="Hello, Jack"`)
- [ ] Whether `pointer` can be a local file path (would avoid base64-encoding the definition on every solve)
- [ ] `yak install` version syntax on Linux
- [ ] Provider accepts the IdP token's `aud`, or token exchange is needed
- [ ] Allow-list supports wildcard domains (otherwise list exact hosts in `DOWNLOAD_HOST`)
- [ ] Vercel Workflow integration with a Hono project (fallback: `waitUntil` + maximum `maxDuration`)
- [ ] How Core-Hour billing applies on Linux (the billing docs only describe Windows Server)
- [x] `rhino-compute-start` runs as `solver`, reading `RHINO_TOKEN` from the env file (`root:solver 0640`). Versions installed: rhino3d 9.3, rhino-compute 9.0 WIP, yak-cli 0.15 WIP
- [ ] Where Yak installs plugins on Linux. If it's the installing user's home directory, stage 3 installs them as `solver` or into a system-wide location
- [x] `GHALibraries` chunk layout: checked on real Rhino 8 `.gh` files (`Definition > GHALibraries > Library { Name, Version, Author, Id }`)
- [ ] `GH_IO.dll` location in the `rhino-compute` package (stage 1 searches `/usr` and `/opt`). The parser also needs `System.Drawing.Common` from NuGet, so stage 1 allows `api.nuget.org`
- [ ] Tailscale Funnel on ports 443 and 8443 from the sidecar, and the Keycloak issuer staying on the public URL
- [ ] The cheapest way to ask the provider "can this caller access `ScriptId`?"

## 10. Known limits and later upgrades

- **Cold start on every `/solve`** (boot plus Compute startup). Upgrade: keep one sandbox per `imageKey` warm.
- **Multisolve runs payloads one after another.** Upgrade: run them in parallel once Compute's child-process behaviour is measured.
- **Stage order** is script → plugins. If plugin sets are shared across many scripts, plugins → script reuses more snapshots.
- **Session limits:** Hobby allows 45-minute sessions and 4 vCPUs; Pro allows 24 hours and 8 vCPUs.
- **No admin check on `/images/base`.** Add a role check on a JWT claim before anyone else gets access.
