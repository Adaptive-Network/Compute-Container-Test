// Sandbox stage operations. Every stage sandbox is created with its network policy already set.
import { randomUUID } from "node:crypto";
import { APIError, Sandbox, type ExecutionContext, type NetworkPolicy } from "@vercel/sandbox";
import * as P from "./policy.ts";
import { vmAssets } from "./vm-assets.gen.ts";

export const env = (key: string) => {
  const v = process.env[key];
  if (!v) throw new Error(`missing env var ${key}`);
  return v;
};

export const VCPUS = 4;
const MIN = 60_000;
const SOLVER_HOME = "/home/solver";
const VM_SRC = "/opt/rhino-vm";
const solveHosts = () => P.hosts(process.env.SOLVE_ALLOW_HOSTS);
export const baseName = () => P.names.base(process.env.BASE_VERSION ?? "v1");
const tail = (s: string, n = 4000) => (s.length > n ? s.slice(-n) : s);

export class StageError extends Error {
  step: string;
  detail: unknown;
  constructor(step: string, detail: unknown) {
    super(`${step} failed`);
    this.step = step;
    this.detail = detail;
  }
}

/** Runs a bash script and throws StageError on a non-zero exit. Never put secrets in `script`; pass them via `env`.
 *  `sudo` drops `env`, so the two are refused together; commands already run as root in our base image. */
export async function sh(ctx: ExecutionContext, step: string, script: string, opts: { sudo?: boolean; env?: Record<string, string> } = {}) {
  if (opts.sudo && opts.env) throw new Error(`${step}: sudo drops env vars; run without sudo (the default user is root)`);
  const r = await ctx.runCommand({ cmd: "bash", args: ["-c", script], sudo: opts.sudo, env: opts.env });
  const stdout = await r.stdout();
  if (r.exitCode !== 0) throw new StageError(step, { exitCode: r.exitCode, stderr: tail(await r.stderr()), stdout: tail(stdout) });
  return stdout;
}

const lastLine = (s: string) => s.trim().split("\n").at(-1) ?? "";

async function remove(name: string) {
  try {
    await (await Sandbox.get({ name, resume: false })).delete();
  } catch (e) {
    if (!(e instanceof APIError && e.response.status === 404)) throw e;
  }
}

async function snapshotOf(name: string) {
  const id = (await Sandbox.get({ name, resume: false })).currentSnapshotId;
  if (!id) throw new StageError("snapshot lookup", `${name} has no snapshot; build that stage first`);
  return id;
}

/** Persistent stage sandbox; `stop()` saves its snapshot. Any leftover sandbox with the same name is deleted first. */
async function createStage(name: string, from: { image: string } | { stage: string }, networkPolicy: NetworkPolicy, timeoutMin: number) {
  await remove(name);
  const common = { name, networkPolicy, timeout: timeoutMin * MIN, resources: { vcpus: VCPUS }, persistent: true, keepLastSnapshots: { count: 1 } };
  return "image" in from
    ? Sandbox.create({ ...common, image: from.image, snapshotExpiration: 0 })
    : Sandbox.create({ ...common, source: { type: "snapshot", snapshotId: await snapshotOf(from.stage) } });
}

/** Saves the snapshot on success; deletes the sandbox on failure so no broken snapshot is left behind. */
async function withStage<T>(box: Sandbox, work: () => Promise<T>) {
  try {
    const result = await work();
    await box.stop();
    return result;
  } catch (e) {
    await box.delete().catch(() => {});
    throw e;
  }
}

/** Throwaway sandbox booted from a stage-3 image for solving. */
export async function createRun(name: string, imageKey: string, timeoutMin: number) {
  await remove(name);
  return Sandbox.create({
    name,
    source: { type: "snapshot", snapshotId: await snapshotOf(imageKey) },
    networkPolicy: P.solvePolicy(solveHosts()),
    persistent: false,
    resources: { vcpus: VCPUS },
    timeout: timeoutMin * MIN,
  });
}

export const getBox = (name: string) => Sandbox.get({ name, resume: false });

// ---- Compute lifecycle -------------------------------------------------------

/** Writes the env file (root:solver 0640), starts Compute as `solver`, waits for health. Returns the command id. */
export async function startCompute(box: Sandbox) {
  await sh(box, "write compute env", `
    set -eu
    [ -n "$RHINO_TOKEN" ] && [ -n "$RHINO_COMPUTE_KEY" ] || { echo "token env not passed through sudo" >&2; exit 3; }
    umask 027
    printf 'RHINO_TOKEN=%s\\nRHINO_COMPUTE_KEY=%s\\n' "$RHINO_TOKEN" "$RHINO_COMPUTE_KEY" > /etc/rhino-compute/environment
    chgrp solver /etc/rhino-compute/environment
  `, { env: { RHINO_TOKEN: env("CORE_HOUR_BILLING_TOKEN"), RHINO_COMPUTE_KEY: env("RHINO_COMPUTE_KEY") } });
  const solver = box.asUser("solver");
  const cmd = await solver.runCommand({ cmd: "bash", args: ["/opt/scripts/run-compute.sh"], detached: true });
  await sh(solver, "compute health", "/opt/scripts/wait-healthy.sh");
  return cmd.cmdId;
}

