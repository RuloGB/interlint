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

async function run(args: string[], stdin: unknown, cwd = projectDir) {
  let stdout = ""
  let stderr = ""
  const exitCode = await main(args, {
    cwd,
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

  it("is not reported when only someone's own interlint check saw it", async () => {
    writeConfig(FAILING)
    expect((await run(["check"], {})).exitCode).toBe(1)
    expect((await run(["check", "--when", "edit", "--file", "src/main/java/Order.java"], {})).exitCode).toBe(0)
    rmSync(join(projectDir, "interlint.yaml"))

    for (const agent of Object.keys(INPUTS)) expect(await run(["hook", agent, "stop"], INPUTS[agent]!())).toEqual(SILENT)
  })

  it.each(Object.keys(INPUTS))("%s: is still reported after init, which says so, until init --force starts over", async (agent) => {
    writeFileSync(join(projectDir, "pom.xml"), "<project><modelVersion>4.0.0</modelVersion></project>")
    writeConfig(FAILING)
    await run(["hook", agent, "session-start"], INPUTS[agent]!())
    rmSync(join(projectDir, "interlint.yaml"))
    expect((await run(["hook", agent, "stop"], INPUTS[agent]!())).exitCode).toBe(1)

    const again = await run(["init", "--agent", agent], {})
    expect(again.exitCode).toBe(0)
    expect(again.stdout).toContain(
      "interlint.yaml was here and is gone, so the agent's hooks report it. Put it back, or run init again with --force to start over.",
    )
    expect((await run(["hook", agent, "stop"], INPUTS[agent]!())).exitCode).toBe(1)

    const forced = await run(["init", "--agent", agent, "--force"], {})
    expect(forced.stdout).toContain("No checks yet")
    expect(forced.stdout).not.toContain("is gone")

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

describe("an agent that runs in a folder inside the project", () => {
  const inside = () => join(projectDir, "src", "main", "java")
  const PATCH = { command: "*** Begin Patch\n*** Update File: Order.java\n@@\n-a\n+b\n*** End Patch" }
  /** What the agents that may give a path relative to the session's folder give for `Order.java`. */
  const RELATIVE: Record<string, object> = {
    codex: { tool_input: PATCH },
    copilot: { toolArgs: { path: "Order.java", old_str: "a", new_str: "b" } },
  }
  /** The input of each agent when its session runs in the folder of `Order.java`. */
  const insideInput = (agent: string) => ({ ...INPUTS[agent]!(), cwd: inside(), ...RELATIVE[agent] })

  beforeEach(() => {
    mkdirSync(inside(), { recursive: true })
    writeFileSync(order(), "class Order {}\n")
  })

  it.each(Object.keys(INPUTS))("%s: gets the checks of the project, up to the root of its Git repository", async (agent) => {
    mkdirSync(join(projectDir, ".git"))
    writeConfig(FAILING)
    await run(["hook", agent, "session-start"], insideInput(agent), inside())
    await run(["hook", agent, "post-edit"], insideInput(agent), inside())

    const { stdout, stderr } = await run(["hook", agent, "stop"], insideInput(agent), inside())
    rmSync(join(projectDir, "interlint.yaml"))
    const lost = await run(["hook", agent, "stop"], insideInput(agent), inside())

    expect(`${stdout}${stderr}`).toContain("rules")
    expect(lost.stderr).toContain(`interlint.yaml not found in ${projectDir}`)
  })

  it("gets them in OpenCode too, and its Maven commands wait for them", async () => {
    mkdirSync(join(projectDir, ".git"))
    writeConfig(FAILING)
    const context = { agent: "opencode", session: "s1" }
    await run(["check", "--when", "session-start", "--agent-context"], context, inside())
    await run(["check", "--when", "edit", "--file", "Order.java", "--agent-context"], context, inside())

    const { exitCode, stdout } = await run(["check", "--when", "task-end", "--changed", "--agent-context"], context, inside())

    expect(exitCode).toBe(1)
    expect(stdout).toContain("rules")

    // A build that starts in the folder holds the lock of the whole project.
    const io = { stdout: () => {}, stderr: () => {} }
    let another: Promise<number> | undefined
    let lockedTwice = false
    let heldAlone = false
    await main(["lock"], {
      ...io,
      cwd: inside(),
      stdin: async () => {
        another = main(["lock"], { ...io, cwd: projectDir, stdout: () => (lockedTwice = true), stdin: async () => "" })
        await new Promise((done) => setTimeout(done, 300))
        heldAlone = !lockedTwice
        return ""
      },
    })
    await another
    expect([heldAlone, lockedTwice]).toEqual([true, true])
  })

  it.each([
    ["no Git repository", () => {}],
    ["a Git repository of its own", () => mkdirSync(join(inside(), ".git"))],
  ])("does nothing in a folder with %s", async (_, prepare) => {
    prepare()
    writeConfig(FAILING)

    for (const agent of Object.keys(INPUTS)) expect(await run(["hook", agent, "stop"], insideInput(agent), inside())).toEqual(SILENT)
  })

  it("still has to be told where the project is when someone runs interlint check by hand", async () => {
    mkdirSync(join(projectDir, ".git"))
    writeConfig(FAILING)

    expect((await run(["check"], {}, inside())).stderr).toContain(`interlint.yaml not found in ${inside()}`)
  })
})
