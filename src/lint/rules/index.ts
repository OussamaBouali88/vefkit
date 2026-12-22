import type { LintRule } from "../types.js";
import { noSecrets } from "./no-secrets.js";

/** Every built-in lint rule, in the order findings are reported for one line. */
export const LINT_RULES: readonly LintRule[] = [noSecrets];
