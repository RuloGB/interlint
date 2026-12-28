import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { parseArgs } from "node:util"
import {
  AGENT_NAMES,
  AGENTS,
  type Agent,
  type InitDeps,
  type InitResult,
  initProject,
  type SkillResult,
} from "../../../application/setup/init-project.js"
import { AgentSetupError, type MavenProject, type ScannedProject } from "../../../application/setup/ports.js"
import {
  architectureCheck,
  coverageCheck,
  projectChecks,
  QUALITY_EVERY,
  SLOW_CHECK_EVERY,
  SLOW_CHECK_LINES,
} from "../../../domain/check-plan.js"
import { mavenCommand, usesMaven } from "../../../domain/maven-command.js"
import {
  NEEDS_CHECK_EXECUTION,
  type ProjectFacts,
  QUALITY_PLUGIN_ARTIFACTS,
  QUALITY_PLUGINS,
  type QualityPlugin,
  runnableClasses,
} from "../../../domain/project-facts.js"
import { EXIT, type Io, UsageError } from "./cli-io.js"

const QUALITY_TOOLS: Record<QualityPlugin, string> = { checkstyle: "Checkstyle", pmd: "PMD", spotbugs: "SpotBugs" }
/** What `init` looks for besides Maven projects, said when it found nothing at all. */
const NO_NPM_PROJECT =
  "No npm project with ESLint or dependency-cruiser (eslint in package.json and an eslint.config file, or dependency-cruiser in package.json and a .dependency-cruiser file) was found either"

/** Without an agent, `init` cannot tell where the hooks and the skill go. */
const NO_AGENT = `init needs the agent you use. Run one of these:

${AGENTS.map((agent) => `  interlint init --agent ${agent}`).join("\n")}`

export function init(args: string[], io: Io, deps: InitDeps): number {
  const { values } = parseInitArgs(args)
  const agent = values.agent
  if (agent === undefined) throw new UsageError(NO_AGENT)
  if (!(AGENTS as readonly string[]).includes(agent)) {
    throw new UsageError(`--agent must be ${AGENTS.slice(0, -1).join(", ")} or ${AGENTS.at(-1)} (got "${agent}")`)
  }

  const projectDir = resolve(io.cwd, values.cwd ?? ".")
  if (!existsSync(projectDir)) throw new UsageError(`${projectDir} does not exist`)
  const result = initOrUsageError(projectDir, agent as Agent, values.force === true, deps)

  if (result.status === "no-project") {
    throw new UsageError(
      `nothing to check: no pom.xml was found here or up to three levels below. ${noNpmProjectNote(result.unreadable)} Nothing was written.`,
    )
  }
  const detected = result.checks.length > 0
  const hasChecks = detected || result.kept.length > 0
  io.stdout(
    [
      ...(detected ? detectionLines(result) : hasChecks ? [] : NO_CHECKS),
      ...(result.lost ? [lostNote(deps.config.path), ""] : []),
      ...(detected || result.unreadable.length === 0
        ? []
        : [`${notValidJson(result.unreadable)}, so Interlint could not look for a linter there.`, ""]),
      ...section("Wrote:", result.written),
      ...section("Unchanged:", result.unchanged),
      ...section(
        "Kept:",
        result.kept.map((path) =>
          detected
            ? `${path} (differs from what init would write; rerun with --force to replace it)`
            : `${path} (Interlint found no linter it knows to add to it)`,
        ),
      ),
      ...skillLines(result.skill, hasChecks),
      // The config is the one file init writes that is not the agent's: any other written file is Codex's hooks.
      ...(agent === "codex" && result.written.some((path) => path !== deps.config.path) ? [CODEX_TRUST_NOTE, ""] : []),
      ...(result.skill.status === "failed" ? [] : nextStep(AGENT_NAMES[agent as Agent], hasChecks)),
    ].join("\n"),
  )
  // Without checks nor the skill that creates them, nothing would ever run: a script has to know.
  return !hasChecks && result.skill.status === "failed" ? EXIT.error : EXIT.passed
}

type Written = Extract<InitResult, { status: "written" }>

