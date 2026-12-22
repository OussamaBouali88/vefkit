import { scanText } from "../../archive/secrets.js";
import type { LintRule } from "../types.js";

/**
 * The secret rules of `vefkit archive`, applied to agent files. The value is
 * never printed. Memory files have their own rule, `memory/no-secrets`, so one
 * secret is reported once.
 */
export const noSecrets: LintRule = {
  id: "no-secrets",
  severity: "error",
  description: "A credential is written in a skill, .mcp.json, settings or .claude Markdown file",
  kinds: ["skill", "mcp", "settings", "doc"],
  check(file) {
    return scanText(file.text).map((finding) => ({
      line: finding.line,
      message: `${finding.description} [${finding.rule}] ${finding.preview}; remove it from the file and rotate it`,
    }));
  },
};