export async function stopCompute(box: Sandbox) {
  await sh(box, "stop compute", "pkill -u solver || true; rm -f /etc/rhino-compute/environment", { sudo: true });
}

// ---- Stage 1: base (driven by a workflow) ----------------------------------------

export async function startBase() {
  const name = baseName();
  const box = await createStage(name, { image: env("BASE_IMAGE") }, P.basePolicy(), 45);
  // Absolute paths: custom images have no /vercel/sandbox, and relative paths resolve from /.
  await box.writeFiles(Object.entries(vmAssets).map(([path, b64]) => ({ path: `${VM_SRC}/${path}`, content: Buffer.from(b64, "base64") })));
  await box.createUser("solver");
  const cmd = await box.runCommand({ cmd: "bash", args: [`${VM_SRC}/install.sh`], sudo: true, detached: true });
  return { name, cmdId: cmd.cmdId };
}

/** getCommand().exitCode can stay null after exit, so ask wait() with a short timeout instead. */
export async function commandStatus(name: string, cmdId: string) {
  const cmd = await (await getBox(name)).getCommand(cmdId);
  let exitCode: number;
  try {
    exitCode = (await cmd.wait({ signal: AbortSignal.timeout(5000) })).exitCode;
  } catch (e) {
    if ((e as Error).name === "TimeoutError" || (e as Error).name === "AbortError") return { done: false as const };
    throw e;
  }
  return { done: true as const, exitCode, stdout: tail(await cmd.stdout()), stderr: tail(await cmd.stderr()) };
}

/** Output a command has produced so far (stdout and stderr interleaved), last `lines` lines. */
export async function commandLogs(name: string, cmdId: string, lines = 200) {
  const cmd = await (await getBox(name)).getCommand(cmdId);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 4000);
  let out = "";
  try {
    for await (const log of cmd.logs({ signal: ac.signal })) out += log.stream === "stderr" ? `[stderr] ${log.data}` : log.data;
  } catch { /* stream stays open while the command runs; the timeout ends it */ }
  clearTimeout(timer);
  const all = out.split(/\r?\n/);
  return all.slice(-lines).join(String.fromCharCode(10));
}

export async function finishStage(name: string, ok: boolean) {
  const box = await getBox(name);
  if (ok) await box.stop();
  else await box.delete();
}

// ---- Stage 2: download script ---------------------------------------------------

export type Plugin = { name: string; version: string; author: string; id: string };

export async function buildScript(scriptId: string, callerJwt: string) {
  const providerUrl = env("SCRIPT_PROVIDER_URL");
  const downloadHost = env("DOWNLOAD_HOST");
  const policy = P.scriptPolicy(providerUrl, P.hosts(downloadHost), callerJwt);
  const box = await createStage(P.names.script(scriptId), { stage: baseName() }, policy, 15);
  return withStage(box, async () => {
    const fetched = JSON.parse(lastLine(await sh(box, "fetch-definition", "/opt/scripts/fetch-definition", {
      env: { SCRIPT_ID: scriptId, PROVIDER_URL: providerUrl, DOWNLOAD_HOST: downloadHost, DEST_DIR: "/opt/definitions" },
    }))) as { path: string; bytes: number; sha256: string };
    const plugins = JSON.parse(await sh(box, "gh-plugins", '/opt/scripts/gh-plugins "$DEF"', { env: { DEF: fetched.path } })) as Plugin[];
    return { ...fetched, plugins };
  });
}

// ---- Stage 3: plugins + /io ------------------------------------------------------

export async function buildImage(scriptId: string, scriptPath: string, pkgs: P.Pkg[]) {
  const name = P.names.image(scriptId, pkgs);
  const box = await createStage(name, { stage: P.names.script(scriptId) }, P.pluginsPolicy(solveHosts()), 30);
  return withStage(box, async () => {
    const solver = box.asUser("solver");
    const installed = [];
    for (const p of pkgs) {
      // ponytail: `yak install <name> <version>` syntax unverified on Linux.
      const r = await solver.runCommand({ cmd: "yak", args: ["install", p.name, p.version] });
      installed.push({ ...p, ok: r.exitCode === 0, output: tail((await r.stdout()) + (await r.stderr()), 1000) });
    }
    if (installed.some((p) => !p.ok)) throw new StageError("yak install", installed);
    await startCompute(box);
    const io = JSON.parse(await sh(solver, "compute /io", '/opt/scripts/compute-io.sh "$DEF"', { env: { DEF: scriptPath } }));
    await stopCompute(box);
    return { name, io, installed };
  });
}

