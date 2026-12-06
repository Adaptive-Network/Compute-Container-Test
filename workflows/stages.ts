// Durable workflows: one per API operation. Workflow bodies only orchestrate; all I/O happens in steps.
// Every run writes RunEvents (src/events.ts) to its stream, served as SSE at GET /runs/:runId/events, and
// returns an outcome ({ status: "succeeded" | "failed", ... }) instead of throwing, so callers always get a body.
import { FatalError, getWorkflowMetadata, getWritable, sleep } from "workflow";
import type { BaseOutcome, Failure, ImageOutcome, PipelineOutcome, Pkg, Plugin, RunEvent, ScriptOutcome, SolveOutcome, SolveTimings } from "../src/events.ts";
import * as P from "../src/policy.ts";
import { runName } from "../src/names.ts";
import * as S from "../src/sandbox.ts";

type LogSource = Extract<RunEvent, { type: "Log" }>["source"];
type Done = { exitCode: number; stdout: string; stderr: string };

// ---- shared steps ------------------------------------------------------------------

async function emit(...events: RunEvent[]) {
  "use step";
  const writer = getWritable<RunEvent>().getWriter();
  try {
    for (const e of events) await writer.write(e);
  } finally {
    writer.releaseLock();
  }
}

/** Ends the stream so SSE clients see the end of the run. */
async function closeStream() {
  "use step";
  await getWritable().close();
}

/** Turns a failed script/command into a non-retryable error: re-running it won't change the result. */
function fatal(e: unknown): never {
  if (e instanceof S.StageError) throw new FatalError(`${e.step} failed: ${JSON.stringify(e.detail)}`);
  throw e;
}

function failure(e: unknown): Failure {
  return { status: "failed", error: e instanceof Error ? e.message : String(e) };
}

/** One poll: command status, then any new log lines (read after the status, so the final lines are included). */
async function pollCommand(name: string, cmdId: string, logPath: string, source: LogSource, offset: number) {
  "use step";
  const status = await S.commandStatus(name, cmdId);
  const log = await S.readLog(name, logPath, offset);
  if (log.lines.length) await emit(...log.lines.map((line) => ({ type: "Log" as const, timestamp: Date.now(), source, line })));
  return { ...status, offset: log.offset };
}

/** Waits for a detached command, forwarding its log as it goes. Backs off from 2 s to 15 s between polls;
 *  while sleeping the workflow is suspended, so long commands cost nothing and hold no request open. */
async function waitForCommand(name: string, cmdId: string, logPath: string, source: LogSource, from = 0): Promise<Done> {
  let offset = from;
  let delay = 2;
  for (;;) {
    const s = await pollCommand(name, cmdId, logPath, source, offset);
    offset = s.offset;
    if (s.done) return s;
    await sleep(`${delay}s`);
    delay = Math.min(delay * 2, 15);
  }
}

async function finishStageStep(name: string, ok: boolean) {
  "use step";
  await S.finishStage(name, ok);
}

// ---- Stage bodies ------------------------------------------------------------------
// Shared by the single-stage workflows and the upload pipeline. Each emits its StageStarted/StageFinished, saves its
// snapshot on success, deletes the sandbox on failure, and throws on failure.

/** Runs a workflow body, turning a throw into a Failed event plus a failure outcome, and always ends the stream. */
async function settle<T>(body: () => Promise<T>): Promise<T | Failure> {
  try {
    return await body();
  } catch (e) {
    const f = failure(e);
    await emit({ type: "Failed", timestamp: Date.now(), error: f.error });
    return f;
  } finally {
    await closeStream();
  }
}

async function buildBase() {
  const started = Date.now();
  await emit({ type: "StageStarted", timestamp: started, step: "base" });
  const base = await startBaseStep();
  try {
    const res = await waitForCommand(base.name, base.cmdId, S.LOGS.install, "install");
    if (res.exitCode !== 0) throw new Error(`install.sh exited with ${res.exitCode}: ${S.tail(res.stderr || res.stdout, 2000)}`);
    await finishStageStep(base.name, true);
  } catch (e) {
    await finishStageStep(base.name, false);
    throw e;
  }
  await emit({ type: "StageFinished", timestamp: Date.now(), step: "base", durationMs: Date.now() - started });
  return base.name;
}

async function buildScript(scriptId: string) {
  const started = Date.now();
  await emit({ type: "StageStarted", timestamp: started, step: "script" });
  const name = await createScriptStep(scriptId);
  try {
    const loaded = await loadDefinitionStep(name, scriptId);
    const plugins = await listPluginsStep(name, loaded.path);
    await finishStageStep(name, true);
    await emit({ type: "StageFinished", timestamp: Date.now(), step: "script", durationMs: Date.now() - started });
    return { ...loaded, plugins };
  } catch (e) {
    await finishStageStep(name, false);
    throw e;
  }
}

