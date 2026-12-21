import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { decodeText, hasAllowMarker, type SecretFinding } from "./secrets.js";

/**
 * Claude Code saves "Don't ask again" approvals as command strings under
 * `permissions.allow`. A command can carry a credential (for example an
 * `Authorization: Bearer …` header) that the ordinary secret rules do not
 * recognise, so those entries get a dedicated check of their own.
 *
 * This is not a new secret rule: it is a check on approved *commands* in these
 * two config files, kept separate from SECRET_RULES (which are tracked in
 * their own issues). The files are read only; they are never rewritten.
 */

/** The two files Claude Code reads settings from, in precedence order. */
export const CLAUDE_SETTINGS_FILES: readonly string[] = [
  ".claude/settings.local.json",
  ".claude/settings.json",
];

/** Settings are configuration, not content: bound what we parse. */
export const MAX_CLAUDE_SETTINGS_SIZE = 1024 * 1024;

/**
 * An inline Authorization credential is high-signal in an approved command and
 * is not covered by the general rules. Capture only to measure the value: the
 * command itself and the credential are never printed.
 */
const INLINE_AUTHORIZATION = /\bAuthorization\s*:\s*(Bearer|Basic)\s+([^\s"'`,;|&)]{8,})/i;

/** `$GITHUB_TOKEN`, `${TOKEN}` and `<YOUR_TOKEN>` are references, not secrets. */
const IS_REFERENCE = /^[$<]/;

export interface ClaudePermissionGroup {
  /** settings file, relative to the folder that was scanned */
  file: string;
  findings: SecretFinding[];
}

/**
 * Reads each settings file and checks every `permissions.allow` string as its
 * own unit. Findings carry the key path (`permissions.allow[0]`) in `entry`
 * instead of a line number, and a preview that contains neither the command
 * nor the credential. Environment-variable and placeholder references are not
 * findings, and `vefkit-allow` inside an entry accepts a known false positive.
 * A missing, unreadable, oversized or malformed file is skipped: the ordinary
 * file scan still applies the secret rules to its text.
 */
export function scanClaudePermissions(folder: string): ClaudePermissionGroup[] {
  const groups: ClaudePermissionGroup[] = [];
  for (const rel of CLAUDE_SETTINGS_FILES) {
    const abs = path.join(folder, rel);
    const stat = statSync(abs, { throwIfNoEntry: false });
    if (!stat || !stat.isFile() || stat.size > MAX_CLAUDE_SETTINGS_SIZE) continue;
    let text: string | null;
    try {
      text = decodeText(readFileSync(abs));
    } catch {
      continue;
    }
    if (text === null) continue;
    let settings: unknown;
    try {
      settings = JSON.parse(text);
    } catch {
      continue;
    }
    if (typeof settings !== "object" || settings === null || Array.isArray(settings)) continue;
    const permissions = (settings as Record<string, unknown>)["permissions"];
    if (typeof permissions !== "object" || permissions === null || Array.isArray(permissions)) continue;
    const allow = (permissions as Record<string, unknown>)["allow"];
    if (!Array.isArray(allow)) continue;

    const findings: SecretFinding[] = [];
    allow.forEach((entry, index) => {
      if (typeof entry !== "string") return;
      // An entry has no line number, so `vefkit-allow` in the entry string is
      // the per-entry way out for a known false positive.
      if (hasAllowMarker(entry)) return;
      const match = INLINE_AUTHORIZATION.exec(entry);
      if (!match) return;
      const [, scheme, value] = match;
      if (IS_REFERENCE.test(value!)) return;
      findings.push({
        rule: "claude-permission-allow",
        description: `Approved command embeds an inline Authorization ${scheme} credential`,
        line: 0,
        preview: `Authorization ${scheme} ******** (${value!.length} chars)`,
        entry: `permissions.allow[${index}]`,
      });
    });
    if (findings.length) groups.push({ file: rel, findings });
  }
  return groups;
}
