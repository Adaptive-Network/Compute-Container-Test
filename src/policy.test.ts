import assert from "node:assert/strict";
import { test } from "node:test";
import * as P from "./policy.ts";

const ID = "3F2B8C1E-0000-4000-8000-000000000001";

test("stage names are lowercase, valid and within 128 chars", () => {
  const pkgs = [{ name: "Pufferfish", version: "3.0.0" }];
  for (const n of [P.names.base("v1"), P.names.script("v1", ID), P.names.image("v1", ID, pkgs), P.names.run("wrun_01ABC")]) {
    assert.match(n, /^[a-z0-9_-]+$/);
    assert.ok(n.length <= 128);
  }
});

test("plugins hash ignores order and changes with versions", () => {
  const a = { name: "A", version: "1" }, b = { name: "B", version: "2" };
  assert.equal(P.pluginsHash([a, b]), P.pluginsHash([b, a]));
  assert.notEqual(P.pluginsHash([a]), P.pluginsHash([{ ...a, version: "1.1" }]));
});

test("script policy injects the JWT on the provider host even when it is also a download host", () => {
  const policy = P.scriptPolicy("https://rhino-dev.x.ts.net", ["rhino-dev.x.ts.net", "bucket.s3.amazonaws.com"], "jwt123") as { allow: Record<string, unknown[]> };
  assert.deepEqual(policy.allow["rhino-dev.x.ts.net"], [{ transform: [{ headers: { Authorization: "Bearer jwt123" } }] }]);
  assert.deepEqual(policy.allow["bucket.s3.amazonaws.com"], []);
});

test("provider host drops the port (rules match the TLS hostname)", () => {
  const policy = P.scriptPolicy("https://rhino-dev.x.ts.net:8443/api", [], "t") as { allow: Record<string, unknown> };
  assert.deepEqual(Object.keys(policy.allow), ["rhino-dev.x.ts.net"]);
});

test("solve policy is deny-all with no hosts, allow-list otherwise", () => {
  assert.equal(P.solvePolicy([]), "deny-all");
  assert.deepEqual(P.solvePolicy(["license.mcneel.com"]), { allow: { "license.mcneel.com": [] } });
});

test("plugins policy only allows the Yak hosts", () => {
  assert.deepEqual(Object.keys((P.pluginsPolicy() as { allow: object }).allow), P.YAK_HOSTS);
});

test("hosts() splits and trims", () => {
  assert.deepEqual(P.hosts(" a.com, b.com ,,"), ["a.com", "b.com"]);
  assert.deepEqual(P.hosts(undefined), []);
});

test("image keys carry the base version and read back", () => {
  const pkgs = [{ name: "A", version: "1" }];
  const key = P.names.image("v4", ID, pkgs);
  assert.match(key, /^s3-v4-/);
  assert.notEqual(key, P.names.image("v5", ID, pkgs));
  assert.deepEqual(P.parseImageKey(key), { version: "v4", scriptId: ID.toLowerCase(), pluginsHash: P.pluginsHash(pkgs) });
  assert.equal(P.scriptIdOf(key), ID.toLowerCase());
  assert.equal(P.scriptIdOf(`s3-${ID.toLowerCase()}-abcdefabcdef`), null); // old format, no version
  assert.equal(P.scriptIdOf(P.names.script("v4", ID)), null);
  assert.equal(P.scriptIdOf(42), null);
});

test("script snapshots differ per base version", () => {
  assert.equal(P.names.script("v4", ID), `s2-v4-${ID.toLowerCase()}`);
  assert.notEqual(P.names.script("v4", ID), P.names.script("v5", ID));
});

test("BASE_VERSION pattern", () => {
  for (const ok of ["v1", "v42", "2026a"]) assert.match(ok, P.BASE_VERSION);
  for (const bad of ["", "V1", "v-1", "v_1", "a".repeat(17)]) assert.doesNotMatch(bad, P.BASE_VERSION);
});

test("run names are valid sandbox names", () => {
  assert.match(P.names.run("wrun_01M93W5WVJMYP78ZABJX4FBFBC"), /^[a-z0-9_-]+$/);
});
