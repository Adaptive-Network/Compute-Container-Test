// Mock script provider: answers the API's "can this caller access this script?" check.
//   GET /scripts/:id  (Keycloak JWT)  -> 200 { ScriptId } if the script is in Garage, 404 if not, 401 without a valid JWT.
// Scripts are uploaded through the web UI into Garage as {id}.gh or {id}.ghx. ponytail: any valid token can access
// any script; a real provider would check ownership here.
// Runs with plain `node provider/index.ts` (Node type stripping), in compose or on the host.
import { serve } from "@hono/node-server";
import { AwsClient } from "aws4fetch";
import { Hono } from "hono";
import { verifyWithJwks } from "hono/jwt";

const need = (k: string) => process.env[k] || (() => { throw new Error(`missing env var ${k}`); })();
const JWKS_URL = need("PROVIDER_JWKS_URL");
const ISSUER = need("JWT_ISSUER");
const AUDIENCE = process.env.JWT_AUDIENCE ?? "rhino-api";
const GARAGE = `${need("GARAGE_ENDPOINT").replace(/\/$/, "")}/${process.env.GARAGE_BUCKET ?? "scripts"}`;
const s3 = new AwsClient({ accessKeyId: need("GARAGE_READ_KEY_ID"), secretAccessKey: need("GARAGE_READ_SECRET"), service: "s3", region: "garage" });
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function exists(id: string) {
  for (const ext of ["gh", "ghx"]) {
    const r = await s3.fetch(`${GARAGE}/${id}.${ext}`, { method: "HEAD" });
    if (r.ok) return true;
    if (r.status !== 404) throw new Error(`garage returned ${r.status}`);
  }
  return false;
}

const app = new Hono();

app.get("/scripts/:id", async (c) => {
  const id = c.req.param("id").toLowerCase();
  if (!GUID.test(id)) return c.json({ error: "id must be a GUID" }, 400);
  const token = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return c.json({ error: "missing bearer token" }, 401);
  try {
    await verifyWithJwks(token, { jwks_uri: JWKS_URL, allowedAlgorithms: ["RS256"], verification: { iss: ISSUER, aud: AUDIENCE } });
  } catch {
    return c.json({ error: "invalid token" }, 401);
  }
  return (await exists(id)) ? c.json({ ScriptId: id }) : c.json({ error: "not found" }, 404);
});

const port = Number(process.env.PORT ?? 8787);
serve({ fetch: app.fetch, port, hostname: "0.0.0.0" });
console.log(`mock provider on :${port}, scripts in ${GARAGE}`);
