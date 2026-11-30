import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APPEND_LOG, LOG_LINES } from "../lib/log.js";

const append = (dir, line) => {
  const r = spawnSync("sh", ["-c", APPEND_LOG, "sh", dir, line], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
};

test("mod errors log keeps the last 200 lines", () => {
  const dir = mkdtempSync(join(tmpdir(), "ar-log-"));
  try {
    const sub = join(dir, "state");
    append(sub, "first");
    assert.equal(readFileSync(join(sub, "errors.log"), "utf8"), "first\n");
    writeFileSync(join(sub, "errors.log"), Array.from({ length: 250 }, (_, i) => `old ${i}\n`).join(""));
    append(sub, "new");
    const lines = readFileSync(join(sub, "errors.log"), "utf8").trimEnd().split("\n");
    assert.equal(LOG_LINES, 200);
    assert.equal(lines.length, 200);
    assert.equal(lines[0], "old 51");
    assert.equal(lines[199], "new");
    assert.deepEqual(readdirSync(sub), ["errors.log"], "no temp file left");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
