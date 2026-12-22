import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { commands } from "../src/commands/index.js";
import { lintCommand } from "../src/commands/lint.js";
import { ConfigError, parseConfig, parseLintConfig } from "../src/config.js";
import { classify, discover } from "../src/lint/discover.js";
import { runRules } from "../src/lint/engine.js";
import { formatJson, formatText } from "../src/lint/report.js";
import { LINT_RULES } from "../src/lint/rules/index.js";
import { positionAt, type LintFile, type LintRule } from "../src/lint/types.js";

const FAKE_TOKEN = "ghp" + "_" + "aB3dE6gH9".repeat(4);

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-lint-"));
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(dir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return dir;
}

async function run(cwd: string, argv: string[] = []): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const code = await lintCommand.run({ argv, cwd, log: (line) => lines.push(line) });
  return { code, lines };
}

const file = (rel: string, text: string, kind: LintFile["kind"] = "memory"): LintFile => ({
  abs: path.resolve("/project", rel), rel, kind, text, lines: text.split(/\r\n|\r|\n/),
});

test("lint is a registered command", () => {
  assert.ok(commands.includes(lintCommand));
});

test("a folder without agent files exits 0 and says there is nothing to lint", async () => {
  const dir = project({ "README.md": "# hi\n", "src/index.js": "x\n" });
  const { code, lines } = await run(dir);
  assert.equal(code, 0);
  assert.match(lines.join("\n"), /^Nothing to lint/);
  const json = JSON.parse((await run(dir, ["--format", "json"])).lines.join("\n")) as { files: string[]; findings: unknown[] };
  assert.deepEqual([json.files, json.findings], [[], []]);
});

test("classify knows the agent files and nothing else", () => {
  const kinds = Object.fromEntries(
    [
      "CLAUDE.md", "packages/api/CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "skills/review/SKILL.md", ".mcp.json",
      ".claude/settings.json", ".claude/settings.local.json", ".claude/commands/deploy.md", ".claude/agents/a/b.md",
      ".claude/settings.json.bak", ".claude/hooks/run.sh", ".claude", "docs/claude.md", "README.md", "mcp.json",
      "sub/.claude/settings/settings.json",
    ].map((rel) => [rel, classify(rel)]),
  );
  assert.deepEqual(kinds, {
    "CLAUDE.md": "memory", "packages/api/CLAUDE.md": "memory", "CLAUDE.local.md": "memory", "AGENTS.md": "memory",
    "skills/review/SKILL.md": "skill", ".mcp.json": "mcp",
    ".claude/settings.json": "settings", ".claude/settings.local.json": "settings",
    ".claude/commands/deploy.md": "doc", ".claude/agents/a/b.md": "doc",
    ".claude/settings.json.bak": null, ".claude/hooks/run.sh": null, ".claude": null, "docs/claude.md": null,
    "README.md": null, "mcp.json": null, "sub/.claude/settings/settings.json": null,
  });
});

test("discovery walks the folder, skips noise folders and symlinks, and sorts by path", { skip: process.platform === "win32" }, () => {
  const dir = project({
    "CLAUDE.md": "a\n", "pkg/AGENTS.md": "a\n", "skills/x/SKILL.md": "a\n", ".mcp.json": "{}", ".claude/settings.json": "{}",
    "node_modules/dep/CLAUDE.md": "ignored\n", ".git/CLAUDE.md": "ignored\n", "dist/AGENTS.md": "ignored\n",
    "outside/secret/CLAUDE.md": "linked\n",
  });
  symlinkSync(path.join(dir, "outside", "secret"), path.join(dir, "linked"));
  const found = discover(["."], dir);
  assert.deepEqual(found.files.map((f) => `${f.rel}:${f.kind}`), [
    ".claude/settings.json:settings", ".mcp.json:mcp", "CLAUDE.md:memory", "outside/secret/CLAUDE.md:memory",
    "pkg/AGENTS.md:memory", "skills/x/SKILL.md:skill",
  ]);
  // a file named directly, the same file twice, and a file lint does not know
  assert.deepEqual(discover(["CLAUDE.md", ".", ".claude/settings.json"], dir).files.length, 6);
  assert.deepEqual(discover(["pkg"], dir).files.map((f) => f.rel), ["pkg/AGENTS.md"]);
  assert.throws(() => discover(["outside/missing"], dir), /does not exist/);
  writeFileSync(path.join(dir, "notes.txt"), "x");
  assert.throws(() => discover(["notes.txt"], dir), /not an agent file/);
});