/** The projects `init` found, what checks each has and when they run. */
function detectionLines(result: Written): string[] {
  const { projects } = result
  const single = projects.length === 1 && projects[0]?.dir === undefined
  const maven = projects.filter((project): project is MavenProject => "facts" in project)
  const kinds = editCheckKinds(maven.map(({ facts }) => facts))
  const groups = bySchedule(kinds)
  const plural = (tools: string[]) => !single || tools.length > 1
  const subject = (tools: string[]) => `the ${listOf(tools)} ${plural(tools) ? "checks run" : "check runs"}`
  const all = kinds.map(({ tool }) => tool)
  const daemon = result.daemonOnPath
    ? `on the PATH, so ${groups.map(({ tools, every }) => `${subject(tools)} ${schedule(every)}`).join(", and ")}`
    : `not on the PATH, so ${subject(all)} at task end; install mvnd to run ${plural(all) ? "them" : "it"} ${groups.length === 1 ? schedule(groups[0]?.every) : "after edits"}`
  const found = single
    ? ["Detected:", ...detectedLines(projects[0]!, "  ")]
    : [
        `Detected ${projects.length} ${maven.length === projects.length ? "Maven projects" : "projects"}:`,
        ...projects.flatMap((project) => [`  ${project.dir ?? "."}`, ...detectedLines(project, "    ")]),
      ]
  return [
    ...found,
    ...(result.checks.some((check) => check.when === "edit" && usesMaven(check.run)) ? [`  mvnd: ${daemon}`] : []),
    "",
  ]
}

/** Said when the project has no linter Interlint knows, and no `interlint.yaml` either. */
const NO_CHECKS = [
  "No checks yet: Interlint found no linter it knows in this project.",
  "The interlint-rules skill can create them from the rules in your AGENTS.md, CLAUDE.md or copilot-instructions.md.",
  "",
]

/** Said when the project had checks and its config went away: `init` never hides that by itself. */
function lostNote(config: string): string {
  return `${config} was here and is gone, so the agent's hooks report it. Put it back, or run init again with --force to start over.`
}

/** Where the skill is, apart from the project's files since it is in the user's folder. */
function skillLines(skill: SkillResult, hasChecks: boolean): string[] {
  if (skill.status === "failed") {
    const effect = hasChecks ? "The checks work without it." : "Correct it and run init again."
    return section("Skill, for all your projects:", [`${skill.label} could not be written: ${skill.failure}. ${effect}`])
  }
  const title = skill.status === "written" ? "Skill installed" : "Skill already"
  return section(`${title} on your computer, for all your projects:`, [skill.label])
}

/** What the user does after `init`, with the prompt to paste: the same for every agent but its name. */
function nextStep(agentName: string, hasChecks: boolean): string[] {
  return hasChecks
    ? [
        "Next step: some rules of your AGENTS.md, CLAUDE.md or copilot-instructions.md may have no check yet.",
        `Open ${agentName} in this project and paste this prompt:`,
        "",
        "  Use the interlint-rules skill to find the rules in AGENTS.md, CLAUDE.md or",
        "  copilot-instructions.md about the source code that no check covers, and turn",
        "  them into checks.",
        "",
      ]
    : [
        `Next step: open ${agentName} in this project and paste this prompt:`,
        "",
        "  Use the interlint-rules skill to turn the rules in AGENTS.md, CLAUDE.md or",
        "  copilot-instructions.md about the source code into checks, and set up Interlint",
        "  in this project.",
        "",
      ]
}

/**
 * Codex skips a project hook until the user trusts it, and again after it changes, so this is said only when `init`
 * wrote the file. `init` never trusts the hooks for the user.
 */
const CODEX_TRUST_NOTE = `Codex runs these hooks only once you trust them: open Codex in this project and approve Interlint's hooks in /hooks.`

/** That no npm project was found, with the `package.json` files that could not be read, since one may be why. */
function noNpmProjectNote(unreadable: string[]): string {
  return unreadable.length === 0 ? `${NO_NPM_PROJECT}.` : `${NO_NPM_PROJECT}: ${notValidJson(unreadable)}.`
}

