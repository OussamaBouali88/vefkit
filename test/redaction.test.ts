import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { GitError, pullRebase, stagedBytes } from "../src/archive/git.js";
import { runArchive } from "../src/archive/run.js";
import { SECRET_RULES, scanText, type SecretRule } from "../src/archive/secrets.js";
import { ConfigError, findConfigFile, parseConfig, type ArchiveConfig } from "../src/config.js";
import { archiveReport } from "../src/output.js";
import { archiveSarif } from "../src/sarif.js";
import { assertNoSecretInOutput } from "./helpers/no-secret-output.js";

// All fixtures are assembled from pieces at runtime so no token-shaped string
// sits in this repository (see CONTRIBUTING.md).
const rep = (chars: string, n: number) => chars.repeat(Math.ceil(n / chars.length)).slice(0, n);
const MIXED = "aB3dE5gH7jK9mN1pQ";

interface RuleSample {
  /** one line of text that holds the secret exactly once */
  line: string;
  /** the value the scanner captures (the match, or the captured group) */
  secret: string;
}

function buildSamples(): Record<string, RuleSample> {
  const whole = (line: string): RuleSample => ({ line, secret: line });
  const urlPassword = rep(MIXED, 16);
  const genericValue = rep(MIXED, 24);
  const discordToken = rep(MIXED + "_-", 68);
  const awsSecret = rep("wJalrXUtnFEMI/K7MDENG+bPxRfiCY", 40);
  const curlPassword = rep(MIXED, 18);
  const bearerToken = rep(MIXED + "._~", 40);
  const slackWebhook =
    "https://" + "hooks.slack.com" + "/services/" + "T" + rep(MIXED, 12) + "/B" + rep(MIXED, 12) + "/" + rep(MIXED, 24);
  return {
    "private-key": whole(`-----BEGIN ${"RSA"} PRIVATE KEY-----`),
    "aws-access-key": whole("AKIA" + rep("Q7ZX2M4N", 16)),
    "aws-secret-key": { line: `aws_secret_access_key = "${awsSecret}"`, secret: awsSecret },
    "github-token": whole("ghp" + "_" + rep(MIXED, 36)),
    "anthropic-key": whole("sk-" + "ant-" + "api03-" + rep(MIXED, 40)),
    "openai-key": whole("sk-" + "proj-" + rep(MIXED, 40)),
    "google-api-key": whole("AIza" + rep(MIXED, 35)),
    "slack-token": whole("xox" + "b-" + "1234567890-" + rep(MIXED, 20)),
    "slack-webhook": { line: slackWebhook, secret: slackWebhook },
    "discord-webhook": {
      line: "https://" + "discord.com" + "/api/webhooks/" + "123456789012345678/" + discordToken,
      secret: discordToken,
    },
    "stripe-key": whole("sk_" + "live_" + rep(MIXED, 24)),
    "npm-token": whole("npm" + "_" + rep(MIXED, 36)),
    "twilio-key": whole("S" + "K" + rep("a1b2c3d4e5f6", 32)),
    "telegram-bot-token": whole("123456789" + ":" + rep(MIXED + "_-", 35)),
    jwt: whole("eyJ" + rep(MIXED, 20) + "." + "eyJ" + rep(MIXED, 30) + "." + rep(MIXED, 30)),
    "openrouter-key": whole("sk-" + "or-v1-" + rep("0a1b2c3d4e5f6789", 64)),
    "replicate-token": whole("r8" + "_" + rep(MIXED, 37)),
    "sendgrid-key": whole("SG" + "." + rep(MIXED + "_-", 22) + "." + rep(MIXED + "_-", 43)),
    "curl-user-password": {
      line: "curl -u " + "admin:" + curlPassword + " https://api.internal/v1/jobs",
      secret: curlPassword,
    },
    "bearer-token": {
      line: "Authorization: " + "Bearer " + bearerToken,
      secret: bearerToken,
    },
    "url-credentials": {
      line: "DATABASE_URL=" + "postgres://" + "admin:" + urlPassword + "@" + "db.internal:5432/app",
      secret: urlPassword,
    },
    "generic-secret": { line: `const apiKey = "${genericValue}";`, secret: genericValue },
  };
}

const samples = buildSamples();
const allowedPrefix = (rule: SecretRule, secret: string): string =>
  rule.previewPrefix && secret.startsWith(rule.previewPrefix) ? rule.previewPrefix : "";

