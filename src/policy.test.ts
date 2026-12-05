import assert from "node:assert/strict";
import { test } from "node:test";
import * as P from "./policy.ts";

const ID = "3F2B8C1E-0000-4000-8000-000000000001";

test("stage names are lowercase, valid and within 128 chars", () => {
  const pkgs = [{ name: "Pufferfish", version: "3.0.0" }];
  for (const n of [P.names.base("v1"), P.names.script(ID), P.names.image(ID, pkgs)]) {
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

test("callback policy only allows the callback host, with the secret", () => {
  assert.deepEqual(P.callbackPolicy("https://app.example.com/hooks/x", "s3cret"), {
    allow: { "app.example.com": [{ transform: [{ headers: { Authorization: "Bearer s3cret" } }] }] },
  });
});

test("hosts() splits and trims", () => {
  assert.deepEqual(P.hosts(" a.com, b.com ,,"), ["a.com", "b.com"]);
  assert.deepEqual(P.hosts(undefined), []);
});

test("payload validation reports every problem", () => {
  const io = { Inputs: [{ Name: "Radius", AtLeast: 1, AtMost: 1 }, { Name: "Points", AtLeast: 1, AtMost: 2147483647 }, { Name: "Optional", AtLeast: 0, AtMost: 1 }] };
  const tree = (n: number) => ({ "{0}": Array.from({ length: n }, () => ({ type: "System.Double", data: "1" })) });

  assert.deepEqual(P.validatePayload(io, { values: [{ ParamName: "Radius", InnerTree: tree(1) }, { ParamName: "Points", InnerTree: tree(5) }] }), []);
  assert.deepEqual(P.validatePayload(io, {}), ["payload.values must be an array"]);
  assert.deepEqual(P.validatePayload(io, { values: [{ ParamName: "Radius", InnerTree: tree(2) }, { ParamName: "Nope", InnerTree: tree(1) }] }), [
    "Radius: allows at most 1 item(s), got 2",
    "unknown input: Nope",
    "missing input: Points",
  ]);
});
