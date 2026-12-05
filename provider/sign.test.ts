import assert from "node:assert/strict";
import { test } from "node:test";
import { sign, verify } from "./sign.ts";

const KEY = "test-key";
const ID = "3f2b8c1e-0000-4000-8000-000000000001";
const now = 1_800_000_000;

test("valid signature passes", () => {
  const exp = now + 60;
  assert.equal(verify(KEY, ID, String(exp), sign(KEY, ID, exp), now), true);
});

test("tampered signature, other id, or other key fails", () => {
  const exp = now + 60;
  const sig = sign(KEY, ID, exp);
  const flipped = (sig[0] === "a" ? "b" : "a") + sig.slice(1);
  assert.equal(verify(KEY, ID, String(exp), flipped, now), false);
  assert.equal(verify(KEY, ID.replace(/1$/, "2"), String(exp), sig, now), false);
  assert.equal(verify("other-key", ID, String(exp), sig, now), false);
  assert.equal(verify(KEY, ID, String(exp + 1), sig, now), false);
});

test("expired link and malformed input fail", () => {
  const exp = now - 1;
  assert.equal(verify(KEY, ID, String(exp), sign(KEY, ID, exp), now), false);
  assert.equal(verify(KEY, ID, undefined, "x", now), false);
  assert.equal(verify(KEY, ID, "12abc", sign(KEY, ID, 12), now), false);
});
