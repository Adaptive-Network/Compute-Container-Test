// Sandbox stage operations. Every stage sandbox is created with its network policy already set.
// Workflows (workflows/stages.ts) call these from steps and pass sandboxes around by name.
import { createHash } from "node:crypto";
import { APIError, Sandbox, Snapshot, type ExecutionContext, type NetworkPolicy } from "@vercel/sandbox";
import type { Pkg, Plugin } from "./events.ts";
import { getDefinition } from "./garage.ts";
import * as P from "./policy.ts";
import { vmAssets } from "./vm-assets.gen.ts";

export const env = (key: string) => {
  const v = process.env[key];
  if (!v) throw new Error(`missing env var ${key}`);
  return v;
};

export const VCPUS = 1; // every sandbox, build stages and solves alike
const MIN = 60_000;
const SOLVER_HOME = "/home/solver";
const VM_SRC = "/opt/rhino-vm";
export const LOGS = {
  install: "/var/log/rhino-install.log",
  compute: `${SOLVER_HOME}/compute.log`, // written by vm/run-compute.sh
};
const RUN_DIR = `${SOLVER_HOME}/run`;
const solveHosts = () => P.hosts(process.env.SOLVE_ALLOW_HOSTS);
/** BASE_VERSION (default v1); validated because it's part of every stage name. */
export function baseVersion() {
  const v = process.env.BASE_VERSION ?? "v1";
  if (!P.BASE_VERSION.test(v)) throw new Error(`BASE_VERSION must be 1-16 lowercase letters or digits, got "${v}"`);
  return v;
}
export const baseName = () => P.names.base(baseVersion());
export const tail = (s: string, n = 4000) => (s.length > n ? s.slice(-n) : s);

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
    await (await Sandbox.get({ name, resume: false })).delete({ deleteOrphanSnapshots: true }); // else its snapshots keep using storage
  } catch (e) {
    if (!(e instanceof APIError && e.response.status === 404)) throw e;
  }
}

/** A sandbox keeps pointing at its last snapshot after that snapshot is deleted or expires, so check its status too. */
const usable = async (snapshotId: string) => (await Snapshot.get({ snapshotId })).status === "created";

async function snapshotOf(name: string) {
  const id = (await Sandbox.get({ name, resume: false })).currentSnapshotId;
  if (!id) throw new StageError("snapshot lookup", `${name} has no snapshot; build that stage first`);
  if (!(await usable(id))) throw new StageError("snapshot lookup", `${name}'s snapshot ${id} was deleted or expired; rebuild that stage`);
  return id;
}

/** True if the stage sandbox exists and its snapshot is still there (not deleted or expired). Replaces the old scripts/images tables. */
export async function stageExists(name: string) {
  try {
    const id = (await Sandbox.get({ name, resume: false })).currentSnapshotId;
    return !!id && (await usable(id));
  } catch (e) {
    if (e instanceof APIError && e.response.status === 404) return false;
    throw e;
  }
}

/** Persistent stage sandbox; `stop()` saves its snapshot. Any leftover sandbox with the same name is deleted first. */
async function createStage(name: string, from: { image: string } | { stage: string }, networkPolicy: NetworkPolicy, timeoutMin: number) {
  await remove(name);
  const common = { name, networkPolicy, timeout: timeoutMin * MIN, resources: { vcpus: VCPUS }, persistent: true, keepLastSnapshots: { count: 1 } };
  return "image" in from
    ? Sandbox.create({ ...common, image: from.image, snapshotExpiration: 0 })
    : Sandbox.create({ ...common, source: { type: "snapshot", snapshotId: await snapshotOf(from.stage) } });
}

export const getBox = (name: string) => Sandbox.get({ name, resume: false });

/** Saves the stage snapshot on success; deletes the sandbox on failure so no broken snapshot is left behind. */
export async function finishStage(name: string, ok: boolean) {
  const box = await getBox(name).catch(() => null);
  if (!box) return;
  if (ok) await box.stop();
  else await box.delete({ deleteOrphanSnapshots: true }).catch(() => {});
}