/** `name` is the image key (s3-{baseVersion}-{ScriptId}-{pluginsHash}). */
async function buildImage(scriptId: string, pkgs: Pkg[], name: string) {
  const started = Date.now();
  await emit({ type: "StageStarted", timestamp: started, step: "plugins" });
  try {
    await createImageStep(scriptId, pkgs);
    for (const pkg of pkgs) await installPackageStep(name, pkg);
    await finishStageStep(name, true);
  } catch (e) {
    await finishStageStep(name, false);
    throw e;
  }
  await emit({ type: "StageFinished", timestamp: Date.now(), step: "plugins", durationMs: Date.now() - started });
}

// ---- Stage 1: base -----------------------------------------------------------------

export async function baseBuild(): Promise<BaseOutcome> {
  "use workflow";
  return settle(async () => ({ status: "succeeded" as const, base: await buildBase() }));
}

async function startBaseStep() {
  "use step";
  const started = await S.startBase();
  await emit({ type: "SandboxReady", timestamp: Date.now(), sandbox: started.name });
  return started;
}

// ---- Stage 2: script ---------------------------------------------------------------

export async function scriptBuild(scriptId: string): Promise<ScriptOutcome> {
  "use workflow";
  return settle(async () => ({ status: "succeeded" as const, ScriptId: scriptId, ...(await buildScript(scriptId)) }));
}

async function createScriptStep(scriptId: string) {
  "use step";
  const name = await S.createScriptStage(scriptId);
  await emit({ type: "SandboxReady", timestamp: Date.now(), sandbox: name });
  return name;
}

async function loadDefinitionStep(name: string, scriptId: string) {
  "use step";
  try {
    const loaded = await S.loadDefinition(name, scriptId);
    await emit({ type: "Log", timestamp: Date.now(), source: "script", line: `copied ${loaded.bytes} bytes from Garage, sha256 ${loaded.sha256}` });
    return loaded;
  } catch (e) {
    fatal(e);
  }
}

async function listPluginsStep(name: string, path: string) {
  "use step";
  try {
    const plugins = await S.listPlugins(name, path);
    await emit({ type: "Log", timestamp: Date.now(), source: "script", line: `plugins: ${plugins.map((p) => `${p.name}@${p.version}`).join(", ") || "none"}` });
    return plugins;
  } catch (e) {
    fatal(e);
  }
}

// ---- Stage 3: plugins (the template) ---------------------------------------------------

/** `name` is the image key (s3-{baseVersion}-{ScriptId}-{pluginsHash}), computed by the route. */
export async function imageBuild(scriptId: string, pkgs: Pkg[], name: string): Promise<ImageOutcome> {
  "use workflow";
  return settle(async () => {
    await buildImage(scriptId, pkgs, name);
    return { status: "succeeded" as const, imageKey: name, packages: pkgs };
  });
}

async function createImageStep(scriptId: string, pkgs: Pkg[]) {
  "use step";
  const name = await S.createImageStage(scriptId, pkgs);
  await emit({ type: "SandboxReady", timestamp: Date.now(), sandbox: name });
}

async function installPackageStep(name: string, pkg: Pkg) {
  "use step";
  try {
    const output = await S.installPackage(name, pkg);
    await emit(...output.split("\n").filter((l) => l.trim()).map((line) => ({ type: "Log" as const, timestamp: Date.now(), source: "yak" as const, line })));
  } catch (e) {
    fatal(e);
  }
}

// ---- Upload pipeline: base (if missing) → script → template ---------------------------------

/** Started for every uploaded script. One run, one event stream, so the UI follows all three stages in one place.
 *  ponytail: two uploads that both find the base missing both build it, and the second deletes the first's
 *  sandbox (createStage removes leftovers). Build the base once before uploading in parallel. */
export async function scriptPipeline(scriptId: string): Promise<PipelineOutcome> {
  "use workflow";
  return settle(async () => {
    if (!(await baseExistsStep())) await buildBase();
    const script = await buildScript(scriptId);
    const { packages, imageKey } = await planTemplateStep(scriptId, script.plugins);
    await buildImage(scriptId, packages, imageKey);
    return { status: "succeeded" as const, ScriptId: scriptId, ...script, imageKey, packages };
  });
}

async function baseExistsStep() {
  "use step";
  const exists = await S.stageExists(S.baseName());
  if (exists) await emit({ type: "Log", timestamp: Date.now(), source: "install", line: `${S.baseName()} already built, skipping the base stage` });
  return exists;
}

/** Plugins gh-plugins found that Yak can install (a name and version), and the template key they give. */
async function planTemplateStep(scriptId: string, plugins: Plugin[]) {
  "use step";
  const packages: Pkg[] = [];
  const skipped: string[] = [];
  for (const p of plugins) {
    if (p.name && p.version && P.SAFE.test(p.name) && P.SAFE.test(p.version)) packages.push({ name: p.name, version: p.version });
    else skipped.push(`${p.name ?? p.id ?? "unnamed"}@${p.version ?? "?"}`);
  }
  if (skipped.length) await emit({ type: "Log", timestamp: Date.now(), source: "yak", line: `not installable from Yak, skipped: ${skipped.join(", ")}` });
  return { packages, imageKey: P.names.image(S.baseVersion(), scriptId, packages) };
}