function setup(sample: RuleSample): { repo: string; notes: string; configFile: string } {
  const root = mkdtempSync(path.join(tmpdir(), "vefkit-redaction-"));
  const repo = path.join(root, "archive");
  const notes = path.join(root, "notes");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  mkdirSync(notes);
  writeFileSync(path.join(notes, "note.md"), `first line\n${sample.line}\nlast line\n`);
  const configFile = path.join(repo, "vefkit.config.json");
  writeFileSync(configFile, JSON.stringify({ archive: { sources: [{ from: notes, to: "notes" }] } }));
  return { repo, notes, configFile };
}

test("every built-in rule has a redaction sample", () => {
  assert.deepEqual(Object.keys(samples).sort(), SECRET_RULES.map((r) => r.id).sort());
  for (const rule of SECRET_RULES) {
    const sample = samples[rule.id]!;
    const findings = scanText(sample.line);
    assert.equal(findings.length, 1, `${rule.id}: ${JSON.stringify(findings)}`);
    assert.equal(findings[0]!.rule, rule.id);
    const prefix = allowedPrefix(rule, sample.secret);
    assert.equal(findings[0]!.preview, `${prefix}${"*".repeat(8)} (${sample.secret.length} chars)`, rule.id);
    assertNoSecretInOutput([findings[0]!.preview], sample.secret, prefix);
  }
  for (const id of [
    "generic-secret",
    "url-credentials",
    "private-key",
    "discord-webhook",
    "telegram-bot-token",
    "aws-secret-key",
    "curl-user-password",
    "bearer-token",
  ]) {
    const rule = SECRET_RULES.find((r) => r.id === id);
    assert.ok(rule, id);
    assert.equal(rule.previewPrefix, undefined, `${id} must not reveal a prefix`);
  }
});

test("every rule in every runArchive mode shows at most its public prefix", () => {
  const modes = [{ verbose: true }, { dryRun: true }, {}] as const;
  for (const rule of SECRET_RULES) {
    const sample = samples[rule.id]!;
    const prefix = allowedPrefix(rule, sample.secret);
    const { configFile } = setup(sample);
    const config = parseConfig(JSON.parse(readFileSync(configFile, "utf8")), configFile).archive as ArchiveConfig;
    for (const options of modes) {
      const lines: string[] = [];
      const result = runArchive(config, options, (line) => lines.push(line));
      assert.equal(result.status, "blocked", `${rule.id} ${JSON.stringify(options)}: ${result.status}`);
      assert.ok(lines.some((line) => line.includes(`[${rule.id}]`)), `${rule.id} ${JSON.stringify(options)}: no finding printed`);
      assertNoSecretInOutput(lines, sample.secret, prefix);
      // JSON and SARIF reuse the same assertion helper.
      assertNoSecretInOutput([JSON.stringify(archiveReport(result))], sample.secret, prefix);
      assertNoSecretInOutput([archiveSarif(result, SECRET_RULES)], sample.secret, prefix);
    }
  }
});

test("config and git error messages never print a secret in a path or message", () => {
  for (const rule of SECRET_RULES) {
    const sample = samples[rule.id]!;
    const { repo, notes } = setup(sample);
    // The secret appears in its natural form (as in a file or a URL), so the
    // rules can recognize it inside a path or an error message.
    const configErrorCases: (() => unknown)[] = [
      () => findConfigFile(notes, path.join(notes, sample.line, "vefkit.config.json")),
      () =>
        parseConfig(
          { archive: { sources: [{ from: notes, to: `../${sample.line}` }] } },
          path.join(repo, "vefkit.config.json"),
        ),
      () => {
        throw new ConfigError(`could not read ${path.join(repo, sample.line)}`);
      },
    ];
    for (const run of configErrorCases) {
      assert.throws(run, (err: unknown) => {
        assert.ok(err instanceof ConfigError, String(err));
        assertNoSecretInOutput([err.message], sample.secret);
        return true;
      }, rule.id);
    }

    // A local remote whose path holds the secret: git's own stderr echoes it.
    execFileSync("git", ["remote", "add", "origin", path.join(repo, sample.line)], { cwd: repo });
    const gitErrorCases: (() => unknown)[] = [
      () => pullRebase(repo),
      () => stagedBytes(repo, sample.line),
      () => {
        throw new GitError(`git commit failed: fatal: pathspec '${sample.line}' did not match any files`);
      },
    ];
    for (const run of gitErrorCases) {
      assert.throws(run, (err: unknown) => {
        assert.ok(err instanceof GitError, String(err));
        assertNoSecretInOutput([err.message], sample.secret);
        return true;
      }, rule.id);
    }
  }
});
