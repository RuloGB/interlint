import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { main } from "../src/main.js"

/**
 * The agent's hooks in a project where `init` found no linter: it installs them before `interlint.yaml` is there, for
 * the session in which the `interlint-rules` skill creates the checks.
 */
let projectDir: string
let stateDir: string

const SILENT = { exitCode: 0, stdout: "", stderr: "" }
const FAILING = "checks:\n  - name: rules\n    run: node -e process.exit(1)\n    report: exit-code\n    when: task-end\n"

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), "interlint-no-config-"))
  stateDir = mkdtempSync(join(tmpdir(), "interlint-no-config-state-"))
  for (const name of ["LOCALAPPDATA", "XDG_STATE_HOME", "TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, stateDir)
  // The home where `init` installs the skill.
  for (const name of ["HOME", "USERPROFILE"]) vi.stubEnv(name, stateDir)
  for (const name of ["CLAUDE_PROJECT_DIR", "COPILOT_PROJECT_DIR", "COPILOT_CLI"]) vi.stubEnv(name, "")
})

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of [projectDir, stateDir]) rmSync(dir, { recursive: true, force: true })
})

async function run(args: string[], stdin: unknown) {
  let stdout = ""
  let stderr = ""
  const exitCode = await main(args, {
    cwd: projectDir,
    stdout: (text) => (stdout += text),
    stderr: (text) => (stderr += text),
    stdin: async () => JSON.stringify(stdin),
  })
  return { exitCode, stdout, stderr }
}

const writeConfig = (text: string) => writeFileSync(join(projectDir, "interlint.yaml"), text)
const order = () => join(projectDir, "src", "main", "java", "Order.java")

/** The input each agent gives its hooks, with every field an event needs. */
const snake = () => ({ session_id: "s1", cwd: projectDir, prompt: "Hello", stop_hook_active: false })
const INPUTS: Record<string, () => object> = {
  "claude-code": () => ({ ...snake(), tool_name: "Edit", tool_input: { file_path: order(), old_string: "a", new_string: "b" } }),
  codex: () => ({
    ...snake(),
    tool_name: "apply_patch",
    tool_input: { command: "*** Begin Patch\n*** Update File: src/main/java/Order.java\n@@\n-a\n+b\n*** End Patch" },
  }),
  copilot: () => ({
    sessionId: "s1",
    timestamp: 1794468825412,
    cwd: projectDir,
    prompt: "Hello",
    stop_hook_active: false,
    toolName: "edit",
    toolArgs: { path: order(), old_str: "a", new_str: "b" },
  }),
}
const MAIN = ["session-start", "user-prompt", "post-edit", "stop"]
const SUBAGENT = ["subagent-start", "post-edit", "subagent-stop"]

const EVENTS = Object.keys(INPUTS).flatMap((agent) => [
  ...[...MAIN, ...(agent === "codex" ? [] : ["pre-edit"])].map((event) => [agent, event, {}] as const),
  ...SUBAGENT.map((event) => [agent, event, { agent_id: "a1", agentId: "a1" }] as const),
])

describe("a project without interlint.yaml", () => {
  it.each(EVENTS)("%s: %s does nothing and says nothing (%j)", async (agent, event, extra) => {
    expect(await run(["hook", agent, event], { ...INPUTS[agent]!(), ...extra })).toEqual(SILENT)
  })

  it("leaves a Maven command of Copilot's shell as it is", async () => {
    const input = { ...INPUTS.copilot!(), toolName: "bash", toolArgs: { command: "mvn test" } }

    expect(await run(["hook", "copilot", "pre-shell"], input)).toEqual(SILENT)
  })

  const CONTEXT = { agent: "opencode", session: "s1" }
  it.each([
    [["--when", "session-start"]],
    [["--when", "turn-start"]],
    [["--when", "edit", "--file", "src/main/java/Order.java", "--lines", "3"]],
    [["--when", "task-end", "--changed"]],
    [["--when", "subagent-start", "--root-session", "main"]],
    [["--when", "task-end", "--changed", "--root-session", "main", "--since-start"]],
  ])("does nothing and says nothing for the OpenCode plugin: %j", async (args) => {
    expect(await run(["check", ...args, "--agent-context"], CONTEXT)).toEqual(SILENT)
  })

  it("asks nothing before an edit for the OpenCode plugin", async () => {
    expect(await run(["check", "--when", "pre-edit", "--file", "pom.xml"], {})).toEqual(SILENT)
  })

  it("still says so when someone runs interlint check by hand", async () => {
    expect((await run(["check"], {})).exitCode).toBe(2)
    expect((await run(["check"], {})).stderr).toContain("interlint.yaml not found")
  })
})

