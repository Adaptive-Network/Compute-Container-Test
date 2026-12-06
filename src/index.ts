// Hono API. Stateless: no database. Every operation runs as a Vercel Workflow and returns its runId;
// callers store the IDs they get back (runId, imageKey). Progress is streamed as SSE from /runs/:runId/events.
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { jwk } from "hono/jwk";
import { streamSSE } from "hono/streaming";
import { getRun, start } from "workflow/api";
import { baseBuild, imageBuild, scriptBuild, scriptPipeline, solve } from "../workflows/stages.ts";
import * as P from "./policy.ts";
import * as S from "./sandbox.ts";

type Env = { Variables: { jwtPayload: { sub?: string } } };
const app = new Hono<Env>();

const MAX_PAYLOAD_BYTES = 5 * 1024 * 1024;

app.get("/healthz", (c) => c.text("ok"));

app.use("*", jwk({
  jwks_uri: () => S.env("JWT_JWKS_URL"),
  alg: ["RS256"],
  verification: { iss: process.env.JWT_ISSUER, aud: process.env.JWT_AUDIENCE },
}));

app.onError((err, c) => {
  if (err instanceof HTTPException) return err.res ? err.getResponse() : c.json({ error: err.message }, err.status);
  if (err instanceof S.StageError) return c.json({ error: err.message, step: err.step, detail: err.detail }, 502);
  console.error(err);
  return c.json({ error: "internal error" }, 500);
});

// ---- helpers ---------------------------------------------------------------------

const fail = (status: 400 | 403 | 404 | 409 | 413 | 502, message: string): never => {
  throw new HTTPException(status, { message });
};
const jwtOf = (c: Context<Env>) => c.req.header("Authorization")!.replace(/^Bearer\s+/i, "");
const force = (c: Context<Env>) => c.req.query("force") === "true";

async function body<T>(c: Context<Env>): Promise<T> {
  try {
    return await c.req.json<T>();
  } catch {
    return fail(400, "body must be JSON");
  }
}

const guid = (v: unknown) => (typeof v === "string" && P.GUID.test(v) ? v.toLowerCase() : fail(400, "ScriptId must be a GUID"));

/** Asks the provider whether the caller can access the script (and whether it exists). */
async function checkAccess(jwt: string, scriptId: string) {
  const r = await fetch(`${S.env("SCRIPT_PROVIDER_URL")}/scripts/${scriptId}`, { headers: { Authorization: `Bearer ${jwt}` } });
  await r.body?.cancel();
  if (r.ok) return;
  if (r.status === 404) fail(404, "script not found at provider");
  if (r.status === 401 || r.status === 403) fail(403, "caller cannot access this script");
  fail(502, `provider returned ${r.status}`);
}

/** Looks up a workflow run. ponytail: with no database there is no owner check; runIds are unguessable
 *  (ULIDs with 80 random bits) and act as the capability. The web UI enforces ownership in its own DB. */
async function runOf(c: Context<Env>) {
  const run = getRun(c.req.param("runId") ?? "");
  if (!(await run.exists.catch(() => false))) fail(404, "run not found");
  return run;
}

// ---- Stage 1: base image ------------------------------------------------------------

// ponytail: any authenticated caller can rebuild the base; add a role claim check before sharing access.
app.post("/images/base", async (c) => {
  const run = await start(baseBuild, []);
  return c.json({ runId: run.runId }, 202);
});

// ---- Stage 2: download a script ---------------------------------------------------------

app.post("/scripts", async (c) => {
  const { ScriptId } = await body<{ ScriptId?: unknown }>(c);
  const id = guid(ScriptId);
  await checkAccess(jwtOf(c), id);
  if (!force(c) && (await S.stageExists(P.names.script(S.baseVersion(), id)))) return c.json({ ScriptId: id, cached: true });
  // The VM never fetches anything: the workflow copies the definition in from Garage, so no caller token is involved.
  const run = await start(scriptBuild, [id]);
  return c.json({ ScriptId: id, runId: run.runId }, 202);
});

// ---- Upload pipeline: base (if missing) → script → template, one run --------------------

/** Started by the web UI after it stores an upload in Garage. The template's packages are the plugins the script uses. */
app.post("/scripts/:ScriptId/pipeline", async (c) => {
  const id = guid(c.req.param("ScriptId"));
  await checkAccess(jwtOf(c), id);
  const run = await start(scriptPipeline, [id]);
  return c.json({ ScriptId: id, runId: run.runId }, 202);
});

