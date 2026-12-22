import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { runArchive } from "../src/archive/run.js";
import { ConfigError, parseArchiveConfig } from "../src/config.js";
import { folderFromEnv, PRESET_NAMES, PresetError, resolvePreset } from "../src/presets.js";

const HOME = path.resolve("/home/tester");
const BASE = path.resolve("/work/archive");
const parse = (source: object, env: NodeJS.ProcessEnv = {}) =>
  parseArchiveConfig({ sources: [source] }, BASE, HOME, env).sources[0]!;

test("claude-code preset: the default folder, CLAUDE_CONFIG_DIR, and an empty value that counts as unset", () => {
  const fallback = path.join(HOME, ".claude", "projects");
  assert.deepEqual(resolvePreset("claude-code", HOME, {}), { from: fallback, sessionFormat: "claude-code", origin: "default folder" });
  assert.equal(resolvePreset("claude-code", HOME, { CLAUDE_CONFIG_DIR: "" }).from, fallback);
  assert.equal(resolvePreset("claude-code", HOME, { CLAUDE_CONFIG_DIR: "  " }).from, fallback);
  const moved = path.resolve("/data/claude");
  assert.deepEqual(resolvePreset("claude-code", HOME, { CLAUDE_CONFIG_DIR: moved }), {
    from: path.join(moved, "projects"),
    sessionFormat: "claude-code",
    origin: "CLAUDE_CONFIG_DIR",
  });
  // "~" in the variable is expanded
  assert.equal(resolvePreset("claude-code", HOME, { CLAUDE_CONFIG_DIR: "~/cfg" }).from, path.join(HOME, "cfg", "projects"));
  assert.equal(folderFromEnv("X", { X: "~" }, HOME), HOME);
  // a relative value is rejected with a message that names the variable
  assert.throws(
    () => resolvePreset("claude-code", HOME, { CLAUDE_CONFIG_DIR: "relative/dir" }),
    (err: Error) => err instanceof PresetError && /CLAUDE_CONFIG_DIR is "relative\/dir", a relative path/.test(err.message),
  );
});

test("a preset source becomes a Markdown session source with the resolved folder", () => {
  const source = parse({ preset: "claude-code", to: "claude-code", toolResultLines: 5 });
  assert.deepEqual(source, {
    from: path.join(HOME, ".claude", "projects"),
    to: "claude-code",
    area: "claude-code",
    preset: "claude-code preset, default folder",
    sessions: "markdown",
    sessionFormat: "claude-code",
    toolResultLines: 5,
  });
  const moved = parse({ preset: "claude-code", to: "c" }, { CLAUDE_CONFIG_DIR: path.resolve("/data/claude") });
  assert.deepEqual([moved.from, moved.preset], [path.resolve("/data/claude/projects"), "claude-code preset, CLAUDE_CONFIG_DIR"]);
});

test("preset config errors name the field", () => {
  for (const [source, env, message] of [
    [{ preset: "claude-code", from: "~/x", to: "a" }, {}, /archive\.sources\[0\] has both "from" and "preset"/],
    [{ preset: "claude", to: "a" }, {}, /preset must be one of: claude-code/],
    [{ preset: "claude-cod", to: "a" }, {}, /did you mean "claude-code"\?/],
    [{ preset: "codex", to: "a" }, {}, /preset must be one of: claude-code/],
    [{ preset: 5, to: "a" }, {}, /preset must be one of/],
    [{ preset: "claude-code", to: "a", sessions: "markdown" }, {}, /a preset sets "sessions" and "sessionFormat" itself/],
    [{ preset: "claude-code", to: "a" }, { CLAUDE_CONFIG_DIR: "cfg" }, /preset "claude-code": CLAUDE_CONFIG_DIR is "cfg", a relative path/],
    [{ to: "a" }, {}, /archive\.sources\[0\]\.from must be a path string/],
  ] as const) {
    assert.throws(() => parse(source, env), (err: Error) => err instanceof ConfigError && message.test(err.message), JSON.stringify(source));
  }
  assert.deepEqual([...PRESET_NAMES], ["claude-code"]);
});

test("a dry run prints the folder the preset resolved, and a missing tool folder is skipped with a note", () => {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-preset-"));
  const home = path.join(root, "home");
  const repo = path.join(root, "archive");
  mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  const projects = path.join(home, "cfg", "projects");
  mkdirSync(path.join(projects, "-work-demo"), { recursive: true });
  const record = { type: "user", sessionId: "s1", timestamp: "2026-12-01T10:00:00.000Z", message: { role: "user", content: "Rename the logo file" } };
  writeFileSync(path.join(projects, "-work-demo", "s1.jsonl"), JSON.stringify(record) + "\n");
  mkdirSync(path.join(root, "notes"));
  writeFileSync(path.join(root, "notes", "a.md"), "x\n");

  const sources = [{ preset: "claude-code", to: "claude-code" }, { from: path.join(root, "notes"), to: "notes" }];
  const lines: string[] = [];
  const found = parseArchiveConfig({ sources }, repo, home, { CLAUDE_CONFIG_DIR: path.join(home, "cfg") });
  runArchive(found, { dryRun: true }, (line) => lines.push(line));
  const line = lines.find((l) => l.includes("claude-code/"))!;
  assert.ok(line.startsWith(`✓ ${projects} (claude-code preset, CLAUDE_CONFIG_DIR) → claude-code/  +`), line);
  assert.ok(lines.some((l) => l.includes("-work-demo/s1.session.md")));

  lines.length = 0;
  const absent = parseArchiveConfig({ sources }, repo, home, {});
  runArchive(absent, { dryRun: true }, (l) => lines.push(l));
  assert.ok(
    lines.includes(`- ${path.join(home, ".claude", "projects")} (claude-code preset, default folder) → claude-code/  skipped (source folder missing)`),
    lines.join("\n"),
  );
});

test("the README documents the preset and CLAUDE_CONFIG_DIR", () => {
  const readme = readFileSync("README.md", "utf8");
  assert.match(readme, /"preset": "claude-code"/);
  assert.match(readme, /### Source presets[\s\S]*CLAUDE_CONFIG_DIR/);
});