describe("the checks created in the middle of a session", () => {
  it.each(Object.keys(INPUTS))("%s: do not run when the user paused the session before they were there", async (agent) => {
    await run(["hook", agent, "session-start"], INPUTS[agent]!())
    const paused = await run(["hook", agent, "user-prompt"], { ...INPUTS[agent]!(), prompt: "interlint: pause" })
    expect(`${paused.stdout}${paused.stderr}`).toContain("paused")
    writeConfig(FAILING)
    mkdirSync(join(projectDir, "src", "main", "java"), { recursive: true })
    writeFileSync(order(), "class Order {}\n")
    await run(["hook", agent, "post-edit"], INPUTS[agent]!())

    const { exitCode, stdout, stderr } = await run(["hook", agent, "stop"], INPUTS[agent]!())

    expect(exitCode).toBe(0)
    expect(`${stdout}${stderr}`).not.toContain("rules")
  })

  it.each(Object.keys(INPUTS))("%s: run when the user paused and resumed the session before they were there", async (agent) => {
    await run(["hook", agent, "session-start"], INPUTS[agent]!())
    await run(["hook", agent, "user-prompt"], { ...INPUTS[agent]!(), prompt: "interlint: pause" })
    const resumed = await run(["hook", agent, "user-prompt"], { ...INPUTS[agent]!(), prompt: "interlint: resume" })
    expect(resumed.exitCode).toBe(0)
    expect(`${resumed.stdout}${resumed.stderr}`).toContain("active again")
    writeConfig(FAILING)
    mkdirSync(join(projectDir, "src", "main", "java"), { recursive: true })
    writeFileSync(order(), "class Order {}\n")
    await run(["hook", agent, "post-edit"], INPUTS[agent]!())

    const { stdout, stderr } = await run(["hook", agent, "stop"], INPUTS[agent]!())

    expect(`${stdout}${stderr}`).toContain("rules")
  })

  it("run for the OpenCode plugin when the user paused and resumed the session before they were there", async () => {
    const context = { agent: "opencode", session: "s1" }
    for (const when of ["pause", "resume"]) {
      expect(await run(["check", "--when", when, "--agent-context"], context)).toEqual(SILENT)
    }
    writeConfig(FAILING)
    mkdirSync(join(projectDir, "src", "main", "java"), { recursive: true })
    writeFileSync(order(), "class Order {}\n")
    await run(["check", "--when", "edit", "--file", "src/main/java/Order.java", "--agent-context"], context)

    const { exitCode, stdout } = await run(["check", "--when", "task-end", "--changed", "--agent-context"], context)

    expect(exitCode).toBe(1)
    expect(stdout).toContain("rules")
  })

  it.each(Object.keys(INPUTS))("%s: run from then on, and interlint.yaml is not a change to approve", async (agent) => {
    await run(["hook", agent, "session-start"], INPUTS[agent]!())
    writeConfig(FAILING)
    mkdirSync(join(projectDir, "src", "main", "java"), { recursive: true })
    writeFileSync(order(), "class Order {}\n")
    await run(["hook", agent, "post-edit"], INPUTS[agent]!())

    const { exitCode, stdout, stderr } = await run(["hook", agent, "stop"], INPUTS[agent]!())

    expect(`${stdout}${stderr}`).toContain("rules")
    expect(`${stdout}${stderr}`).not.toContain("protected")
    expect(exitCode).toBe(agent === "claude-code" ? 2 : 0)
  })
})

