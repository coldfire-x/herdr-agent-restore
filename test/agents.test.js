import { test } from "node:test";
import assert from "node:assert/strict";
import { resumeCommand } from "../lib/agents.js";
import { quote, commandLine } from "../lib/shell.js";

test("claude keeps permission flag", () => {
  assert.deepEqual(
    resumeCommand({ agent: "claude", session: "S", argv: ["/x/claude", "--dangerously-skip-permissions", "fix the bug"] }),
    ["claude", "--dangerously-skip-permissions", "--resume", "S"],
  );
});

test("claude drops old resume", () => {
  assert.deepEqual(
    resumeCommand({ agent: "claude", session: "S", argv: ["claude", "--resume", "OLD", "--model", "opus"] }),
    ["claude", "--model", "opus", "--resume", "S"],
  );
});

test("claude takes one value of a variadic flag", () => {
  assert.deepEqual(
    resumeCommand({ agent: "claude", session: "S", argv: ["claude", "--add-dir", "/a", "do it", "--mcp-config=/m.json"] }),
    ["claude", "--add-dir", "/a", "--mcp-config=/m.json", "--resume", "S"],
  );
});

test("codex resume form", () => {
  assert.deepEqual(
    resumeCommand({ agent: "codex", session: "S", argv: ["node", "/x/codex", "--no-daemon", "-m", "gpt-5", "--yolo-unknown", "hi"] }),
    ["codex", "resume", "--no-daemon", "-m", "gpt-5", "S"],
  );
});

test("codex drops an earlier resume and keeps config overrides", () => {
  assert.deepEqual(
    resumeCommand({ agent: "codex", session: "S", argv: ["codex", "resume", "--no-daemon", "-c", "a=1", "--search", "OLD"] }),
    ["codex", "resume", "--no-daemon", "-c", "a=1", "--search", "S"],
  );
});

test("agy equals form", () => {
  assert.deepEqual(
    resumeCommand({ agent: "agy", session: "S", argv: ["agy", "--mode=auto", "-c"] }),
    ["agy", "--mode=auto", "--conversation", "S"],
  );
});

test("agy strips the interactive prompt with its value", () => {
  assert.deepEqual(
    resumeCommand({ agent: "agy", session: "S", argv: ["agy", "-i", "--model", "--prompt-interactive=x", "--sandbox"] }),
    ["agy", "--sandbox", "--conversation", "S"],
  );
});

test("quote", () => {
  assert.equal(commandLine(["claude", "--resume", "a'b"]), "claude --resume 'a'\\''b'");
  assert.equal(quote(""), "''");
  assert.equal(quote("a b"), "'a b'");
  assert.equal(quote("--model=opus"), "--model=opus");
});

test("refuses unsafe session ids", () => {
  for (const session of ["a b", "x\u001b[2J", "$(id)", "a;b", "", "a\nb", undefined]) {
    assert.equal(resumeCommand({ agent: "claude", session, argv: ["claude"] }), null, JSON.stringify(session));
  }
  assert.deepEqual(resumeCommand({ agent: "codex", session: "019a-x_1.2", argv: [] }), ["codex", "resume", "--no-daemon", "019a-x_1.2"]);
});

test("refuses kept values with control characters", () => {
  for (const bad of ["opus\r", "a\u0003b", "x\u007f", "\u001b[A"]) {
    assert.equal(resumeCommand({ agent: "claude", session: "S", argv: ["claude", "--model", bad] }), null, JSON.stringify(bad));
    assert.equal(resumeCommand({ agent: "agy", session: "S", argv: ["agy", `--mode=${bad}`] }), null, JSON.stringify(bad));
  }
});

test("dropped words may hold control characters", () => {
  assert.deepEqual(resumeCommand({ agent: "claude", session: "S", argv: ["claude", "fix\u001b[2J"] }), ["claude", "--resume", "S"]);
});

test("quote words with a special first character", () => {
  assert.equal(commandLine(["=x"]), "'=x'");
  assert.equal(quote("~/x"), "'~/x'");
  assert.equal(quote("%1"), "'%1'");
  assert.equal(quote("@a"), "'@a'");
  for (const ok of ["-m", "/a/b", ".x", "_y", "a=b", "x@y:1,2"]) assert.equal(quote(ok), ok);
});