// ---- Stage 4: solve --------------------------------------------------------------

/** Synchronous single solve in a throwaway sandbox. */
export async function solveOnce(imageKey: string, scriptPath: string, payload: { values: unknown }) {
  const box = await createRun(`run-${randomUUID()}`, imageKey, 15);
  try {
    const computeStartedAt = new Date();
    await startCompute(box);
    const solver = box.asUser("solver");
    await sh(solver, "prepare run dir", `mkdir -p -m 700 ${SOLVER_HOME}/run`);
    await solver.writeFiles([{ path: `${SOLVER_HOME}/run/0.json`, content: JSON.stringify(payload.values) }]);
    const ms = await sh(solver, "solve", `/opt/scripts/solve-one.sh "$DEF" ${SOLVER_HOME}/run/0.json ${SOLVER_HOME}/run/0.out.json`, { env: { DEF: scriptPath } });
    const result = JSON.parse(await sh(solver, "read result", `cat ${SOLVER_HOME}/run/0.out.json`));
    await stopCompute(box);
    return { result, durationMs: Number(ms.trim()), computeStartedAt, computeEndedAt: new Date() };
  } finally {
    await box.stop().catch(() => {});
  }
}

// ---- Batches (driven by the multisolve workflow) -------------------------------------

export async function startBatch(name: string, imageKey: string, scriptPath: string, payloads: { n: number; values: unknown }[]) {
  const box = await createRun(name, imageKey, Number(process.env.BATCH_TIMEOUT_MIN ?? 45));
  await startCompute(box);
  const solver = box.asUser("solver");
  await sh(solver, "prepare run dir", `mkdir -p -m 700 ${SOLVER_HOME}/run/payloads ${SOLVER_HOME}/run/results`);
  await solver.writeFiles(payloads.map((p) => ({ path: `${SOLVER_HOME}/run/payloads/${p.n}.json`, content: JSON.stringify(p.values) })));
  const cmd = await solver.runCommand({ cmd: "bash", args: ["/opt/scripts/multisolve.sh", scriptPath, `${SOLVER_HOME}/run`], detached: true });
  return cmd.cmdId;
}

export type PayloadResult = { n: number; ok: boolean; durationMs: number | null; result: unknown; error: string | null };

export async function collectBatch(name: string, ns: number[]): Promise<PayloadResult[]> {
  const box = await getBox(name);
  const solver = box.asUser("solver");
  const out: PayloadResult[] = [];
  for (const n of ns) {
    // status file: "<exitCode> <durationMs>", written by multisolve.sh
    const status = (await solver.readFileToBuffer({ path: `${SOLVER_HOME}/run/results/${n}.status` }))?.toString().trim();
    const body = (await solver.readFileToBuffer({ path: `${SOLVER_HOME}/run/results/${n}.json` }))?.toString() ?? "";
    const [code, ms] = (status ?? "missing -").split(" ");
    const ok = code === "0";
    let result: unknown = null;
    try { result = JSON.parse(body); } catch { /* non-JSON error body */ }
    out.push({ n, ok, durationMs: ms && ms !== "-" ? Number(ms) : null, result: ok ? result : null, error: ok ? null : tail(body || `status ${status ?? "missing"}`, 2000) });
  }
  await stopCompute(box);
  return out;
}

/** Stage 5: switch the policy to callback-only (secret injected by the firewall) and POST the summary from the VM. */
/** `deliveryId` stays the same across retries so the receiver can drop duplicates. */
export async function sendCallback(name: string, deliveryId: string, summary: object) {
  const url = env("CALLBACK_URL");
  const box = await getBox(name);
  await box.updateNetworkPolicy(P.callbackPolicy(url, env("CALLBACK_SECRET")));
  const solver = box.asUser("solver");
  await solver.writeFiles([{ path: `${SOLVER_HOME}/run/summary.json`, content: JSON.stringify(summary) }]);
  const out = await sh(solver, "callback", `curl -sS -o /dev/null -w '%{http_code}' --retry 3 --retry-all-errors --max-time 30 \\
    -H 'Content-Type: application/json' -H "X-Delivery-Id: $DELIVERY_ID" --data @${SOLVER_HOME}/run/summary.json "$URL" || true`,
    { env: { URL: url, DELIVERY_ID: deliveryId } });
  const lastStatusCode = Number(out.trim()) || null;
  return { status: lastStatusCode && lastStatusCode < 300 ? "delivered" : "failed", lastStatusCode };
}
