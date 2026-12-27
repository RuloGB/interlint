import { readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import type { AgentFiles } from "../../../application/setup/ports.js"
import { claudeCodeSettingsFiles } from "./claude-code-settings.js"

/** The skill as shipped with Interlint, found from this file as the OpenCode plugin is. */
const SKILL_SOURCE = join(import.meta.dirname, "..", "..", "..", "..", "integrations", "claude-code", "interlint-rules")
/** Claude Code loads the project's skills from `.claude/skills/<name>/SKILL.md`. */
const SKILL_TARGET = ".claude/skills/interlint-rules"

/**
 * The hooks in the project's settings, and the `interlint-rules` skill. The skill is Interlint's own, so a copy of
 * another version is replaced: it never proposes an option the installed Interlint does not have.
 */
export const claudeCodeFiles: AgentFiles = (projectDir) => [
  ...claudeCodeSettingsFiles(projectDir),
  ...skillPaths().map((path) => ({
    path: `${SKILL_TARGET}/${path}`,
    content: readFileSync(join(SKILL_SOURCE, path), "utf8"),
    replace: true,
  })),
]

/** The skill's files, `/`-separated and in the same order on every machine. */
function skillPaths(): string[] {
  return readdirSync(SKILL_SOURCE, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(SKILL_SOURCE, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort()
}
