#!/usr/bin/env node
// Packs Interlint as npm would publish it and runs `npx interlint init` from that package
// in a clean Maven project outside this repository. Exits non-zero if any step fails.
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const ROOT = join(import.meta.dirname, "..")
const AGENTS = {
  opencode: [".opencode/plugins/interlint/index.ts"],
  "claude-code": [".claude/settings.json"],
  copilot: [".github/hooks/interlint.json"],
  codex: [".codex/hooks.json"],
}
/** The skill each agent reads, in the user's home. */
const SKILL_DIRS = {
  opencode: ".agents/skills/interlint-rules",
  "claude-code": ".claude/skills/interlint-rules",
  copilot: ".agents/skills/interlint-rules",
  codex: ".agents/skills/interlint-rules",
}
const SKILL_SOURCE = join(ROOT, "skills", "interlint-rules")
/** Every file of the skill in this repository, relative to its folder. */
const SKILL_FILES = readdirSync(SKILL_SOURCE, { recursive: true }).filter((file) => statSync(join(SKILL_SOURCE, file)).isFile())

const scratch = mkdtempSync(join(tmpdir(), "interlint-pack-"))
try {
  const tarball = pack()
  const npmCache = run("npm", ["config", "get", "cache"], ROOT).trim()
  for (const [agent, agentFiles] of Object.entries(AGENTS)) {
    const projectDir = mavenProject(agent)
    // A home of its own: the skill must not replace the one of whoever runs this.
    const home = join(scratch, `home-${agent}`)
    mkdirSync(home)
    const env = { ...process.env, HOME: home, USERPROFILE: home, npm_config_cache: npmCache }
    run("npx", ["--yes", `--package=${tarball}`, "interlint", "init", "--agent", agent], projectDir, env)
    for (const file of ["interlint.yaml", ...agentFiles]) {
      if (!existsSync(join(projectDir, file))) fail(`init --agent ${agent} did not write ${file}`)
    }
    for (const file of SKILL_FILES) {
      if (!existsSync(join(home, SKILL_DIRS[agent], file))) fail(`init --agent ${agent} did not install ${file} of the skill`)
    }
    console.log(`ok: npx interlint init --agent ${agent}, with the ${SKILL_FILES.length} files of the skill`)
  }
} catch (error) {
  console.error(`pack-smoke: ${error.message}`)
  process.exitCode = 1
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

/** Runs `npm pack` (its `prepack` builds `dist/`) and returns the path of the tarball. */
function pack() {
  const output = run("npm", ["pack", "--json", "--pack-destination", scratch], ROOT)
  // `prepack` output comes before the JSON.
  const [{ filename }] = JSON.parse(output.slice(output.indexOf("[")))
  return join(scratch, filename)
}

/** A Maven project with one ArchUnit test and nothing else: no package.json, no node_modules. */
function mavenProject(name) {
  const projectDir = join(scratch, name)
  const test = join(projectDir, "src/test/java/shop/ArchitectureRulesTest.java")
  mkdirSync(dirname(test), { recursive: true })
  writeFileSync(
    test,
    [
      "package shop;",
      "",
      "import com.tngtech.archunit.junit.ArchTest;",
      "import com.tngtech.archunit.lang.ArchRule;",
      "import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses;",
      "",
      "class ArchitectureRulesTest {",
      "  @ArchTest",
      '  static final ArchRule DOMAIN = noClasses().that().resideInAPackage("..domain..")',
      '      .should().dependOnClassesThat().resideInAPackage("..infra..");',
      "}",
      "",
    ].join("\n"),
  )
  return projectDir
}

function run(command, args, cwd, env = process.env) {
  const windows = process.platform === "win32"
  // On Windows npm and npx are .cmd scripts, which only run through a shell.
  const shellArgs = windows ? args.map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg)) : args
  const result = spawnSync(command, shellArgs, { cwd, env, encoding: "utf8", shell: windows })
  if (result.status !== 0) {
    fail(`${command} ${args.join(" ")} exited with ${result.status}\n${result.stdout}\n${result.stderr}`)
  }
  return result.stdout
}

function fail(message) {
  throw new Error(message)
}
