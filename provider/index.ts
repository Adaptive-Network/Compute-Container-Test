// Mock script provider: one endpoint that runs the whole signed-URL flow.
//   GET /scripts/:id            (Keycloak JWT)  -> { url: <signed link back to this endpoint> }
//   GET /scripts/:id?exp=&sig=  (no JWT)        -> the .gh/.ghx bytes
//   POST /hooks/multisolve      (callback secret) -> mock multisolve callback receiver
//   GET  /hooks/deliveries      (Keycloak JWT)  -> callbacks received so far
// Runs with plain `node provider/index.ts` (Node type stripping), in compose or on the host.
import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { verifyWithJwks } from "hono/jwt";
import { sign, verify } from "./sign.ts";

const need = (k: string) => process.env[k] || (() => { throw new Error(`missing env var ${k}`); })();
const KEY = need("PROVIDER_SIGNING_KEY");
const PUBLIC_URL = need("PROVIDER_PUBLIC_URL").replace(/\/$/, "");
const JWKS_URL = need("PROVIDER_JWKS_URL");
const ISSUER = need("JWT_ISSUER");
const AUDIENCE = process.env.JWT_AUDIENCE ?? "rhino-api";
const DIR = process.env.SCRIPTS_DIR ?? fileURLToPath(new URL("./scripts", import.meta.url));
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LINK_TTL_SEC = 300;

const findScript = (id: string) => [".gh", ".ghx"].map((ext) => `${DIR}/${id}${ext}`).find(existsSync);

const app = new Hono();

app.get("/scripts/:id", async (c) => {
  const id = c.req.param("id").toLowerCase();
  if (!GUID.test(id)) return c.json({ error: "id must be a GUID" }, 400);
  const { exp, sig } = c.req.query();

  if (sig) {
    if (!verify(KEY, id, exp, sig)) return c.json({ error: "invalid or expired link" }, 403);
    const file = findScript(id);
    if (!file) return c.json({ error: "not found" }, 404);
    return c.body(await readFile(file), 200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${id}${file.endsWith(".ghx") ? ".ghx" : ".gh"}"`,
    });
  }

  const token = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return c.json({ error: "missing bearer token" }, 401);
  try {
    await verifyWithJwks(token, { jwks_uri: JWKS_URL, allowedAlgorithms: ["RS256"], verification: { iss: ISSUER, aud: AUDIENCE } });
  } catch {
    return c.json({ error: "invalid token" }, 401);
  }
  if (!findScript(id)) return c.json({ error: "not found" }, 404);
  const expires = Math.floor(Date.now() / 1000) + LINK_TTL_SEC;
  return c.json({ url: `${PUBLIC_URL}/scripts/${id}?exp=${expires}&sig=${sign(KEY, id, expires)}`, expiresAt: expires });
});

// ---- Mock callback receiver (stands in for your app's multisolve webhook) ----------------
// POST /hooks/multisolve: the sandbox firewall adds "Authorization: Bearer <CALLBACK_SECRET>";
// the VM itself never holds the secret. Deliveries are de-duplicated by X-Delivery-Id.
// GET /hooks/deliveries (Keycloak JWT): the last 50 deliveries, for checking a test run.
const CALLBACK_SECRET = process.env.CALLBACK_SECRET ?? "";
type Delivery = { at: string; deliveryId: string | null; duplicate: boolean; body: unknown };
const deliveries: Delivery[] = [];

const sameSecret = (given: string) => {
  const a = Buffer.from(given), b = Buffer.from(CALLBACK_SECRET);
  return CALLBACK_SECRET !== "" && a.length === b.length && timingSafeEqual(a, b);
};

app.post("/hooks/multisolve", async (c) => {
  const given = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!sameSecret(given)) return c.json({ error: "bad or missing callback secret" }, 401);
  const deliveryId = c.req.header("X-Delivery-Id") ?? null;
  const duplicate = deliveryId !== null && deliveries.some((d) => d.deliveryId === deliveryId);
  const body = await c.req.json().catch(() => null);
  deliveries.unshift({ at: new Date().toISOString(), deliveryId, duplicate, body });
  deliveries.length = Math.min(deliveries.length, 50);
  console.log(`callback ${deliveryId}${duplicate ? " (duplicate, ignored)" : ""}: ${JSON.stringify(body)}`);
  return c.json({ ok: true, duplicate });
});

app.get("/hooks/deliveries", async (c) => {
  const token = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return c.json({ error: "missing bearer token" }, 401);
  try {
    await verifyWithJwks(token, { jwks_uri: JWKS_URL, allowedAlgorithms: ["RS256"], verification: { iss: ISSUER, aud: AUDIENCE } });
  } catch {
    return c.json({ error: "invalid token" }, 401);
  }
  return c.json(deliveries);
});

const port = Number(process.env.PORT ?? 8787);
serve({ fetch: app.fetch, port, hostname: "0.0.0.0" });
console.log(`mock provider on :${port}, serving ${DIR}`);