function notValidJson(paths: string[]): string {
  return `${listOf(paths)} ${paths.length === 1 ? "is" : "are"} not valid JSON`
}

function initOrUsageError(projectDir: string, agent: Agent, force: boolean, deps: InitDeps) {
  try {
    return initProject(projectDir, { agent, force }, deps)
  } catch (error) {
    if (error instanceof AgentSetupError) throw new UsageError(`${error.message}. Nothing was written.`)
    throw error
  }
}

interface EditCheckKind {
  tool: string
  every: number | undefined
}

/** What the edit checks `init` writes check, as the mvnd line names them, with their `every`. */
function editCheckKinds(projects: ProjectFacts[]): EditCheckKind[] {
  const architecture = projects.some((facts) => architectureCheck(facts) !== undefined)
    ? [{ tool: "ArchUnit", every: SLOW_CHECK_EVERY }]
    : []
  const quality = QUALITY_PLUGINS.filter((plugin) => projects.some((facts) => facts.qualityPlugins.includes(plugin)))
  return [...architecture, ...quality.map((plugin) => ({ tool: QUALITY_TOOLS[plugin], every: QUALITY_EVERY[plugin] }))]
}

/** The kinds grouped by `every`, those that run after each edit first. */
function bySchedule(kinds: EditCheckKind[]): { tools: string[]; every: number | undefined }[] {
  const groups = new Map<number | undefined, string[]>()
  for (const { tool, every } of [...kinds].sort((a, b) => (a.every ?? 1) - (b.every ?? 1))) {
    groups.set(every, [...(groups.get(every) ?? []), tool])
  }
  return [...groups].map(([every, tools]) => ({ tools, every }))
}

function schedule(every: number | undefined): string {
  return every === undefined ? "after each edit" : `after every ${every} edited files or ${SLOW_CHECK_LINES} written lines`
}

/** `a`, `a and b`, `a, b and c`. */
function listOf(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`
}

/** What `init` found in one project. In a workspace, a Maven project with nothing to check says so. */
function detectedLines(project: ScannedProject, indent: string): string[] {
  if ("npm" in project) {
    const { eslintConfig, depcruiseConfig } = project.npm
    return [
      ...(eslintConfig === undefined
        ? []
        : [`${indent}ESLint: eslint in package.json and ${eslintConfig}, so the eslint check runs after each edit`]),
      ...(depcruiseConfig === undefined
        ? []
        : [
            `${indent}dependency-cruiser: dependency-cruiser in package.json and ${depcruiseConfig}, so the depcruise check runs after each edit`,
          ]),
    ]
  }
  const { facts } = project
  if (projectChecks(facts).length === 0 && facts.archTestModules.length === 0) return [`${indent}nothing to check`]
  const modules = facts.archTestModules.filter((module) => module !== "")
  return [
    `${indent}ArchUnit tests: ${runnableClasses(facts).join(", ") || "none"}${modules.length > 0 ? ` (in ${modules.join(", ")})` : ""}`,
    ...facts.qualityPlugins.map(
      (plugin) =>
        `${indent}${QUALITY_TOOLS[plugin]}: ${QUALITY_PLUGIN_ARTIFACTS[plugin]}${NEEDS_CHECK_EXECUTION[plugin] ? " check" : ""} in pom.xml`,
    ),
    ...(coverageCheck(facts) === undefined
      ? []
      : [`${indent}JaCoCo: jacoco-maven-plugin check in pom.xml, so the coverage check runs at task end`]),
    `${indent}Maven: ${mavenCommand(facts)} (${facts.hasMavenWrapper ? "Maven Wrapper" : "no Maven Wrapper"})`,
  ]
}

function section(title: string, paths: string[]): string[] {
  return paths.length === 0 ? [] : [title, ...paths.map((path) => `  ${path}`), ""]
}

function parseInitArgs(args: string[]) {
  try {
    return parseArgs({
      args,
      options: { agent: { type: "string" }, force: { type: "boolean" }, cwd: { type: "string" } },
      strict: true,
      allowPositionals: false,
    })
  } catch (error) {
    throw new UsageError((error as Error).message)
  }
}