// ---- Stage 3: install plugins → template (imageKey) ----------------------------------------

app.post("/scripts/:ScriptId/plugins", async (c) => {
  const id = guid(c.req.param("ScriptId"));
  const { packages = [] } = await body<{ packages?: unknown }>(c);
  if (!Array.isArray(packages) || !packages.every((p) => P.SAFE.test(p?.name) && P.SAFE.test(p?.version)))
    fail(400, "packages must be [{ name, version }] using letters, digits, '.', '_' or '-'");
  const pkgs = (packages as P.Pkg[]).map(({ name, version }) => ({ name, version }));
  await checkAccess(jwtOf(c), id);
  const version = S.baseVersion();
  if (!(await S.stageExists(P.names.script(version, id)))) fail(404, `script not downloaded on base ${version} yet; POST /scripts first`);
  const imageKey = P.names.image(version, id, pkgs);
  if (!force(c) && (await S.stageExists(imageKey))) return c.json({ imageKey, packages: pkgs, cached: true });
  const run = await start(imageBuild, [id, pkgs, imageKey]);
  return c.json({ imageKey, runId: run.runId }, 202);
});

// ---- Stage 4: solve (start → status → result) ----------------------------------------------

/** Body is the raw Compute payload (e.g. { "values": [...] }), forwarded to the VM untouched. */
app.post("/solves", async (c) => {
  const imageKey = c.req.query("imageKey");
  const scriptId = P.scriptIdOf(imageKey) ?? fail(400, "imageKey query param must be a template key (s3-{baseVersion}-{ScriptId}-{hash})");
  await checkAccess(jwtOf(c), scriptId);
  const payload = await c.req.text();
  if (!payload.trim()) fail(400, "body must be the Compute payload JSON");
  if (Buffer.byteLength(payload) > MAX_PAYLOAD_BYTES) fail(413, "payload over 5 MB");
  if (!(await S.stageExists(imageKey!))) fail(404, "unknown imageKey");
  const run = await start(solve, [imageKey!, payload]);
  return c.json({ runId: run.runId }, 202);
});

app.get("/solves/:runId", async (c) => c.json(await statusOf(await runOf(c))));

/** 202 while the solve runs; then the outcome: { status, result | error, timings, computeStartedAt, computeEndedAt }. */
app.get("/solves/:runId/result", async (c) => {
  const run = await runOf(c);
  const status = await run.status;
  if (status === "completed") return c.json(await run.returnValue);
  if (status === "failed" || status === "cancelled") return c.json({ status: "failed", error: await failureMessage(run.returnValue) }, 500);
  return c.json({ status }, 202);
});

// ---- Any run: status, events, cancel ----------------------------------------------------------

app.get("/runs/:runId", async (c) => {
  const run = await runOf(c);
  const s = await statusOf(run);
  return c.json(s.status === "completed" ? { ...s, outcome: await run.returnValue } : s);
});

/** SSE: RunEvents (src/events.ts) then an `end` event. Resumable: send Last-Event-ID (or ?from=N). */
app.get("/runs/:runId/events", async (c) => {
  const run = await runOf(c);
  const last = c.req.header("last-event-id");
  const startIndex = last ? Number(last) + 1 : Number(c.req.query("from") ?? 0);
  return streamSSE(c, async (stream) => {
    const reader = run.getReadable<{ type: string }>({ startIndex }).getReader();
    stream.onAbort(() => void reader.cancel());
    let i = startIndex;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await stream.writeSSE({ id: String(i++), event: value.type, data: JSON.stringify(value) });
    }
    await stream.writeSSE({ event: "end", data: JSON.stringify({ status: await run.status }) });
  });
});

/** Cancels the workflow. The solve sandbox also has its own timeout (SOLVE_TIMEOUT_MIN) as a backstop. */
app.delete("/runs/:runId", async (c) => {
  const run = await runOf(c);
  await run.cancel({ cancelReason: "cancelled via API" });
  return c.json({ cancelled: true }, 202);
});

async function statusOf(run: ReturnType<typeof getRun>) {
  const [status, workflowName, createdAt, completedAt] = await Promise.all([run.status, run.workflowName, run.createdAt, run.completedAt]);
  return { runId: run.runId, workflow: workflowName.split("//").at(-1), status, createdAt, completedAt: completedAt ?? null };
}

async function failureMessage(returnValue: Promise<unknown>) {
  try {
    await returnValue;
    return "unknown failure";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

export default app;