// ---- Stage 4: solve ------------------------------------------------------------------

/** One solve in a fresh sandbox booted from the template. `payload` is the caller's raw JSON, never parsed here. */
export async function solve(imageKey: string, payload: string): Promise<SolveOutcome> {
  "use workflow";
  const queuedAt = Date.now();
  const name = runName(getWorkflowMetadata().workflowRunId);
  let sandboxReadyAt: number | null = null;
  let rhino: { startedAt: number; readyAt: number; logOffset: number } | null = null;
  let computeEndedAt: number | null = null;

  const timings = (): Partial<SolveTimings> => ({
    sandboxBootMs: sandboxReadyAt && sandboxReadyAt - queuedAt,
    rhinoStartupMs: rhino && rhino.readyAt - rhino.startedAt,
    totalMs: Date.now() - queuedAt,
  });
  const window = () => ({
    computeStartedAt: rhino ? new Date(rhino.startedAt).toISOString() : null,
    computeEndedAt: computeEndedAt ? new Date(computeEndedAt).toISOString() : null,
  });

  try {
    const scriptPath = await createRunStep(name, imageKey);
    sandboxReadyAt = Date.now();
    rhino = await startComputeStep(name);
    const cmdId = await launchSolveStep(name, scriptPath, payload);
    const res = await waitForCommand(name, cmdId, S.LOGS.compute, "compute", rhino.logOffset);
    const collected = await collectStep(name, res);
    computeEndedAt = Date.now();
    if (!collected.ok) return { status: "failed", step: "solve", error: collected.error, timings: { ...timings(), solveMs: collected.solveMs }, ...window() };
    const t: SolveTimings = { sandboxBootMs: sandboxReadyAt - queuedAt, rhinoStartupMs: rhino.readyAt - rhino.startedAt, solveMs: collected.solveMs, totalMs: Date.now() - queuedAt };
    return { status: "succeeded", result: collected.result, timings: t, ...window() };
  } catch (e) {
    computeEndedAt ??= rhino ? Date.now() : null;
    const f = failure(e);
    await emit({ type: "Failed", timestamp: Date.now(), error: f.error });
    return { ...f, timings: timings(), ...window() };
  } finally {
    await stopRunStep(name);
    await closeStream();
  }
}

async function createRunStep(name: string, imageKey: string) {
  "use step";
  try {
    const path = await S.createRun(name, imageKey);
    await emit({ type: "SandboxReady", timestamp: Date.now(), sandbox: name });
    return path;
  } catch (e) {
    fatal(e);
  }
}

/** Times Rhino startup from outside the VM: launch → healthcheck passing. */
async function startComputeStep(name: string) {
  "use step";
  const startedAt = Date.now();
  await emit({ type: "RhinoStarting", timestamp: startedAt });
  try {
    await S.launchCompute(name);
    await S.waitHealthy(name);
  } catch (e) {
    const log = await S.readLog(name, S.LOGS.compute, 0).catch(() => ({ lines: [] as string[] }));
    if (log.lines.length) await emit(...log.lines.slice(-50).map((line) => ({ type: "Log" as const, timestamp: Date.now(), source: "compute" as const, line })));
    fatal(e);
  }
  const readyAt = Date.now();
  // Forward Compute's startup output before RhinoReady, and hand the offset on so the solve doesn't resend it.
  const log = await S.readLog(name, S.LOGS.compute, 0);
  if (log.lines.length) await emit(...log.lines.map((line) => ({ type: "Log" as const, timestamp: readyAt, source: "compute" as const, line })));
  await emit({ type: "RhinoReady", timestamp: readyAt, startupMs: readyAt - startedAt });
  return { startedAt, readyAt, logOffset: log.offset };
}

async function launchSolveStep(name: string, scriptPath: string, payload: string) {
  "use step";
  const cmdId = await S.launchSolve(name, scriptPath, payload);
  await emit({ type: "SolveStarted", timestamp: Date.now() });
  return cmdId;
}

async function collectStep(name: string, res: Done) {
  "use step";
  // solve-one.sh prints the /grasshopper call's duration (ms) on its last stdout line.
  const solveMs = Number(res.stdout.trim().split("\n").at(-1)) || null;
  const out = await S.readResult(name);
  await S.stopCompute(name).catch(() => {});
  if (res.exitCode === 0 && out.ok) {
    await emit({ type: "SolveFinished", timestamp: Date.now(), durationMs: solveMs ?? 0 });
    return { ok: true as const, result: out.result, solveMs };
  }
  const error = S.tail(res.stderr.trim() || (out.ok ? JSON.stringify(out.result) : out.body) || `solve-one.sh exited with ${res.exitCode}`, 2000);
  await emit({ type: "SolveFailed", timestamp: Date.now(), error });
  return { ok: false as const, error, solveMs };
}

async function stopRunStep(name: string) {
  "use step";
  await S.stopRun(name);
}