describe("an interlint.yaml that should be there or is wrong", () => {
  it.each(Object.keys(INPUTS))("%s: is reported when it goes away in the session that started with it", async (agent) => {
    writeConfig(FAILING)
    await run(["hook", agent, "session-start"], INPUTS[agent]!())
    rmSync(join(projectDir, "interlint.yaml"))

    const { exitCode, stderr } = await run(["hook", agent, "stop"], INPUTS[agent]!())

    expect(exitCode).toBe(1)
    expect(stderr).toContain("interlint.yaml not found")
  })

  it.each(Object.keys(INPUTS))("%s: is reported when it goes away in the session that created it, and in the next ones", async (agent) => {
    await run(["hook", agent, "session-start"], INPUTS[agent]!())
    writeConfig(FAILING)
    await run(["hook", agent, "post-edit"], INPUTS[agent]!())
    rmSync(join(projectDir, "interlint.yaml"))

    const { exitCode, stderr } = await run(["hook", agent, "stop"], INPUTS[agent]!())
    const next = await run(["hook", agent, "session-start"], { ...INPUTS[agent]!(), session_id: "s2", sessionId: "s2" })

    expect([exitCode, next.exitCode]).toEqual([1, 1])
    expect(stderr).toContain("interlint.yaml not found")
    expect(next.stderr).toContain("interlint.yaml not found")
  })

  it.each(Object.keys(INPUTS))("%s: is not reported any more once init sets the project up again", async (agent) => {
    writeFileSync(join(projectDir, "pom.xml"), "<project><modelVersion>4.0.0</modelVersion></project>")
    writeConfig(FAILING)
    await run(["hook", agent, "session-start"], INPUTS[agent]!())
    rmSync(join(projectDir, "interlint.yaml"))
    expect((await run(["hook", agent, "stop"], INPUTS[agent]!())).exitCode).toBe(1)

    expect((await run(["init", "--agent", agent], {})).stdout).toContain("No checks yet")

    expect(await run(["hook", agent, "session-start"], INPUTS[agent]!())).toEqual(SILENT)
    expect(await run(["hook", agent, "stop"], INPUTS[agent]!())).toEqual(SILENT)
  })

  it("is still reported after init when it is there", async () => {
    writeFileSync(join(projectDir, "pom.xml"), "<project><modelVersion>4.0.0</modelVersion></project>")
    writeConfig(FAILING)
    await run(["hook", "codex", "session-start"], INPUTS.codex!())
    await run(["init", "--agent", "codex"], {})
    rmSync(join(projectDir, "interlint.yaml"))

    expect((await run(["hook", "codex", "stop"], INPUTS.codex!())).exitCode).toBe(1)
  })

  it("is reported to the OpenCode plugin when it goes away in the session that created it", async () => {
    const context = { agent: "opencode", session: "s1" }
    await run(["check", "--when", "session-start", "--agent-context"], context)
    writeConfig(FAILING)
    await run(["check", "--when", "edit", "--file", "src/main/java/Order.java", "--agent-context"], context)
    rmSync(join(projectDir, "interlint.yaml"))

    const { exitCode, stderr } = await run(["check", "--when", "task-end", "--changed", "--agent-context"], context)

    expect(exitCode).toBe(2)
    expect(stderr).toContain("interlint.yaml not found")
  })

  it("is reported to the OpenCode plugin too", async () => {
    const context = { agent: "opencode", session: "s1" }
    writeConfig(FAILING)
    await run(["check", "--when", "session-start", "--agent-context"], context)
    rmSync(join(projectDir, "interlint.yaml"))

    const main = await run(["check", "--when", "task-end", "--changed", "--agent-context"], context)
    const subagent = await run(
      ["check", "--when", "edit", "--root-session", "s1", "--file", "src/main/java/Order.java", "--agent-context"],
      { agent: "opencode", session: "s2", subagent: true },
    )

    expect([main.exitCode, subagent.exitCode]).toEqual([2, 2])
    expect(main.stderr).toContain("interlint.yaml not found")
  })

  it.each(Object.keys(INPUTS))("%s: is reported when it is not valid", async (agent) => {
    writeConfig("checks: []\n")

    const { exitCode, stderr } = await run(["hook", agent, "stop"], INPUTS[agent]!())

    expect(exitCode).toBe(1)
    expect(stderr).toContain("checks must be a non-empty list")
  })
})