// ---- Commands and logs ---------------------------------------------------------------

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

/** New complete lines of a log file in the VM since byte `offset` (at most 64 KB per call). */
export async function readLog(name: string, path: string, offset: number) {
  const out = await sh(await getBox(name), "read log", `tail -c +$((OFFSET + 1)) "$LOG" 2>/dev/null | head -c 65536 || true`, {
    env: { LOG: path, OFFSET: String(offset) },
  });
  const cut = out.lastIndexOf("\n");
  const chunk = cut === -1 ? (Buffer.byteLength(out) >= 65536 ? out : "") : out.slice(0, cut + 1);
  return { lines: chunk.split("\n").filter((l) => l.trim() !== ""), offset: offset + Buffer.byteLength(chunk) };
}

// ---- Compute lifecycle -------------------------------------------------------

/** Writes the env file (root:solver 0640) and launches Compute as `solver`. Returns once the process starts. */
export async function launchCompute(name: string) {
  const box = await getBox(name);
  await sh(box, "write compute env", `
    set -eu
    [ -n "$RHINO_TOKEN" ] && [ -n "$RHINO_COMPUTE_KEY" ] || { echo "token env not passed through" >&2; exit 3; }
    umask 027
    printf 'RHINO_TOKEN=%s\\nRHINO_COMPUTE_KEY=%s\\n' "$RHINO_TOKEN" "$RHINO_COMPUTE_KEY" > /etc/rhino-compute/environment
    chgrp solver /etc/rhino-compute/environment
  `, { env: { RHINO_TOKEN: env("CORE_HOUR_BILLING_TOKEN"), RHINO_COMPUTE_KEY: env("RHINO_COMPUTE_KEY") } });
  await box.asUser("solver").runCommand({ cmd: "bash", args: ["/opt/scripts/run-compute.sh"], detached: true });
}

/** Blocks until Compute answers /healthcheck (wait-healthy.sh gives up after 180 s). */
export async function waitHealthy(name: string) {
  await sh((await getBox(name)).asUser("solver"), "compute health", "/opt/scripts/wait-healthy.sh");
}

export async function stopCompute(name: string) {
  await sh(await getBox(name), "stop compute", "pkill -u solver || true; rm -f /etc/rhino-compute/environment", { sudo: true });
}

// ---- Stage 1: base ----------------------------------------------------------------

/** Creates the base sandbox and starts install.sh detached; its output is teed to LOGS.install for streaming. */
export async function startBase() {
  const name = baseName();
  const box = await createStage(name, { image: env("BASE_IMAGE") }, P.basePolicy(), 45);
  // Absolute paths: custom images have no /vercel/sandbox, and relative paths resolve from /.
  await box.writeFiles(Object.entries(vmAssets).map(([path, b64]) => ({ path: `${VM_SRC}/${path}`, content: Buffer.from(b64, "base64") })));
  await box.createUser("solver");
  const cmd = await box.runCommand({
    cmd: "bash",
    args: ["-c", `set -o pipefail; bash ${VM_SRC}/install.sh 2>&1 | tee ${LOGS.install}`],
    sudo: true,
    detached: true,
  });
  return { name, cmdId: cmd.cmdId };
}

// ---- Stage 2: download script ---------------------------------------------------

/** No network at all: the definition is copied in from Garage by the API (loadDefinition), not downloaded by the VM. */
export async function createScriptStage(scriptId: string) {
  const name = P.names.script(baseVersion(), scriptId);
  await createStage(name, { stage: baseName() }, "deny-all", 15);
  return name;
}

/** Reads the definition from Garage and writes it to /opt/definitions/{ScriptId}.gh|.ghx (root, 0644: `solver` can
 *  read it but not change it). */
