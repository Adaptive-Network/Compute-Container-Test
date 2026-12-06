import assert from "node:assert/strict";
import { test } from "node:test";
import { checkUpload, MAX_UPLOAD_BYTES } from "./utils/upload.ts";

test("accepts .gh and .ghx, keeps the name, drops any path", () => {
  assert.deepEqual(checkUpload("Tower Facade.GH", 10), { fileName: "Tower Facade.GH", ext: "gh" });
  assert.deepEqual(checkUpload("C:\\defs\\roof.ghx", 10), { fileName: "roof.ghx", ext: "ghx" });
  assert.deepEqual(checkUpload("../../etc/a.gh", 10), { fileName: "a.gh", ext: "gh" });
});

test("refuses other types, empty, oversized and odd names", () => {
  for (const [name, size] of [["a.3dm", 10], ["a.gh.exe", 10], [undefined, 10], ["a.gh", 0], ["a.gh", MAX_UPLOAD_BYTES + 1], ["a\nb.gh", 10], [`${"x".repeat(200)}.gh`, 10]] as const)
    assert.ok("error" in checkUpload(name, size), `${String(name)} / ${size} should be refused`);
});
