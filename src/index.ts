import { randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { jwk } from "hono/jwk";
import { getRun, start } from "workflow/api";
import { baseBuild, multisolve } from "../workflows/stages.ts";
import { sql } from "./db.ts";
import * as P from "./policy.ts";
import * as S from "./sandbox.ts";

type Env = { Variables: { jwtPayload: { sub?: string } } };
const app = new Hono<Env>();

const MAX_PAYLOADS = 500;
const MAX_PAYLOAD_BYTES = 5 * 1024 * 1024;
const MAX_BATCH_BYTES = 200 * 1024 * 1024;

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
const subOf = (c: Context<Env>) => c.get("jwtPayload").sub ?? fail(403, "token has no sub");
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

/** Asks the provider whether the caller can access the script (requests a signed URL and discards it). */
async function checkAccess(jwt: string, scriptId: string) {
  const r = await fetch(`${S.env("SCRIPT_PROVIDER_URL")}/scripts/${scriptId}`, { headers: { Authorization: `Bearer ${jwt}` } });
  await r.body?.cancel();
  if (r.ok) return;
  if (r.status === 404) fail(404, "script not found at provider");
  if (r.status === 401 || r.status === 403) fail(403, "caller cannot access this script");
  fail(502, `provider returned ${r.status}`);
}

async function imageFor(c: Context<Env>, imageKey: unknown) {
  if (typeof imageKey !== "string") fail(400, "imageKey required");
  const [image] = await sql`select i.key, i.io, s.script_id, s.path from images i join scripts s using (script_id) where i.key = ${imageKey as string}`;
  if (!image) fail(404, "unknown imageKey");
  await checkAccess(jwtOf(c), image.script_id);
  return image;
}

function validate(io: P.Io, payload: unknown) {
  const errors = P.validatePayload(io, payload);
  if (errors.length) throw new HTTPException(400, { res: Response.json({ error: "payload does not match the definition", errors }, { status: 400 }) });
}

async function ownedBatch(c: Context<Env>) {
  const id = c.req.param("id") ?? "";
  if (!P.GUID.test(id)) fail(404, "batch not found");
  const [batch] = await sql`select b.*, i.io from batches b join images i on i.key = b.image_key where b.id = ${id} and b.sub = ${subOf(c)}`;
  return batch ?? fail(404, "batch not found");
}

// ---- stage 1 -----------------------------------------------------------------------

// ponytail: any authenticated caller can rebuild the base; add a role claim check before sharing access.
app.post("/images/base", async (c) => {
  const id = randomUUID();
  await sql`insert into runs (id, sub, kind, vcpus, status) values (${id}, ${subOf(c)}, 'base', ${S.VCPUS}, 'running')`;
  const run = await start(baseBuild, [id]);
  await sql`update runs set workflow_run_id = ${run.runId} where id = ${id}`;
  return c.json({ runId: id }, 202);
});

// ---- stage 2 -----------------------------------------------------------------------

const scriptView = (r: Record<string, unknown>) => ({ ScriptId: r.script_id, path: r.path, bytes: r.bytes, sha256: r.sha256, plugins: r.plugins });

app.post("/scripts", async (c) => {
  const { ScriptId } = await body<{ ScriptId?: unknown }>(c);
  const id = guid(ScriptId);
  const jwt = jwtOf(c);
  await checkAccess(jwt, id);
  if (!force(c)) {
    const [row] = await sql`select * from scripts where script_id = ${id}`;
    if (row) return c.json(scriptView(row));
  }
  const r = await S.buildScript(id, jwt);
  const [row] = await sql`insert into scripts (script_id, path, bytes, sha256, plugins)
    values (${id}, ${r.path}, ${r.bytes}, ${r.sha256}, ${sql.json(r.plugins)})
    on conflict (script_id) do update set path = excluded.path, bytes = excluded.bytes, sha256 = excluded.sha256,
      plugins = excluded.plugins, created_at = now()
    returning *`;
  return c.json(scriptView(row), 201);
});

// ---- stage 3 -----------------------------------------------------------------------

app.post("/scripts/:ScriptId/plugins", async (c) => {
  const id = guid(c.req.param("ScriptId"));
  const { packages = [] } = await body<{ packages?: unknown }>(c);
  if (!Array.isArray(packages) || !packages.every((p) => P.SAFE.test(p?.name) && P.SAFE.test(p?.version)))
    fail(400, "packages must be [{ name, version }] using letters, digits, '.', '_' or '-'");
  const pkgs = (packages as P.Pkg[]).map(({ name, version }) => ({ name, version }));
  await checkAccess(jwtOf(c), id);
  const [script] = await sql`select path from scripts where script_id = ${id}`;
  if (!script) fail(404, "script not downloaded yet; POST /scripts first");
  const key = P.names.image(id, pkgs);
  if (!force(c)) {
    const [image] = await sql`select key, packages, io from images where key = ${key}`;
    if (image) return c.json({ imageKey: key, packages: image.packages, io: image.io });
  }
  const r = await S.buildImage(id, script.path, pkgs);
  await sql`insert into images (key, script_id, packages, io) values (${key}, ${id}, ${sql.json(pkgs)}, ${sql.json(r.io)})
    on conflict (key) do update set io = excluded.io, created_at = now()`;
  return c.json({ imageKey: key, packages: r.installed, io: r.io }, 201);
});

/** Images already built for a script (after the same provider access check). */
app.get("/scripts/:ScriptId/images", async (c) => {
  const id = guid(c.req.param("ScriptId"));
  await checkAccess(jwtOf(c), id);
  const images = await sql`select key as "imageKey", packages, io, created_at as "createdAt" from images
    where script_id = ${id} order by created_at desc`;
  return c.json(images);
});

// ---- stage 4: synchronous solve ----------------------------------------------------------

app.post("/solve", async (c) => {
  const { imageKey, payload } = await body<{ imageKey?: unknown; payload?: { values: unknown } }>(c);
  const image = await imageFor(c, imageKey);
  validate(image.io, payload);
  const runId = randomUUID();
  await sql`insert into runs (id, sub, kind, image_key, vcpus, status) values (${runId}, ${subOf(c)}, 'solve', ${image.key}, ${S.VCPUS}, 'running')`;
  try {
    const r = await S.solveOnce(image.key, image.path, payload!);
    await sql`update runs set status = 'completed', compute_started_at = ${r.computeStartedAt}, compute_ended_at = ${r.computeEndedAt} where id = ${runId}`;
    return c.json({ runId, durationMs: r.durationMs, result: r.result });
  } catch (e) {
    await sql`update runs set status = 'failed', error = ${String(e)} where id = ${runId}`;
    throw e;
  }
});

// ---- batches -----------------------------------------------------------------------

app.post("/batches", async (c) => {
  const { imageKey } = await body<{ imageKey?: unknown }>(c);
  const image = await imageFor(c, imageKey);
  const id = randomUUID();
  await sql`insert into batches (id, sub, image_key, status) values (${id}, ${subOf(c)}, ${image.key}, 'open')`;
  return c.json({ batchId: id }, 201);
});

app.post("/batches/:id/payloads", async (c) => {
  const batch = await ownedBatch(c);
  if (batch.status !== "open") fail(409, "batch is locked; multisolve already started");
  const raw = await c.req.text();
  if (Buffer.byteLength(raw) > MAX_PAYLOAD_BYTES) fail(413, "payload over 5 MB");
  let parsed: { payload?: unknown };
  try { parsed = JSON.parse(raw); } catch { return fail(400, "body must be JSON"); }
  validate(batch.io, parsed.payload);
  const [{ count, bytes }] = await sql`select count(*)::int as count, coalesce(sum(octet_length(payload::text)), 0)::bigint as bytes
    from batch_payloads where batch_id = ${batch.id}`;
  if (count >= MAX_PAYLOADS) fail(409, `batch already has ${MAX_PAYLOADS} payloads`);
  if (Number(bytes) + Buffer.byteLength(raw) > MAX_BATCH_BYTES) fail(413, "batch over 200 MB");
  const [{ n }] = await sql`insert into batch_payloads (batch_id, n, payload)
    select ${batch.id}, coalesce(max(n) + 1, 0), ${sql.json(parsed.payload as never)} from batch_payloads where batch_id = ${batch.id}
    returning n`;
  return c.json({ payloadId: n }, 201);
});

app.post("/batches/:id/multisolve", async (c) => {
  const batch = await ownedBatch(c);
  const runId = randomUUID();
  const [locked] = await sql`update batches set status = 'running' where id = ${batch.id} and status = 'open'
    and exists (select 1 from batch_payloads where batch_id = ${batch.id}) returning id`;
  if (!locked) fail(409, "batch is not open or has no payloads");
  await sql`insert into runs (id, sub, kind, image_key, vcpus, status) values (${runId}, ${subOf(c)}, 'multisolve', ${batch.image_key}, ${S.VCPUS}, 'running')`;
  await sql`update batches set run_id = ${runId} where id = ${batch.id}`;
  const run = await start(multisolve, [runId, batch.id]);
  await sql`update runs set workflow_run_id = ${run.runId} where id = ${runId}`;
  return c.json({ runId }, 202);
});

app.get("/batches/:id", async (c) => {
  const batch = await ownedBatch(c);
  // preview: "Param: item, item · Param: item", each param's items cut to 80 chars, so large payloads stay cheap.
  const payloads = await sql`select n as "payloadId", status, error, duration_ms as "durationMs",
      (select string_agg((v->>'ParamName') || ': ' || left(coalesce((
          select string_agg(item->>'data', ', ') from jsonb_each(v->'InnerTree') b, jsonb_array_elements(b.value) item), ''), 80), ' · ')
        from jsonb_array_elements(payload->'values') v) as preview
    from batch_payloads where batch_id = ${batch.id} order by n`;
  return c.json({ batchId: batch.id, imageKey: batch.image_key, status: batch.status, runId: batch.run_id, callback: batch.callback, payloads });
});

app.delete("/batches/:id/payloads/:payloadId", async (c) => {
  const batch = await ownedBatch(c);
  if (batch.status !== "open") fail(409, "batch is locked; multisolve already started");
  const [gone] = await sql`delete from batch_payloads where batch_id = ${batch.id} and n = ${Number(c.req.param("payloadId"))} returning n`;
  return gone ? c.body(null, 204) : fail(404, "payload not found");
});

app.get("/batches/:id/results/:payloadId", async (c) => {
  const batch = await ownedBatch(c);
  const [p] = await sql`select status, result, error, duration_ms as "durationMs" from batch_payloads
    where batch_id = ${batch.id} and n = ${Number(c.req.param("payloadId")) || 0}`;
  return p ? c.json(p) : fail(404, "payload not found");
});

// ---- runs ----------------------------------------------------------------------------

app.get("/runs/:id", async (c) => {
  const [run] = await sql`select *, extract(epoch from (coalesce(compute_ended_at, now()) - compute_started_at)) * 1000 as runtime_ms
    from runs where id = ${c.req.param("id")} and sub = ${subOf(c)}`;
  if (!run) fail(404, "run not found");
  const workflowStatus = run.workflow_run_id ? await getRun(run.workflow_run_id).status.catch(() => null) : null;
  return c.json({
    runId: run.id, kind: run.kind, status: run.status, workflowStatus, imageKey: run.image_key, vcpus: run.vcpus,
    computeStartedAt: run.compute_started_at, computeEndedAt: run.compute_ended_at,
    runtimeMs: run.runtime_ms === null ? null : Math.round(Number(run.runtime_ms)), error: run.error,
  });
});

app.get("/runs/:id/logs", async (c) => {
  const [run] = await sql`select sandbox, cmd_id, status, error from runs where id = ${c.req.param("id")} and sub = ${subOf(c)}`;
  if (!run) fail(404, "run not found");
  if (!run.sandbox || !run.cmd_id) fail(404, "this run has no command logs (only base builds and multisolves do)");
  const lines = Math.min(Number(c.req.query("lines")) || 200, 2000);
  try {
    return c.text(await S.commandLogs(run.sandbox, run.cmd_id, lines));
  } catch {
    // The sandbox is gone once a run finishes; fall back to the stored error.
    return c.text(run.error ?? `sandbox ${run.sandbox} is no longer running (run ${run.status})`);
  }
});

export default app;