export async function loadDefinition(name: string, scriptId: string) {
  const file = await getDefinition(scriptId);
  if (!file) throw new StageError("load definition", `${scriptId} is not in Garage; upload it first`);
  const path = `/opt/definitions/${scriptId}.${file.ext}`;
  const box = await getBox(name);
  await sh(box, "prepare definitions", 'install -d -m 0755 /opt/definitions && rm -f /opt/definitions/"$ID".gh /opt/definitions/"$ID".ghx', { env: { ID: scriptId } });
  await box.writeFiles([{ path, content: file.bytes }]);
  await sh(box, "own definition", 'chown root:root "$DEF" && chmod 0644 "$DEF"', { env: { DEF: path } });
  return { path, bytes: file.bytes.length, sha256: createHash("sha256").update(file.bytes).digest("hex") };
}

export async function listPlugins(name: string, path: string) {
  return JSON.parse(await sh(await getBox(name), "gh-plugins", '/opt/scripts/gh-plugins "$DEF"', { env: { DEF: path } })) as Plugin[];
}

// ---- Stage 3: plugins -----------------------------------------------------------

export async function createImageStage(scriptId: string, pkgs: Pkg[]) {
  const name = P.names.image(baseVersion(), scriptId, pkgs);
  await createStage(name, { stage: P.names.script(baseVersion(), scriptId) }, P.pluginsPolicy(), 30);
  return name;
}

/** Installs one Yak package as `solver` (the user Compute runs as). Returns its output; throws on failure. */
export async function installPackage(name: string, pkg: Pkg) {
  const solver = (await getBox(name)).asUser("solver");
  // ponytail: `yak install <name> <version>` syntax unverified on Linux.
  const r = await solver.runCommand({ cmd: "yak", args: ["install", pkg.name, pkg.version] });
  const output = tail((await r.stdout()) + (await r.stderr()), 4000);
  if (r.exitCode !== 0) throw new StageError(`yak install ${pkg.name}@${pkg.version}`, { exitCode: r.exitCode, output });
  return output;
}

// ---- Stage 4: solve --------------------------------------------------------------

/** Throwaway sandbox booted from a stage-3 image. Returns the definition's path inside it. */
export async function createRun(name: string, imageKey: string) {
  const scriptId = P.scriptIdOf(imageKey);
  if (!scriptId) throw new StageError("create run", `not an image key: ${imageKey}`);
  await remove(name);
  const box = await Sandbox.create({
    name,
    source: { type: "snapshot", snapshotId: await snapshotOf(imageKey) },
    networkPolicy: P.solvePolicy(solveHosts()),
    persistent: false,
    resources: { vcpus: VCPUS },
    timeout: Number(process.env.SOLVE_TIMEOUT_MIN ?? 45) * MIN,
  });
  const path = lastLine(await sh(box, "find definition", `ls /opt/definitions/"$ID".gh /opt/definitions/"$ID".ghx 2>/dev/null | head -n1`, {
    env: { ID: scriptId },
  }));
  if (!path) throw new StageError("find definition", `no definition for ${scriptId} in ${imageKey}`);
  return path;
}

/** Writes the caller's raw payload and starts solve-one.sh detached as `solver`. Returns the command id. */
export async function launchSolve(name: string, scriptPath: string, payload: string) {
  const solver = (await getBox(name)).asUser("solver");
  await sh(solver, "prepare run dir", `mkdir -p -m 700 ${RUN_DIR}`);
  await solver.writeFiles([{ path: `${RUN_DIR}/payload.json`, content: payload }]);
  const cmd = await solver.runCommand({
    cmd: "bash",
    args: ["/opt/scripts/solve-one.sh", scriptPath, `${RUN_DIR}/payload.json`, `${RUN_DIR}/out.json`],
    detached: true,
  });
  return cmd.cmdId;
}

/** Reads Compute's response written by solve-one.sh. */
export async function readResult(name: string) {
  const body = (await (await getBox(name)).asUser("solver").readFileToBuffer({ path: `${RUN_DIR}/out.json` }))?.toString() ?? "";
  try {
    return { ok: true as const, result: JSON.parse(body) as unknown };
  } catch {
    return { ok: false as const, body: tail(body, 2000) };
  }
}

export async function stopRun(name: string) {
  const box = await getBox(name).catch(() => null);
  await box?.stop().catch(() => {});
}
