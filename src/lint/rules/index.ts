import type { LintRule } from "../types.js";
import { MEMORY_RULES } from "./memory.js";
import { noSecrets } from "./no-secrets.js";

/** Every built-in lint rule, in the order the README lists them. */
export const LINT_RULES: readonly LintRule[] = [noSecrets, ...MEMORY_RULES];
