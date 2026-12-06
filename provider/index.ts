// Mock script provider: one endpoint that runs the whole signed-URL flow.
//   GET /scripts/:id            (Keycloak JWT)  -> { url: <signed link back to this endpoint> }
//   GET /scripts/:id?exp=&sig=  (no JWT)        -> the .gh/.ghx bytes
// Runs with plain `node provider/index.ts` (Node type stripping), in compose or on the host.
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

const port = Number(process.env.PORT ?? 8787);
serve({ fetch: app.fetch, port, hostname: "0.0.0.0" });
console.log(`mock provider on :${port}, serving ${DIR}`);
