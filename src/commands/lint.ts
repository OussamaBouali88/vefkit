import { parseArgs } from "node:util";
import { ConfigError, JS_CONFIG_FILENAMES, loadConfig } from "../config.js";
import { discover } from "../lint/discover.js";
import { runRules } from "../lint/engine.js";
import { formatJson, formatText, totals, type LintReport } from "../lint/report.js";
import type { LintConfig } from "../lint/types.js";
import { LINT_RULES } from "../lint/rules/index.js";
import { parseFormat } from "../output.js";
import { lintSarif } from "../sarif.js";
import type { Command } from "./types.js";

function usageError(message: string): Error {
  return Object.assign(new Error(message), { code: "ERR_PARSE_ARGS_INVALID_OPTION_VALUE" });
}

/** The `lint` section of the config, or the defaults when the folder has no config file. */
async function lintConfig(cwd: string, explicit?: string): Promise<LintConfig> {
  try {
    return (await loadConfig(cwd, explicit)).lint ?? { rules: {} };
  } catch (err) {
    // lint works without a config. Only a file that was named, or one that is broken, is an error.
    const missing = err instanceof ConfigError && err.message.startsWith("no vefkit.config.json");
    if (explicit || !missing) throw err;
    return { rules: {} };
  }
}

export const lintCommand: Command = {
  name: "lint",
  summary: "Check the files that steer coding agents (CLAUDE.md, AGENTS.md, skills, .mcp.json)",
  usage: `Usage: vefkit lint [path...] [options]

Checks agent instruction and config files and reports file, line, rule and
message. Nothing is written. Without a path the current folder is checked.

Files: CLAUDE.md, CLAUDE.local.md and AGENTS.md at any depth, every SKILL.md,
every .mcp.json, and below a .claude folder settings.json, settings.local.json
and Markdown files. Folders are walked with the noise excludes (.git,
node_modules, build output); symlinks are never followed; files over 1 MB are
skipped and listed. A file named directly must be one of these.

Rules are switched off or changed under "lint.rules" in vefkit.config.json:
  { "lint": { "rules": { "no-secrets": "warning", "some-rule": "off" } } }
The config file is optional; ${JS_CONFIG_FILENAMES.join(" and ")} are read only with --config.

Options:
      --format <text|json|sarif>
                            report for people (default), one JSON document,
                            or SARIF 2.1.0 for code scanning
      --max-warnings <n>    exit 1 when there are more than n warnings
  -c, --config <path>       config file (default: ./vefkit.config.json, if present)
  -h, --help                show this help

Exit codes: 0 no errors, 1 an error finding or too many warnings,
            2 usage or config error.`,

  async run({ argv, cwd, log }) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        format: { type: "string" },
        "max-warnings": { type: "string" },
        config: { type: "string", short: "c" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      log(this.usage);
      return 0;
    }
    const format = parseFormat(values.format, ["text", "json", "sarif"]);
    let maxWarnings = Infinity;
    if (values["max-warnings"] !== undefined) {
      if (!/^\d+$/.test(values["max-warnings"])) {
        throw usageError(`--max-warnings must be a whole number (got "${values["max-warnings"]}")`);
      }
      maxWarnings = Number(values["max-warnings"]);
    }

    const config = await lintConfig(cwd, values.config);
    let found;
    try {
      found = discover(positionals.length ? positionals : ["."], cwd);
    } catch (err) {
      throw new ConfigError((err as Error).message);
    }
    const report: LintReport = {
      files: found.files.map((file) => file.rel),
      findings: runRules(found.files, config),
      skipped: found.skipped,
    };

    if (format === "json") {
      log(formatJson(report));
    } else if (format === "sarif") {
      log(lintSarif(report, LINT_RULES));
    } else if (report.files.length === 0 && report.skipped.length === 0) {
      log("Nothing to lint: no CLAUDE.md, AGENTS.md, SKILL.md, .mcp.json or .claude files here.");
    } else {
      for (const line of formatText(report)) log(line);
    }
    const { errors, warnings } = totals(report.findings);
    if (format === "text" && errors === 0 && warnings > maxWarnings) {
      log(`✗ ${warnings} warning${warnings === 1 ? "" : "s"}, more than --max-warnings ${maxWarnings}.`);
    }
    return errors > 0 || warnings > maxWarnings ? 1 : 0;
  },
};
