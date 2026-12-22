import { scanText } from "../../archive/secrets.js";
import type { LintRule } from "../types.js";

/**
 * The secret rules of `vefkit archive`, applied to agent files. The value is
 * never printed. Memory files and `.mcp.json` have their own rules
 * (`memory/no-secrets`, `mcp/hard-coded-secret`), so one secret is reported once.
 */
export const noSecrets: LintRule = {
  id: "no-secrets",
  severity: "error",
  description: "A credential is written in a skill, a settings file or a .claude Markdown file",
  kinds: ["skill", "settings", "doc"],
  check(file) {
    return scanText(file.text).map((finding) => ({
      line: finding.line,
      message: `${finding.description} [${finding.rule}] ${finding.preview}; remove it from the file and rotate it`,
    }));
  },
};
