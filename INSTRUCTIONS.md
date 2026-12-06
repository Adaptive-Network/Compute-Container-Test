# Instructions

Step by step, from a fresh machine to a first solve (upload a script, then solve it by name), then day-to-day tasks and troubleshooting. Each step ends with a **Check** so you know it worked before moving on. For what the system is and why, see [README.md](README.md).

Commands run from the repo root unless they say otherwise. The repo uses **pnpm** everywhere.

---

## Part 1: One-time setup

### 1. Install the tools

Install the tools listed under [Requirements](README.md#requirements): Node 24, Docker with Compose, the Vercel CLI and Git. Then turn on Corepack, which provides the pnpm version this repo pins:

```bash
corepack enable
```

**Check:**
```bash
node --version      # v24.x
pnpm --version      # 10.28.0 (Corepack picks it from package.json)
docker compose version
vercel --version
```

### 2. Get the code

```bash
git clone https://github.com/Adaptive-Network/Compute-Container-Test.git
cd Compute-Container-Test
```

**Check:** `ls` shows `src/`, `web/`, `vm/`, `provider/` and `docker-compose.yml`.

### 3. Install dependencies

```bash
pnpm install
pnpm -C web install
```

pnpm only runs the dependency build scripts listed under `pnpm.onlyBuiltDependencies` in each `package.json`. If it warns about "ignored build scripts" after you add a package, add that package to the list.

**Check:** both installs end with `Done`, and there is no "Ignored build scripts" warning.

### 4. Set up Tailscale Funnel

The API on Vercel needs public URLs to reach the script provider and Keycloak on your machine. Tailscale Funnel provides them. (Sandboxes never call back to your machine: the API copies each script into its sandbox.) In the [Tailscale admin console](https://login.tailscale.com/admin):

1. **DNS:** turn on **MagicDNS** and **HTTPS Certificates**.
2. **Access controls:** give your devices the `funnel` node attribute in the tailnet policy:
   ```json
   "nodeAttrs": [{ "target": ["autogroup:member"], "attr": ["funnel"] }]
   ```
3. **Settings → Keys:** create an **auth key** (reusable is easiest).
4. Note your tailnet name. The sidecar's public hostname will be `rhino-dev.<tailnet>.ts.net`. This is `TS_HOST`.

**Check:** you have an auth key starting `tskey-auth-` and know your `TS_HOST`.

### 5. Get a Rhino Core-Hour Billing token

In your Rhino Accounts team, set up Core-Hour Billing and create a token ([McNeel's guide](https://developer.rhino3d.com/guides/compute/core-hour-billing/)). This is `CORE_HOUR_BILLING_TOKEN`.

> Anyone with this token can bill your team. Keep it in `.env` and in Vercel's environment variables only, never in code or chat.

**Check:** you have the token saved somewhere private.

### 6. Create `.env`

```bash
cp .env.example .env
```

Fill it in. Replace `rhino-dev.example.ts.net` everywhere with your `TS_HOST`.

| Variable | What to put |
|---|---|
| `JWT_JWKS_URL`, `JWT_ISSUER` | Leave the paths as they are, with your `TS_HOST` |
| `JWT_AUDIENCE` | `rhino-api` (leave) |
| `CORE_HOUR_BILLING_TOKEN` | From step 5 |
| `RHINO_COMPUTE_KEY` | Any long random string (e.g. `openssl rand -hex 32`) |
| `SCRIPT_PROVIDER_URL` | `https://<TS_HOST>` |
| `SOLVE_ALLOW_HOSTS` | `cloudzoo.rhino3d.com` (leave: Rhino licensing) |
| `SOLVE_TIMEOUT_MIN` | `45` (the Hobby plan's limit; higher on Pro) |
| `BASE_IMAGE` | `rhino-base:noble` (step 11 builds it) |
| `BASE_VERSION` | `v1` for a fresh setup |
| `GARAGE_ENDPOINT` | `http://localhost:3900` (leave, unless you set `GARAGE_PORT`) |
| `GARAGE_BUCKET` | `scripts` (leave) |
| `GARAGE_UI_KEY_ID`, `GARAGE_UI_SECRET`, `GARAGE_READ_KEY_ID`, `GARAGE_READ_SECRET` | Leave empty: step 8 fills them in |
| `API_BASE` | `http://localhost:3000` (leave) |
| `DATABASE_URL` | `postgres://postgres:dev@localhost:5432/app` (leave, unless you change the port) |
| `POSTGRES_PASSWORD` | `dev` (leave, or change it here and in `DATABASE_URL`) |
| `TS_AUTHKEY` | From step 4 |
| `TS_HOST` | From step 4 |
| `GARAGE_RPC_SECRET` | `openssl rand -hex 32` (exactly 64 hex characters) |
| `KC_ADMIN_PASSWORD` | Any password, for the Keycloak admin console |
| `KC_CLIENT_SECRET`, `KC_TEST_USER`, `KC_TEST_PASSWORD` | Only needed for `api.http`: copy them from `keycloak/realm.json` |

**Check:** `grep -n "example.ts.net" .env` prints nothing, and no required value is empty.

### 7. Start the local stack

This starts Postgres (Keycloak's database and the UI's), Keycloak, Garage (where uploaded scripts are stored), the mock script provider, and the Tailscale sidecar.

```bash
docker compose up -d --build
```

If ports 5432, 8080, 8787 or 3900 are already taken, set `PG_PORT`, `KC_PORT`, `PROVIDER_PORT` or `GARAGE_PORT` in `.env` and run it again. If you change `PG_PORT`, also change the port in `DATABASE_URL`; if you change `GARAGE_PORT`, also change the port in `GARAGE_ENDPOINT`. (Another Garage already running on this machine is the usual reason 3900 is taken.)

**Check:**
```bash
docker compose ps                    # postgres, keycloak, garage, tailscale "running"; provider exits until step 8 gives it Garage keys
curl -s https://<TS_HOST>:8443/realms/rhino | head -c 80; echo   # Keycloak realm JSON, through Funnel
```

### 8. Set up Garage

Garage starts empty. This script gives the node its storage role, creates the `scripts` bucket and two access keys: `ui` (read and write, for uploads) and `reader` (read only, for the API and the provider). It writes the four `GARAGE_UI_*` / `GARAGE_READ_*` values into `.env` itself (the secrets aren't printed), so there's nothing to copy. It's safe to run again: it writes the same keys.

```bash
bash garage/init.sh
```

It works from any folder, and on Windows you can double-click it: the window stays open until you press Enter, so you can read the result. Then restart the provider so it picks up the keys:

```bash
docker compose up -d provider
```

**Check:**
```bash
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:8787/scripts/11111111-1111-4111-8111-111111111111   # 401 (provider up, wants a token)
docker compose exec garage /garage bucket info scripts   # lists keys "reader" (R) and "ui" (RW)
```
On Git Bash, prefix the `docker compose exec` command with `MSYS_NO_PATHCONV=1`.

### 9. Create the UI's database tables

```bash
pnpm -C web db:migrate
```

**Check:**
```bash
docker compose exec postgres psql -U postgres -d app -c "\dt"
# batch_payloads, batches, images, runs, script_files, scripts
```

### 10. Link the Vercel project

```bash
vercel link          # choose or create the project; the name must be lowercase letters, digits and hyphens
vercel env pull      # writes .env.local with VERCEL_OIDC_TOKEN, which local dev uses to create sandboxes
```

Then add the API's variables to the project: **Project → Settings → Environment Variables**. They are `JWT_JWKS_URL`, `JWT_ISSUER`, `JWT_AUDIENCE`, `CORE_HOUR_BILLING_TOKEN`, `RHINO_COMPUTE_KEY`, `SCRIPT_PROVIDER_URL`, `SOLVE_ALLOW_HOSTS`, `SOLVE_TIMEOUT_MIN`, `BASE_IMAGE`, `BASE_VERSION`, `GARAGE_BUCKET`, `GARAGE_READ_KEY_ID` and `GARAGE_READ_SECRET`, with the same values as `.env`. A deployed API also needs `GARAGE_ENDPOINT` set to a URL that reaches Garage from the internet; `localhost` only works with `pnpm dev:local`.

**Check:** `.env.local` exists and contains `VERCEL_OIDC_TOKEN`.

### 11. Build and push the sandbox image

The base image is Ubuntu 24.04 with `curl`, `jq`, `sudo` and https apt mirrors (`image/Dockerfile`).

```bash
vercel vcr login docker
vercel vcr create rhino-base                                             # first time only
vercel vcr build docker image rhino-base:noble --push -- --provenance=false
```

**Check:** the build ends with a pushed `rhino-base:noble`. You only redo this when `image/Dockerfile` changes.

---

## Part 2: Run it

### 12. Start the API and the UI

In two terminals:

```bash
pnpm dev:local           # API on http://localhost:3000
pnpm -C web dev          # UI on http://localhost:3100
```

**Check:**
```bash
curl http://localhost:3000/healthz    # ok
```
Then open http://localhost:3100.

### 13. Sign in

Click **Sign in with Keycloak** and use the test user from `keycloak/realm.json` (`users[0]`).

**Check:** your username shows in the top right.

### 14. Upload the test script

**Pipeline** tab → **Upload scripts**: drag `vm/gh-plugins/fixtures/test.gh` onto the drop zone (or click it and choose the file).

The UI stores the file in Garage under a new ScriptId and starts one pipeline run that does all three build stages:

1. **Base** (`base-<BASE_VERSION>`): installs .NET, rhino-compute, Yak and the helper scripts, then snapshots. Only runs if the base doesn't exist yet, so the first upload takes several minutes and later ones skip it.
2. **Script** (`s2-<v>-<ScriptId>`): the API copies the file from Garage into a sandbox with no network at all, lists the plugins it uses, and snapshots.
3. **Plugins** (`s3-<v>-<ScriptId>-<hash>`, the template): installs the plugins it found that Yak can install, then snapshots.

Click **Run** next to the upload to watch its events and logs. The Pipeline tab is just this list: there are no separate per-stage forms. Plugins with no Yak name or version are skipped and logged; such a script needs those plugins installed some other way (the API's `POST /scripts/:ScriptId/plugins` still takes an explicit package list).

**Check:** the upload's badge turns **ready**, a "test.gh is ready" toast appears, and the upload shows as **Selected**. File names are unique: uploading another `test.gh` is refused, so rename the file to upload a second copy.

### 15. Solve

**Solve** tab: choose **test.gh** in the script picker (it's already chosen if you just uploaded it). The example payload (`Name = "Jack"`) is pre-filled. Click **Solve**.

A fresh sandbox boots from the template. The timeline shows *Sandbox ready → Rhino starting → Rhino ready → Script starting → Script finished*, then the output and timings appear. The sandbox is discarded afterwards.

**Check:** the output reads `Hello, Jack` and the run shows **Succeeded**.

### 16. Run a batch (optional)

**Batches** tab:
1. Choose a script by name, set **Concurrency** (how many sandboxes run at once), then **Create batch**.
2. Paste a JSON array of payloads, then **Add payloads**.
3. **Start batch.**

Keep the tab open: it moves the batch along as it polls.

**Check:** the batch ends **Completed** (or **Completed With Errors**, with the failing rows marked ✕).

### 17. Look at the analytics

**Runs** tab: **Waiting for Rhino vs solving** shows average sandbox boot, Rhino startup and solve times per template, and the share of time spent waiting.

---

## Part 3: Day to day

### After changing anything in `vm/`

Everything in `vm/` is baked into the base snapshot, and scripts and templates are built on top of it.

1. Bump `BASE_VERSION` in `.env` (e.g. `v1` → `v2`), and in Vercel if you deploy.
2. Restart `pnpm dev:local`.
3. Press **Rebuild** on each upload you still use. The first one also builds the new base (snapshot names include the base version, so nothing old is reused); the rest skip it. To avoid two uploads building the base at once, wait for the first rebuild to get past its base stage before starting the others.

Old `base-*`, `s2-*` and `s3-*` sandboxes can be deleted in the Vercel dashboard.

### Rebuilding on the same base

Press **Rebuild** on the upload. It rebuilds the script snapshot and the template from the file in Garage; the base is reused. Solves using that script fail while its template is being rebuilt.

### Adding a definition

Drag it onto **Upload scripts** on the Pipeline tab. It's stored in Garage as `<new ScriptId>.gh` (or `.ghx`), and its file name is recorded in the UI's `script_files` table, which only allows each name once. If its pipeline fails, fix the cause (the run's log says what) and press **Retry**: the file is kept, so there's no need to upload it again.

### Sandbox size

Every sandbox (build stages and solves) runs with **1 vCPU** (`VCPUS` in `src/sandbox.ts`). Vercel gives each vCPU 2 GB of memory. If base builds get too slow or solves run out of memory, raise `VCPUS`; it applies to new sandboxes straight away, no rebuild needed.

### Changing the UI database schema

```bash
# edit web/server/db/schema.ts, then:
pnpm -C web db:generate     # writes a SQL migration to web/server/db/migrations: review and commit it
pnpm -C web db:migrate      # applies it
pnpm -C web db:studio       # optional: browse the data
```

### Changing the provider code

```bash
docker compose up -d --build provider
```

### Checks before committing

```bash
pnpm typecheck && pnpm test
pnpm -C web typecheck
```

### Calling the API directly

- **Postman:** import `openapi.json`, then use the OAuth 2.0 password grant. The client ID is `rhino-api`; the secret, username and password are in `keycloak/realm.json`.
- **VS Code REST Client:** open `api.http`, run **Get token**, then the requests in order.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Provider container exits: `Cannot find package '@hono/node-server'` | You're running an old `docker-compose.yml` that mounted the host's `node_modules` (pnpm links don't resolve in Linux containers) | Check you're on the right branch (`docker compose config provider` should show `build:`), then `docker compose up -d --build --force-recreate provider` |
| `Failed query: insert into "runs"` / `relation "runs" does not exist` | The UI's tables are missing, or old tables from the prototype's `schema.sql` are in the way | `docker compose exec postgres psql -U postgres -c "drop database app" -c "create database app"`, then `pnpm -C web db:migrate`. If it still fails, check `DATABASE_URL` points at the container (a local Postgres on 5432 can shadow it: set `PG_PORT=5433`) |
| 401 `Invalid token` from the UI or API | The `JWT_*` values don't match Keycloak, or Funnel isn't reachable | `curl $JWT_JWKS_URL` should return keys; the issuer must be `https://<TS_HOST>:8443/realms/rhino` |
| Sign-in page says the client is invalid | Keycloak was first started before the `rhino-web` client existed (the realm is only imported on the first start) | In the Keycloak admin console (realm `rhino`), **Clients → Import client** with `keycloak/rhino-web-client.json` |
| `Could not get credentials from OIDC context` | `.env.local` is missing or its OIDC token expired (they last about 12 hours) | `vercel env pull`, then restart `pnpm dev:local` |
| `400 ScriptId must be a GUID` | The ScriptId field has stray characters, or an old value is saved in the browser | Re-enter the GUID, or run `localStorage.removeItem("rhino-workspace")` in the browser console and reload |
| `409 A script named "…" already exists` | File names are unique across uploads | Rename the file, or pick the existing upload from the list |
| Upload fails: `GARAGE_UI_KEY_ID / GARAGE_UI_SECRET are not set` or `Garage returned 403` | Step 8's keys aren't in `.env`, or the UI was started before they were | Run `bash garage/init.sh` (it writes the keys into `.env`), then restart `pnpm -C web dev` |
| Pipeline fails at `load definition`: `missing env var GARAGE_READ_KEY_ID` or `is not in Garage` | The API can't read Garage | Check the `GARAGE_READ_*` and `GARAGE_ENDPOINT` values in `.env` (and in Vercel if deployed), then restart `pnpm dev:local` |
| `404 script not found at provider` | The provider can't see the file in Garage (or has no keys) | `docker compose up -d provider` after adding the keys; `docker compose logs provider` shows Garage errors |
| `docker compose up` fails: `Bind for 0.0.0.0:3900 failed` | Another Garage (or anything else) already uses port 3900 | Set `GARAGE_PORT=3910` and `GARAGE_ENDPOINT=http://localhost:3910` in `.env` |
| `garage/init.sh`: `exec: "C:/Program Files/Git/garage": no such file` | An old copy of the script without the Git Bash fix | `git pull`; the script sets `MSYS_NO_PATHCONV=1` |
| `garage/init.sh`: `service "garage" is not running` | The stack isn't up, or Garage failed to start | `docker compose up -d`, then `docker compose logs garage` (a port clash on 3900 is the usual cause) |
| `400 imageKey … must be a template key` | A template ID from before the base version was added to the names | Upload the script again (step 14); old templates can't be used |
| Base build fails reaching a host | The stage's network allow-list is missing a host (the lists are still best guesses) | Add the host named in the install log to `BASE_HOSTS` (stage 1) or `YAK_HOSTS` (stage 3) in `src/policy.ts`, bump `BASE_VERSION`, rebuild |
| 502 `… has no snapshot; build that stage first` | An earlier stage hasn't been built on the current `BASE_VERSION` | Press **Rebuild** on the upload |
| Solve fails with `Malformed JSON … values.values` | The template was built with old VM scripts | Bump `BASE_VERSION` and rebuild base → script → template |
| The first solve in a sandbox takes about 10 s longer | Expected: rhino.compute loads Rhino in a child process on the first request, and that time is counted in **Solve** | Nothing to fix. The **Solve** tooltip explains it |
| Batch stops progressing | Batches advance while the Batches tab polls | Keep the tab open, or press its refresh button |
| Icons missing in the UI | An old build that fetched icons from the internet | `git pull` and restart `pnpm -C web dev` (icons are now served by the app) |
| `pnpm` warns about ignored build scripts | A new dependency needs its install script | Add it to `pnpm.onlyBuiltDependencies` in that `package.json`, then `pnpm install` |

To see what a run did, open it in the UI (**Runs** tab: events and logs), or inspect the workflow:

```bash
pnpm exec workflow web      # local observability UI for workflow runs (from the repo root)
```