test("files over 1 MB and binary files are listed as not checked", async () => {
  const dir = project({ "CLAUDE.md": "x".repeat(1024 * 1024 + 1), "AGENTS.md": "\0binary" });
  const { code, lines } = await run(dir);
  assert.equal(code, 0);
  assert.ok(lines.includes("! CLAUDE.md was not checked (larger than 1 MB)"));
  assert.ok(lines.includes("! AGENTS.md was not checked (binary)"));
});

test("no-secrets works end to end in the text reporter, without printing the value", async () => {
  const dir = project({ ".claude/commands/deploy.md": `# Rules\n\nuse ${FAKE_TOKEN} for the API\n`, ".mcp.json": "{}" });
  const { code, lines } = await run(dir);
  assert.equal(code, 1);
  assert.equal(lines[0], ".claude/commands/deploy.md");
  assert.match(lines[1]!, /^  3:1  error    GitHub token \[github-token\] ghp_\*{8} \(40 chars\); .*  no-secrets$/);
  assert.equal(lines.at(-1), "✗ Lint: 1 error, 0 warnings in 1 of 2 files.");
  assert.ok(!lines.join("\n").includes(FAKE_TOKEN));
});

test("the JSON report has a pinned shape and is the only output", async () => {
  const dir = project({ ".claude/commands/deploy.md": `use ${FAKE_TOKEN}\n`, ".mcp.json": "{}" });
  const { code, lines } = await run(dir, ["--format", "json"]);
  assert.equal(code, 1);
  assert.equal(lines.length, 1);
  assert.ok(!lines[0]!.includes(FAKE_TOKEN));
  assert.deepEqual(JSON.parse(lines[0]!), {
    version: 1,
    files: [".claude/commands/deploy.md", ".mcp.json"],
    findings: [
      {
        file: ".claude/commands/deploy.md",
        line: 1,
        column: 1,
        severity: "error",
        rule: "no-secrets",
        message: "GitHub token [github-token] ghp_******** (40 chars); remove it from the file and rotate it",
        fixable: false,
      },
    ],
    skipped: [],
    errors: 1,
    warnings: 0,
  });
  // the README documents exactly these keys
  const readme = readFileSync("README.md", "utf8");
  for (const key of ["version", "files", "findings", "severity", "fixable", "skipped", "errors", "warnings"]) {
    assert.ok(readme.includes(`"${key}"`), `README does not document "${key}"`);
  }
});

test("the config switches a rule off or changes its severity, and --max-warnings sets the limit", async () => {
  const files = { ".claude/commands/deploy.md": `use ${FAKE_TOKEN}\n` };
  const off = project({ ...files, "vefkit.config.json": JSON.stringify({ lint: { rules: { "no-secrets": "off" } } }) });
  assert.deepEqual(await run(off), { code: 0, lines: ["✓ Lint: no findings in 1 file."] });

  const warn = project({ ...files, "vefkit.config.json": JSON.stringify({ lint: { rules: { "no-secrets": "warning" } } }) });
  const relaxed = await run(warn);
  assert.equal(relaxed.code, 0);
  assert.equal(relaxed.lines.at(-1), "! Lint: 0 errors, 1 warning in 1 of 1 file.");
  assert.equal((await run(warn, ["--max-warnings", "1"])).code, 0);
  const strict = await run(warn, ["--max-warnings", "0"]);
  assert.equal(strict.code, 1);
  assert.equal(strict.lines.at(-1), "✗ 1 warning, more than --max-warnings 0.");

  // a config named with --config must exist; a broken one in the folder is an error, not a silent default
  await assert.rejects(run(warn, ["--config", "nope.json"]), ConfigError);
  const broken = project({ ...files, "vefkit.config.json": "{ nope" });
  await assert.rejects(run(broken), /not valid JSON/);
});

test("usage errors: unknown format, bad --max-warnings, missing path", async () => {
  const dir = project({ "CLAUDE.md": "ok\n" });
  await assert.rejects(run(dir, ["--format", "xml"]), (err: Error & { code?: string }) => err.code?.startsWith("ERR_PARSE_ARGS") === true);
  await assert.rejects(run(dir, ["--max-warnings", "few"]), /whole number/);
  await assert.rejects(run(dir, ["missing"]), ConfigError);
});

