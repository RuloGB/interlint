import type { Check } from "../../domain/check.js"
import { npmChecks, npmProtected, projectChecks, projectProtected } from "../../domain/check-plan.js"
import { MAVEN_DAEMON } from "../../domain/maven-command.js"
import type { ExecutableLookup, SetUpProjects } from "../checking/ports.js"
import type {
  AgentFiles,
  ConfigFile,
  MavenProject,
  NpmProject,
  NpmProjectScanner,
  PlannedFile,
  ProjectFiles,
  ProjectScanner,
  ScannedProject,
  UserSkill,
} from "./ports.js"

export const AGENTS = ["opencode", "claude-code", "copilot", "codex"] as const
export type Agent = (typeof AGENTS)[number]

/** The agents as their users know them. */
export const AGENT_NAMES: Record<Agent, string> = {
  opencode: "OpenCode",
  "claude-code": "Claude Code",
  copilot: "GitHub Copilot",
  codex: "Codex",
}

export interface InitDeps {
  scan: ProjectScanner
  scanNpm: NpmProjectScanner
  files: ProjectFiles
  config: ConfigFile
  agents: Record<Agent, AgentFiles>
  skills: Record<Agent, () => UserSkill>
  hasExecutable: ExecutableLookup
  setUps: Pick<SetUpProjects, "has" | "remove">
}

export interface InitRequest {
  agent: Agent
  /** Replaces a different config file, and starts over in a project that lost it. */
  force: boolean
}

/** What became of the `interlint-rules` skill. `failure` says why it could not be written. */
export type SkillResult = { label: string } & ({ status: "written" | "unchanged" } | { status: "failed"; failure: string })

export type InitResult =
  /** No Maven project and no npm project with a linter was found, so nothing was written. */
  | { status: "no-project"; unreadable: string[] }
  | {
      status: "written"
      projects: ScannedProject[]
      /** Empty when no project has a linter Interlint knows: the `interlint-rules` skill can create the checks. */
      checks: Check[]
      written: string[]
      unchanged: string[]
      /** The user's config, left as it is while the agent's files were updated. */
      kept: string[]
      /** The project had a config and there is none now, nor a check to write, so the agents' hooks report it. */
      lost: boolean
      /** The `package.json` files that could not be read, next to a linter's configuration. */
      unreadable: string[]
      skill: SkillResult
      daemonOnPath: boolean
    }

/**
 * Detects the checks of the project, or of each project below it, and writes them with the agent's files.
 * A different config is kept and the agent's files are still written, so they can be updated after the user edits it.
 * Without a check to write, the agent's files and the skill are installed all the same and no config is written: the
 * skill writes it with the checks it creates, and the agent's hooks do nothing until then.
 */
export function initProject(projectDir: string, { agent, force }: InitRequest, deps: InitDeps): InitResult {
  const npm = deps.scanNpm(projectDir)
  const projects = scannedProjects(deps.scan(projectDir), npm.projects)
  const checks = projects.flatMap(checksOf)
  // npm projects are looked for only without a pom.xml at the root, which the Maven scanner then gives alone.
  if (checks.length === 0 && npm.searched && projects[0]?.dir === undefined) {
    return { status: "no-project", unreadable: npm.unreadable }
  }

  const protectedFiles = [...new Set(projects.filter((project) => checksOf(project).length > 0).flatMap(protectedOf))]
  const content = deps.config.render({ checks, ...(protectedFiles.length === 0 ? {} : { protected: protectedFiles }) })
  const config: PlannedFile = { path: deps.config.path, content, replace: force }
  const agentFiles = deps.agents[agent](projectDir)
  const configState = deps.files.stateOf(projectDir, config)
  // Without a check to write, the config that is there, such as the skill's, is never replaced.
  const keepConfig = checks.length === 0 ? configState !== "new" : configState === "conflict"
  // Only the config can be a conflict: every agent's file is planned with `replace`.
  const files = keepConfig || checks.length === 0 ? agentFiles : [config, ...agentFiles]
  const states = files.map((file) => deps.files.stateOf(projectDir, file))
  files.forEach((file, index) => {
    if (states[index] !== "unchanged") deps.files.write(projectDir, file)
  })

  const withoutConfig = checks.length === 0 && configState === "new"
  // Only when the user asks: an agent that deleted the config would silence the hooks with a plain init.
  if (withoutConfig && force) deps.setUps.remove(projectDir)

  return {
    status: "written",
    projects,
    checks,
    written: files.filter((_, index) => states[index] !== "unchanged").map((file) => file.path),
    unchanged: files.filter((_, index) => states[index] === "unchanged").map((file) => file.path),
    kept: keepConfig ? [config.path] : [],
    lost: withoutConfig && deps.setUps.has(projectDir),
    unreadable: npm.unreadable,
    skill: installSkill(deps.skills[agent](), deps.files),
    daemonOnPath: deps.hasExecutable(MAVEN_DAEMON),
  }
}

/** Copies the skill to the user's folder. The checks work without it, so a failure to read or write it stops nothing. */
function installSkill({ label, dir, files }: UserSkill, disk: ProjectFiles): SkillResult {
  try {
    const outdated = files().filter((file) => disk.stateOf(dir, file) !== "unchanged")
    for (const file of outdated) disk.write(dir, file)
    return { label, status: outdated.length === 0 ? "unchanged" : "written" }
  } catch (error) {
    return { label, status: "failed", failure: (error as Error).message }
  }
}

/** The files that define the project's rules, for the agent to change only with the user's approval (F23). */
function protectedOf(project: ScannedProject): string[] {
  return "npm" in project ? npmProtected(project.npm, project.dir) : projectProtected(project.facts, project.dir)
}

function checksOf(project: ScannedProject): Check[] {
  return "npm" in project ? npmChecks(project.npm, project.dir) : projectChecks(project.facts, project.dir)
}

/**
 * The Maven projects as their scanner gives them, or, when there is an npm project, both kinds sorted by directory.
 * Without a Maven project the Maven scanner gives the root as one with nothing to check (see `ProjectScanner`): it is
 * left out when there is an npm project, so `init` does not list a project that is not there.
 * Directories compare by code unit, as the scanners sort them, so the file is the same on every machine.
 */
function scannedProjects(maven: MavenProject[], npm: NpmProject[]): ScannedProject[] {
  if (npm.length === 0) return maven
  const real = maven.filter((project) => project.dir !== undefined || checksOf(project).length > 0)
  return [...real, ...npm].sort((a, b) => byCodeUnit(a.dir ?? "", b.dir ?? ""))
}

function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
