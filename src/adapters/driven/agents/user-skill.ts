import { readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, relative, sep } from "node:path"
import type { UserSkill } from "../../../application/setup/ports.js"

const SKILL = "interlint-rules"
/** The skill as shipped with Interlint, found from this file as the OpenCode plugin is. */
const SKILL_SOURCE = join(import.meta.dirname, "..", "..", "..", "..", "skills", SKILL)

/** The skill for Codex, GitHub Copilot and OpenCode, which all read `~/.agents/skills`. */
export const sharedSkill = (): UserSkill => skillIn(".agents")

/** The skill for Claude Code, which reads only its own folder. */
export const claudeCodeSkill = (): UserSkill => skillIn(".claude")

/** The files are Interlint's own, so a copy of another version is replaced. */
function skillIn(agentDir: string): UserSkill {
  return {
    label: `~/${agentDir}/skills/${SKILL}`,
    dir: join(homedir(), agentDir, "skills", SKILL),
    files: () => skillPaths().map((path) => ({ path, content: readFileSync(join(SKILL_SOURCE, path), "utf8"), replace: true })),
  }
}

/** The skill's files, `/`-separated and in the same order on every machine. */
function skillPaths(): string[] {
  return readdirSync(SKILL_SOURCE, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(SKILL_SOURCE, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort()
}