test("parseLintConfig validates rule ids, severities and options", () => {
  assert.deepEqual(parseLintConfig({}), { rules: {} });
  assert.deepEqual(parseLintConfig({ rules: { "no-secrets": ["warning", { a: 1 }] } }), {
    rules: { "no-secrets": { severity: "warning", options: { a: 1 } } },
  });
  for (const [raw, message] of [
    [[], /must be an object/],
    [{ rule: {} }, /did you mean "rules"/],
    [{ rules: [] }, /lint\.rules must be an object/],
    [{ rules: { "no-secret": "off" } }, /did you mean "no-secrets"/],
    [{ rules: { "no-secrets": "fatal" } }, /"off", "warning" or "error"/],
    [{ rules: { "no-secrets": ["error", 3] } }, /options must be one object/],
    [{ rules: { "no-secrets": ["error", {}, {}] } }, /options must be one object/],
  ] as const) {
    assert.throws(() => parseLintConfig(raw), (err: Error) => err instanceof ConfigError && message.test(err.message), JSON.stringify(raw));
  }
  assert.deepEqual(parseConfig({ lint: { rules: {} } }, "/x/vefkit.config.json").lint, { rules: {} });
});

test("the engine runs a rule only on its kinds, applies severity and options, and sorts findings", () => {
  const seen: string[] = [];
  const rule: LintRule = {
    id: "demo",
    severity: "warning",
    description: "demo",
    kinds: ["memory"],
    check(f, ctx) {
      seen.push(f.rel);
      return [
        { line: 2, column: 3, message: `second ${String(ctx.options.word ?? "none")}` },
        { line: 1, message: "first", fix: { start: 0, end: 1, text: "" } },
      ];
    },
  };
  const files = [file("b/CLAUDE.md", "a\nb"), file(".mcp.json", "{}", "mcp"), file("a/CLAUDE.md", "a\nb")];
  const findings = runRules(files, { rules: { demo: { severity: "error", options: { word: "x" } } } }, [rule]);
  assert.deepEqual(seen, ["b/CLAUDE.md", "a/CLAUDE.md"]);
  assert.deepEqual(findings.map((f) => [f.file, f.line, f.column, f.severity, f.message, f.fix !== undefined]), [
    ["b/CLAUDE.md", 1, 1, "error", "first", true],
    ["b/CLAUDE.md", 2, 3, "error", "second x", false],
    ["a/CLAUDE.md", 1, 1, "error", "first", true],
    ["a/CLAUDE.md", 2, 3, "error", "second x", false],
  ]);
  assert.deepEqual(runRules(files, { rules: { demo: { severity: "off", options: {} } } }, [rule]), []);
  assert.equal(JSON.parse(formatJson({ files: [], findings, skipped: [] })).findings[0].fixable, true);
  assert.equal(formatText({ files: ["a"], findings: [], skipped: [] }).at(-1), "✓ Lint: no findings in 1 file.");
});

test("positionAt counts LF, CRLF and lone CR as one line break", () => {
  const text = "ab\ncd\r\nef\rgh";
  assert.deepEqual(positionAt(text, 0), { line: 1, column: 1 });
  assert.deepEqual(positionAt(text, text.indexOf("d")), { line: 2, column: 2 });
  assert.deepEqual(positionAt(text, text.indexOf("e")), { line: 3, column: 1 });
  assert.deepEqual(positionAt(text, text.indexOf("h")), { line: 4, column: 2 });
});

test("every rule has a unique kebab-case id, a description and at least one kind", () => {
  const ids = LINT_RULES.map((rule) => rule.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const rule of LINT_RULES) {
    assert.match(rule.id, /^(?:[a-z]+\/)?[a-z]+(?:-[a-z]+)*$/, rule.id);
    assert.ok(rule.description.length > 10 && rule.kinds.length > 0, rule.id);
  }
  // the schema offers completion for every rule id, and for nothing else
  const schema = JSON.parse(readFileSync("schema/vefkit.config.schema.json", "utf8")) as {
    properties: { lint: { properties: { rules: { properties: Record<string, unknown> } } } };
  };
  assert.deepEqual(Object.keys(schema.properties.lint.properties.rules.properties).sort(), [...ids].sort());
});
