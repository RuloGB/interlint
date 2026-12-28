import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { copilotHookFiles } from "../src/adapters/driven/agents/copilot-hooks.js"
import { fileSubagentReports } from "../src/adapters/driven/state/agent-state.js"
import { EDIT_TOOLS, parseCopilotHookInput, SHELL_TOOLS } from "../src/adapters/driving/copilot/hook-input.js"
import { withRunningNotice } from "../src/adapters/driving/copilot/hook-command.js"
import { lockedShellCommand } from "../src/adapters/driving/copilot/shell-wrap.js"
import { main } from "../src/main.js"

const VIOLATIONS_XML = readFileSync(
  join(import.meta.dirname, "fixtures", "surefire", "two-rules-violated.xml"),
  "utf8",
)
const PASSING_XML = `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="ArchitectureRulesTest" tests="1"><testcase name="DOMAIN_IS_PURE" classname="ArchitectureRulesTest"/></testsuite>`

let projectDir: string
let stateDir: string
let tempDir: string

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), "interlint-copilot-"))
  stateDir = mkdtempSync(join(tmpdir(), "interlint-copilot-state-"))
  tempDir = mkdtempSync(join(tmpdir(), "interlint-copilot-temp-"))
  vi.stubEnv("LOCALAPPDATA", stateDir)
  vi.stubEnv("XDG_STATE_HOME", stateDir)
  for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, tempDir)
  // As Copilot runs its hooks: it sets both variables, and COPILOT_CLI.
  vi.stubEnv("COPILOT_CLI", "1")
  vi.stubEnv("COPILOT_PROJECT_DIR", projectDir)
  vi.stubEnv("CLAUDE_PROJECT_DIR", projectDir)
})

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of [projectDir, stateDir, tempDir]) rmSync(dir, { recursive: true, force: true })
})

/** A check whose report the test can switch between passing and failing. */
function writeCheck(when: "edit" | "task-end", report: string) {
  writeFileSync(join(projectDir, "report.xml"), report)
  writeFileSync(
    join(projectDir, "check.mjs"),
    `import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
const report = readFileSync("report.xml", "utf8")
mkdirSync("target/surefire-reports", { recursive: true })
writeFileSync("target/surefire-reports/TEST-ArchitectureRulesTest.xml", report)
writeFileSync("target/ran", "")
process.exit(report.includes("<failure") ? 1 : 0)
`,
  )
  writeFileSync(
    join(projectDir, "interlint.yaml"),
    `checks:\n  - name: architecture\n    run: node check.mjs\n    report: archunit\n    when: ${when}\n`,
  )
}

const JAVA_FILE = () => join(projectDir, "src", "main", "java", "shop", "Order.java")
const ran = () => existsSync(join(projectDir, "target", "ran"))

/**
 * What Copilot puts in the input of a hook that fires inside subagent `agentId`: the subagent's ID as `sessionId`, and
 * the session as `parentAgentId`.
 */
function inSubagent(agentId: string) {
  return { sessionId: agentId, agentId, agentType: "general-purpose", parentAgentId: "session-1" }
}

/** A `postToolUse` input as Copilot gives it, for its `edit` tool unless `extra` says otherwise. */
function postToolUse(path: string, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    sessionId: "session-1",
    timestamp: 1794468825412,
    cwd: projectDir,
    toolCallId: "call_1",
    toolName: "edit",
    toolArgs: { path, old_str: "a", new_str: "b" },
    toolResult: { resultType: "success", textResultForLlm: `File ${path} updated with changes.` },
    ...extra,
  })
}

function agentStop(stopHookActive: boolean, sessionId = "session-1") {
  return JSON.stringify({
    sessionId,
    timestamp: 1794468827107,
    cwd: projectDir,
    transcriptPath: join(tempDir, "events.jsonl"),
    stopReason: "end_turn",
    stop_hook_active: stopHookActive,
  })
}

/** A `subagentStop` input, as Copilot gives it: the session in `sessionId` and `parentAgentId`. */
function subagentStopInput(agentId = "writer-1", extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    sessionId: "session-1",
    timestamp: 1794468830000,
    cwd: projectDir,
    agentId,
    parentAgentId: "session-1",
    stop_hook_active: false,
    agentType: "general-purpose",
    agentName: "writer",
    response: "Done.",
    stopReason: "end_turn",
    ...extra,
  })
}

/** The progress lines the last hook wrote for the user, which Copilot CLI shows in its timeline. */
let progress: { message: string; temporary?: boolean }[] = []

/** Runs a Copilot hook. `stdout` is its output without the progress lines, which go to `progress`. */
async function hook(event: string, stdin: string, cwd = projectDir) {
  let written = ""
  let stderr = ""
  const exitCode = await main(["hook", "copilot", event], {
    cwd,
    stdout: (text) => (written += text),
    stderr: (text) => (stderr += text),
    stdin: async () => stdin,
  })
  const lines = written.split("\n").filter((line) => line !== "")
  const isProgress = (line: string) => JSON.parse(line).type === "progress"
  progress = lines.filter(isProgress).map((line) => {
    const { type: _, ...rest } = JSON.parse(line)
    return rest
  })
  const stdout = lines.filter((line) => !isProgress(line)).map((line) => `${line}\n`).join("")
  return { exitCode, stdout, stderr }
}

describe("interlint hook copilot post-edit", () => {
  it("runs the edit checks for the edited file and gives the agent the failures as context, with exit code 0", async () => {
    writeCheck("edit", VIOLATIONS_XML)

    const { exitCode, stdout, stderr } = await hook("post-edit", postToolUse(JAVA_FILE()))

    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" })
    const output = JSON.parse(stdout)
    expect(Object.keys(output)).toEqual(["additionalContext"])
    expect(output.additionalContext).toMatch(/^Interlint: the checks fail after this edit\.\n\n✗ architecture · ARCH-01/)
    expect(output.additionalContext).toContain("Fix these problems before continuing.")
  })

  it("answers nothing when the checks pass", async () => {
    writeCheck("edit", PASSING_XML)

    expect(await hook("post-edit", postToolUse(JAVA_FILE()))).toEqual({ exitCode: 0, stdout: "", stderr: "" })
    expect(ran()).toBe(true)
  })

  it("runs nothing for a tool that changes no file, such as view", async () => {
    writeCheck("edit", VIOLATIONS_XML)

    const view = postToolUse(JAVA_FILE(), { toolName: "view", toolArgs: { path: JAVA_FILE() } })
    expect(await hook("post-edit", view)).toEqual({ exitCode: 0, stdout: "", stderr: "" })
    expect(ran()).toBe(false)
  })

  it("runs nothing for a file that no check reads", async () => {
    writeCheck("edit", VIOLATIONS_XML)

    expect(await hook("post-edit", postToolUse(join(projectDir, "README.md")))).toEqual({ exitCode: 0, stdout: "", stderr: "" })
    expect(ran()).toBe(false)
  })

  it("reads the file of create, and the arguments when Copilot gives them as a JSON string", async () => {
    writeCheck("edit", VIOLATIONS_XML)
    const create = postToolUse(JAVA_FILE(), {
      toolName: "create",
      toolArgs: JSON.stringify({ path: JAVA_FILE(), file_text: "class Order {}\n" }),
    })

    expect(JSON.parse((await hook("post-edit", create)).stdout).additionalContext).toContain("ARCH-01")
  })

  it("runs nothing when str_replace_editor only views a file, and the checks when it changes one", async () => {
    writeCheck("edit", VIOLATIONS_XML)
    const editor = (args: Record<string, unknown>) => postToolUse(JAVA_FILE(), { toolName: "str_replace_editor", toolArgs: { path: JAVA_FILE(), ...args } })

    expect(await hook("post-edit", editor({ command: "view" }))).toEqual({ exitCode: 0, stdout: "", stderr: "" })
    expect(ran()).toBe(false)

    for (const args of [
      { command: "str_replace", old_str: "a", new_str: "b" },
      { command: "insert", insert_line: 1, new_str: "b" },
      // It puts back an earlier version of the file, which may bring back a fixed violation.
      { command: "undo_edit" },
    ]) {
      expect(JSON.parse((await hook("post-edit", editor(args))).stdout).additionalContext).toContain("ARCH-01")
    }
  })

  it("reads the edit of another tool whatever command its arguments name", async () => {
    writeCheck("edit", VIOLATIONS_XML)
    const edit = postToolUse(JAVA_FILE(), { toolArgs: { path: JAVA_FILE(), command: "view", old_str: "a", new_str: "b" } })

    expect(JSON.parse((await hook("post-edit", edit)).stdout).additionalContext).toContain("ARCH-01")
  })

  it("reads the files a patch adds or updates", async () => {
    writeCheck("edit", VIOLATIONS_XML)
    const patch = ["*** Begin Patch", "*** Update File: src/main/java/shop/Order.java", "@@", "-a", "+b", "*** End Patch"].join("\n")

    const { stdout } = await hook("post-edit", postToolUse(JAVA_FILE(), { toolName: "apply_patch", toolArgs: patch }))

    expect(JSON.parse(stdout).additionalContext).toContain("ARCH-01")
  })

  it("counts the lines each edit or create writes for a check with lines, and runs it once they reach it", async () => {
    writeCheck("edit", PASSING_XML)
    writeFileSync(join(projectDir, "interlint.yaml"), `${readFileSync(join(projectDir, "interlint.yaml"), "utf8")}    lines: 5\n`)

    const logLine = { path: JAVA_FILE(), old_str: "    pay();", new_str: '    log.info("pay");\n    pay();' }
    await hook("post-edit", postToolUse(JAVA_FILE(), { toolArgs: logLine }))
    expect(ran()).toBe(false)

    const newClass = { path: JAVA_FILE(), file_text: "class Order {\n  int id;\n  int total;\n}\n" }
    await hook("post-edit", postToolUse(JAVA_FILE(), { toolName: "create", toolArgs: newClass }))
    expect(ran()).toBe(true)
  })

  it("uses the input's cwd when COPILOT_PROJECT_DIR is not set", async () => {
    vi.stubEnv("COPILOT_PROJECT_DIR", "")
    writeCheck("edit", VIOLATIONS_XML)

    expect(JSON.parse((await hook("post-edit", postToolUse(JAVA_FILE()), stateDir)).stdout).additionalContext).toContain("ARCH-01")
  })

  it("exits 1, which Copilot only logs, when stdin is not a hook's JSON", async () => {
    const { exitCode, stdout, stderr } = await hook("post-edit", "not json")

    expect({ exitCode, stdout }).toEqual({ exitCode: 1, stdout: "" })
    expect(stderr).toMatch(/^interlint: /)
  })
})

// The GitHub Copilot app on Windows gives the folder as `\\\\?\\C:\\shop` in the input, and as `C:\\shop` in COPILOT_PROJECT_DIR.
describe.runIf(process.platform === "win32")("interlint hook copilot post-edit with extended-length paths", () => {
  const extended = (path: string) => `\\\\?\\${path}`

  it.each([
    ["the input's cwd", () => postToolUse(JAVA_FILE(), { cwd: extended(projectDir) })],
    ["the edited file", () => postToolUse(extended(JAVA_FILE()))],
    ["both", () => postToolUse(extended(JAVA_FILE()), { cwd: extended(projectDir) })],
    [
      "the cwd of a patch with a relative path",
      () =>
        postToolUse("", {
          cwd: extended(projectDir),
          toolName: "apply_patch",
          toolArgs: "*** Begin Patch\n*** Update File: src/main/java/shop/Order.java\n@@\n-a\n+b\n*** End Patch\n",
        }),
    ],
  ])("runs the edit checks when %s has the prefix", async (_, input) => {
    writeCheck("edit", VIOLATIONS_XML)

    const { stdout } = await hook("post-edit", input())

    expect(ran()).toBe(true)
    expect(stdout).toContain("additionalContext")
  })

  it("runs the checks in the plain folder when only the input's cwd names the project", async () => {
    vi.stubEnv("COPILOT_PROJECT_DIR", "")
    writeCheck("edit", VIOLATIONS_XML)

    const { stdout } = await hook("post-edit", postToolUse(JAVA_FILE(), { cwd: extended(projectDir) }), tempDir)

    expect(ran()).toBe(true)
    expect(stdout).toContain("additionalContext")
  })
})

describe("interlint hook copilot stop", () => {
  /** The agent changes a file of the project: Copilot runs the post-edit hook for it. */
  async function agentEdits() {
    await hook("post-edit", postToolUse(join(projectDir, "README.md")))
  }

  /** The decision of a stop hook, read from its JSON on stdout. */
  function decisionOf(stdout: string): { decision: string; reason: string } {
    return JSON.parse(stdout)
  }

  it("runs nothing when the agent changed nothing since the checks last passed", async () => {
    writeCheck("task-end", VIOLATIONS_XML)

    expect(await hook("stop", agentStop(false))).toEqual({ exitCode: 0, stdout: "", stderr: "" })
    expect(ran()).toBe(false)
  })

  it("blocks with exit code 0 and the failures as the reason on stdout", async () => {
    writeCheck("task-end", VIOLATIONS_XML)
    await agentEdits()

    const { exitCode, stdout, stderr } = await hook("stop", agentStop(false))

    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" })
    const output = decisionOf(stdout)
    expect(output.decision).toBe("block")
    expect(output.reason).toMatch(
      /^Interlint: the task cannot end yet \(attempt 1 of 3\)\.\n\nFix these failures before you answer: .* Asking the user whether to fix them does not end the task\.\n\n✗ architecture · ARCH-01/,
    )
  })

  it("lets the task end after 3 blocks in a row, and does not block again while Copilot keeps continuing", async () => {
    writeCheck("task-end", VIOLATIONS_XML)
    await agentEdits()

    for (const [attempt, active] of [[1, false], [2, true], [3, true]] as const) {
      expect(decisionOf((await hook("stop", agentStop(active))).stdout).reason).toContain(`(attempt ${attempt} of 3)`)
    }
    const fourth = await hook("stop", agentStop(true))
    expect({ exitCode: fourth.exitCode, stdout: fourth.stdout }).toEqual({ exitCode: 0, stdout: "" })
    expect(fourth.stderr).toContain("the checks still fail after 3 attempts, so the task may end")

    expect(await hook("stop", agentStop(true))).toEqual({ exitCode: 0, stdout: "", stderr: "" })
  })

  it("starts counting again when Copilot is not continuing because of a stop hook", async () => {
    writeCheck("task-end", VIOLATIONS_XML)
    await agentEdits()
    await hook("stop", agentStop(false))
    await hook("stop", agentStop(true))

    expect(decisionOf((await hook("stop", agentStop(false))).stdout).reason).toContain("(attempt 1 of 3)")
  })

  it("runs nothing for the agentStop Copilot also fires when a subagent ends: subagent-stop checks its files", async () => {
    writeCheck("task-end", VIOLATIONS_XML)
    await agentEdits()
    const subagentEnds = JSON.stringify({ ...JSON.parse(agentStop(false)), ...inSubagent("writer-1") })

    expect(await hook("stop", subagentEnds)).toEqual({ exitCode: 0, stdout: "", stderr: "" })
    expect(ran()).toBe(false)
  })

  it("lets the task end once the checks pass", async () => {
    writeCheck("task-end", VIOLATIONS_XML)
    await agentEdits()
    await hook("stop", agentStop(false))
    writeCheck("task-end", PASSING_XML)

    const { exitCode, stdout, stderr } = await hook("stop", agentStop(true))

    expect({ exitCode, stdout }).toEqual({ exitCode: 0, stdout: "" })
    expect(stderr).toMatch(/✓ Interlint · checks passed: architecture/)
  })
})

describe("interlint hook copilot subagent-stop", () => {
  /** Two projects of a workspace, each with a check whose failure the test picks. */
  function writeWorkspace(failing: { orders: boolean; billing: boolean }) {
    const entries = (["orders", "billing"] as const).map((name) => {
      mkdirSync(join(projectDir, name), { recursive: true })
      writeFileSync(join(projectDir, name, "check.mjs"), `process.exit(${failing[name] ? 1 : 0})\n`)
      return `  - name: ${name}/checkstyle\n    dir: ${name}\n    run: node check.mjs\n    report: maven\n    when: task-end\n`
    })
    writeFileSync(join(projectDir, "interlint.yaml"), `checks:\n${entries.join("")}`)
  }

  /** A subagent edits a file: Copilot runs the post-edit hook with the subagent's agentId. */
  async function subagentEdits(file: string, agentId = "writer-1") {
    await hook("post-edit", postToolUse(join(projectDir, file), inSubagent(agentId)))
  }

  it("runs nothing when a subagent that changed no file stops", async () => {
    writeWorkspace({ orders: true, billing: true })

    expect(await hook("subagent-stop", subagentStopInput())).toEqual({ exitCode: 0, stdout: "", stderr: "" })
  })

  it("blocks a subagent with the failures of only the projects it changed", async () => {
    writeWorkspace({ orders: true, billing: true })
    await subagentEdits("orders/README.md")

    const { exitCode, stdout } = await hook("subagent-stop", subagentStopInput())

    expect(exitCode).toBe(0)
    const { decision, reason } = JSON.parse(stdout)
    expect(decision).toBe("block")
    expect(reason).toContain("Fix these failures yourself before you answer")
    expect(reason).toContain("orders/checkstyle")
    expect(reason).not.toContain("billing/checkstyle")
  })

  it("lets the subagent stop after 3 blocks, though Copilot gives a subagent's stop stop_hook_active false", async () => {
    writeWorkspace({ orders: true, billing: false })
    await subagentEdits("orders/README.md")

    for (const attempt of [1, 2, 3]) {
      expect(JSON.parse((await hook("subagent-stop", subagentStopInput())).stdout).reason).toContain(`(attempt ${attempt} of 3)`)
    }
    const fourth = await hook("subagent-stop", subagentStopInput())
    expect(fourth.exitCode).toBe(0)
    expect(JSON.parse(fourth.stdout)).not.toHaveProperty("decision")
  })

  it("gives the main agent the first report, the last answer and the failures once the attempts run out", async () => {
    writeWorkspace({ orders: true, billing: false })
    await subagentEdits("orders/README.md")
    const answers = ["REPORT: changed Order.java.", "Still blocked.", "Blocked again."]
    for (const response of answers) {
      const output = JSON.parse((await hook("subagent-stop", subagentStopInput("writer-1", { response }))).stdout)
      expect(Object.keys(output)).toEqual(["decision", "reason"])
    }

    const { stdout } = await hook("subagent-stop", subagentStopInput("writer-1", { response: "I cannot fix it." }))

    const output = JSON.parse(stdout)
    expect(Object.keys(output)).toEqual(["modifiedResponse"])
    expect(output.modifiedResponse).toMatch(/^REPORT: changed Order\.java\.\n/)
    expect(output.modifiedResponse).toContain("They still fail after 3 attempts")
    expect(output.modifiedResponse).toContain("✗ orders/checkstyle")
    expect(output.modifiedResponse).toContain("I cannot fix it.")
    expect(output.modifiedResponse).not.toContain("Blocked again.")
  })

  it("gives the main agent the first report with the last answer once the subagent fixed the failures", async () => {
    writeWorkspace({ orders: true, billing: false })
    await subagentEdits("orders/README.md")
    await hook("subagent-stop", subagentStopInput("writer-1", { response: "REPORT: changed Order.java." }))
    writeWorkspace({ orders: false, billing: false })

    const { stdout } = await hook("subagent-stop", subagentStopInput("writer-1", { response: "Fixed the import." }))

    expect(JSON.parse(stdout).modifiedResponse).toBe(
      "REPORT: changed Order.java.\n\n---\n\nInterlint: the checks failed after this report, so the subagent went on to fix them. They pass now.\n\nThe subagent's last answer:\n\nFixed the import.",
    )
    // The next turn of the same subagent never gets this turn's report.
    await subagentEdits("orders/README.md")
    expect((await hook("subagent-stop", subagentStopInput())).stdout).toBe("")
  })

  it("keeps the first report when the user pauses Interlint before the subagent stops again", async () => {
    writeWorkspace({ orders: true, billing: false })
    await subagentEdits("orders/README.md")
    await hook("subagent-stop", subagentStopInput("writer-1", { response: "REPORT" }))
    await hook("user-prompt", JSON.stringify({ sessionId: "session-1", cwd: projectDir, prompt: "interlint: pause" }))

    const { stdout } = await hook("subagent-stop", subagentStopInput("writer-1", { response: "Last." }))

    expect(JSON.parse(stdout).modifiedResponse).toMatch(/^REPORT\n[^]*They did not run again\.[^]*Last\.$/)
  })

  it("keeps each subagent's report apart, and leaves the answer alone when there was none to keep", async () => {
    writeWorkspace({ orders: true, billing: false })
    await subagentEdits("orders/README.md", "writer-1")
    await subagentEdits("orders/README.md", "writer-2")
    await hook("subagent-stop", subagentStopInput("writer-1", { response: "ONE" }))
    await hook("subagent-stop", subagentStopInput("writer-2", { response: undefined }))
    writeWorkspace({ orders: false, billing: false })

    expect((await hook("subagent-stop", subagentStopInput("writer-2"))).stdout).toBe("")
    expect(JSON.parse((await hook("subagent-stop", subagentStopInput("writer-1"))).stdout).modifiedResponse).toMatch(/^ONE\n/)
  })

  /** A `userPromptSubmitted` input in a subagent: Copilot gives one for its task, each later message and each block. */
  function subagentPrompt(prompt: string) {
    return JSON.stringify({ ...inSubagent("writer-1"), timestamp: 1794468826000, cwd: projectDir, prompt })
  }

  it("keeps the first report when the subagent gets Interlint's block as its next prompt", async () => {
    writeWorkspace({ orders: true, billing: false })
    await subagentEdits("orders/README.md")
    const blocked = await hook("subagent-stop", subagentStopInput("writer-1", { response: "REPORT" }))
    await hook("user-prompt", subagentPrompt(JSON.parse(blocked.stdout).reason))
    writeWorkspace({ orders: false, billing: false })

    const { stdout } = await hook("subagent-stop", subagentStopInput("writer-1", { response: "Fixed." }))

    expect(JSON.parse(stdout).modifiedResponse).toMatch(/^REPORT\n/)
  })

  it("forgets the report of an interrupted turn when the subagent gets another task", async () => {
    writeWorkspace({ orders: true, billing: false })
    await subagentEdits("orders/README.md")
    await hook("subagent-stop", subagentStopInput("writer-1", { response: "OLD REPORT" }))
    // The user interrupts it here, so it never stops again, and the main agent then sends it another task.
    await hook("user-prompt", subagentPrompt("Now rename Order."))
    await hook("subagent-stop", subagentStopInput("writer-1", { response: "NEW REPORT" }))
    writeWorkspace({ orders: false, billing: false })

    const { stdout } = await hook("subagent-stop", subagentStopInput("writer-1", { response: "Fixed." }))

    expect(JSON.parse(stdout).modifiedResponse).toMatch(/^NEW REPORT\n/)
    expect(stdout).not.toContain("OLD REPORT")
  })

  it("does not fail when a kept report cannot be removed, such as one an antivirus holds", () => {
    const agent = { sessionId: "session-1", agentId: "writer-1" }
    fileSubagentReports.save(agent, "REPORT")
    const dir = join(stateDir, "interlint", "subagent-reports")
    const file = join(dir, readdirSync(dir)[0]!)
    // A directory in its place is what removing a file fails on in every system.
    rmSync(file)
    mkdirSync(file)

    expect(() => fileSubagentReports.forget(agent)).not.toThrow()
  })

  it("counts the blocks of each subagent on its own", async () => {
    writeWorkspace({ orders: true, billing: false })
    await subagentEdits("orders/README.md", "writer-1")
    await hook("subagent-stop", subagentStopInput("writer-1"))
    await subagentEdits("orders/README.md", "writer-2")

    expect(JSON.parse((await hook("subagent-stop", subagentStopInput("writer-2"))).stdout).reason).toContain("(attempt 1 of 3)")
  })

  /** A `subagentStart` input, as Copilot gives it: the session in `sessionId` and `parentAgentId`. */
  function subagentStartInput(agentId = "writer-1") {
    return JSON.stringify({
      sessionId: "session-1",
      timestamp: 1794468825000,
      cwd: projectDir,
      transcriptPath: join(tempDir, "events.jsonl"),
      agentName: "general-purpose",
      agentId,
      agentType: "general-purpose",
      parentAgentId: "session-1",
    })
  }

  it("blocks a subagent that changed a file with a shell command, with the failures of only the projects it changed", async () => {
    writeWorkspace({ orders: true, billing: true })
    expect(await hook("subagent-start", subagentStartInput())).toEqual({ exitCode: 0, stdout: "", stderr: "" })
    // A shell command writes the file: no post-edit hook runs.
    writeFileSync(join(projectDir, "orders", "Order.java"), "class Order {}\n")

    const { exitCode, stdout } = await hook("subagent-stop", subagentStopInput())

    expect(exitCode).toBe(0)
    const { decision, reason } = JSON.parse(stdout)
    expect(decision).toBe("block")
    expect(reason).toContain("orders/checkstyle")
    expect(reason).not.toContain("billing/checkstyle")
  })

  it("runs nothing when a subagent that changed no file, by any means, stops", async () => {
    writeWorkspace({ orders: true, billing: true })
    await hook("subagent-start", subagentStartInput())

    expect(await hook("subagent-stop", subagentStopInput())).toEqual({ exitCode: 0, stdout: "", stderr: "" })
  })

  it("checks the shell changes of a subagent's next turn, after its checks passed", async () => {
    writeWorkspace({ orders: false, billing: false })
    // Both checks fail once `failing` exists, a file outside both projects, so creating it changes neither.
    for (const name of ["orders", "billing"]) {
      writeFileSync(join(projectDir, name, "check.mjs"), `import { existsSync } from "node:fs"\nprocess.exit(existsSync("../failing") ? 1 : 0)\n`)
    }
    await hook("subagent-start", subagentStartInput())
    writeFileSync(join(projectDir, "orders", "Order.java"), "class Order {}\n")
    expect((await hook("subagent-stop", subagentStopInput())).stdout).toBe("")

    // Copilot sends the subagent another message, with no subagentStart, and its shell command changes orders only.
    writeFileSync(join(projectDir, "failing"), "")
    writeFileSync(join(projectDir, "orders", "Order.java"), "class Order { int id; }\n")
    const { stdout } = await hook("subagent-stop", subagentStopInput())

    expect(JSON.parse(stdout).reason).toContain("orders/checkstyle")
    expect(JSON.parse(stdout).reason).not.toContain("billing/checkstyle")
  })

  it("does not check another subagent's shell changes made before it started", async () => {
    writeWorkspace({ orders: true, billing: true })
    await hook("subagent-start", subagentStartInput("writer-1"))
    writeFileSync(join(projectDir, "orders", "Order.java"), "class Order {}\n")
    await hook("subagent-start", subagentStartInput("reviewer-1"))

    expect(await hook("subagent-stop", subagentStopInput("reviewer-1"))).toEqual({ exitCode: 0, stdout: "", stderr: "" })
  })
})

describe("the metrics of the Copilot hooks", () => {
  function metricLines(): Record<string, unknown>[] {
    const dir = join(stateDir, "interlint", "metrics")
    if (!existsSync(dir)) return []
    return readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith(".jsonl"))
      .flatMap((path) => readFileSync(join(dir, path), "utf8").trimEnd().split("\n"))
      .map((line) => JSON.parse(line))
  }

  /** A session's `events.jsonl` whose last answer came from `model`, as Copilot writes it. */
  function writeEvents(model: string): string {
    const path = join(tempDir, "events.jsonl")
    const events = [
      { type: "session.model_change", data: { newModel: "auto" } },
      { type: "assistant.message", data: { model: "earlier-model", content: "" } },
      { type: "assistant.message", data: { model, content: "Done." } },
      { type: "hook.start", data: { hookType: "postToolUse" } },
    ]
    writeFileSync(path, events.map((event) => `${JSON.stringify(event)}\n`).join(""))
    return path
  }

  it("keeps agent copilot, the session and the model of an edit", async () => {
    writeCheck("edit", PASSING_XML)

    await hook("post-edit", postToolUse(JAVA_FILE(), { transcriptPath: writeEvents("mai-code-1.1-flash") }))

    const [line] = metricLines()
    expect(line).toMatchObject({ when: "edit", check: "architecture", agent: "copilot", session: "session-1", model: "mai-code-1.1-flash" })
    expect(line).not.toHaveProperty("subagent")
  })

  it("keeps agent copilot for a stop, and a subagent's type without a model it cannot tell apart", async () => {
    writeCheck("task-end", PASSING_XML)
    const transcriptPath = writeEvents("mai-code-1.1-flash")
    await hook("post-edit", postToolUse(JAVA_FILE(), { ...inSubagent("a1"), transcriptPath }))

    await hook("subagent-stop", subagentStopInput("a1", { transcriptPath }))

    const line = metricLines().at(-1)
    expect(line).toMatchObject({ when: "task-end", agent: "copilot", subagent: true, agentType: "general-purpose" })
    expect(line).not.toHaveProperty("model")
  })
})

describe("parseCopilotHookInput", () => {
  const patchInput = (patch: string) => JSON.stringify({ sessionId: "s", toolName: "apply_patch", toolArgs: patch })

  it("reads every file a patch adds or updates, with the lines it adds to each, and leaves deleted files out", () => {
    const patch = [
      "*** Begin Patch",
      "*** Add File: src/A.java",
      "+class A {}",
      "+",
      "*** Update File: src/B.java",
      "@@",
      "-old",
      "+new",
      "*** Delete File: src/C.java",
      "*** End Patch",
    ].join("\n")

    expect(parseCopilotHookInput(patchInput(patch)).edits).toEqual([
      { path: "src/A.java", linesWritten: 2 },
      { path: "src/B.java", linesWritten: 1 },
    ])
  })

  it("gives a moved file its new path, with the lines written before and after the move", () => {
    const patch = ["*** Begin Patch", "*** Update File: src/Old.java", "+one", "*** Move to: src/New.java", "+two", "*** End Patch"].join("\r\n")

    expect(parseCopilotHookInput(patchInput(patch)).edits).toEqual([{ path: "src/New.java", linesWritten: 2 }])
  })

  it("reads the same tools that the post-edit matcher of init --agent copilot lets through", () => {
    const [file] = copilotHookFiles(".")
    const { hooks } = JSON.parse(file?.content ?? "{}")

    expect(hooks.postToolUse[0].matcher.split("|")).toEqual([...EDIT_TOOLS])
  })

  it("reads the same shell tools that the pre-shell matcher of init --agent copilot lets through", () => {
    const [file] = copilotHookFiles(".")
    const { hooks } = JSON.parse(file?.content ?? "{}")

    expect(hooks.preToolUse[1].matcher.split("|")).toEqual([...SHELL_TOOLS])
  })

  it("reads a shell tool's command and keeps its other arguments", () => {
    const input = JSON.stringify({ sessionId: "s", toolName: "powershell", toolArgs: { command: "mvn test", mode: "async", detach: true } })

    expect(parseCopilotHookInput(input).shell).toEqual({
      tool: "powershell",
      command: "mvn test",
      args: { command: "mvn test", mode: "async", detach: true },
    })
  })

  it("reads no shell call from an edit tool or an empty command", () => {
    expect(parseCopilotHookInput(postToolUse("Order.java")).shell).toBeUndefined()
    expect(parseCopilotHookInput(JSON.stringify({ sessionId: "s", toolName: "bash", toolArgs: { command: " " } })).shell).toBeUndefined()
  })
})

describe("interlint hook copilot pre-shell", () => {
  const POWERSHELL_INTERLINT =
    "$ProgressPreference = 'SilentlyContinue'; & (Get-Command interlint -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source"
  const POWERSHELL_EXE = "([Diagnostics.Process]::GetCurrentProcess().MainModule.FileName)"
  const base64 = (text: string) => Buffer.from(text).toString("base64")

  beforeEach(() => writeCheck("task-end", PASSING_XML))

  /** `interlint` on the PATH, as npm installs it: a `.cmd` shim on Windows, an executable script elsewhere. */
  function interlintOnPath() {
    const binDir = join(tempDir, "bin")
    mkdirSync(binDir, { recursive: true })
    const name = process.platform === "win32" ? "interlint.cmd" : "interlint"
    writeFileSync(join(binDir, name), "")
    chmodSync(join(binDir, name), 0o755)
    vi.stubEnv("PATH", `${binDir}${delimiter}${process.env.PATH ?? ""}`)
  }

  /** A `preToolUse` input of Copilot's shell tool, as the spike of 22/11/2026 saw it. */
  function preShell(command: string, extra: Record<string, unknown> = {}, tool = "powershell") {
    return JSON.stringify({
      sessionId: "session-1",
      timestamp: 1795302320578,
      cwd: projectDir,
      toolCallId: "call_1",
      toolName: tool,
      toolArgs: { command, description: "Run the tests", ...extra },
    })
  }

  describe("with interlint on the PATH", () => {
    beforeEach(interlintOnPath)

    it("wraps a Maven command in interlint lock, keeping the tool's other arguments", async () => {
      const { exitCode, stdout } = await hook("pre-shell", preShell("cd orders; ./mvnw -q test", { mode: "async", detach: true }))

      expect(exitCode).toBe(0)
      const { modifiedArgs } = JSON.parse(stdout)
      expect(modifiedArgs).toMatchObject({ description: "Run the tests", mode: "async", detach: true })
      expect(modifiedArgs.command).toBe(
        `${POWERSHELL_INTERLINT} lock --cwd '${projectDir}' --shell powershell --shell-path ${POWERSHELL_EXE} --command ${base64("cd orders; ./mvnw -q test")}`,
      )
    })

    it("wraps a Maven command for bash in the same shell", async () => {
      const { stdout } = await hook("pre-shell", preShell("mvnd verify", {}, "bash"))

      expect(JSON.parse(stdout).modifiedArgs.command).toBe(
        `interlint lock --cwd '${projectDir}' --shell bash --shell-path "$BASH" --command ${base64("mvnd verify")}`,
      )
    })

    it("leaves a command without Maven as it is", async () => {
      expect(await hook("pre-shell", preShell("git status"))).toEqual({ exitCode: 0, stdout: "", stderr: "" })
      expect(await hook("pre-shell", preShell("cat mvnw.properties"))).toEqual({ exitCode: 0, stdout: "", stderr: "" })
    })

    it("leaves a line that runs more than Maven as it is, so permission rules still see it, and says why in Copilot's log", async () => {
      expect(await hook("pre-shell", preShell("mvn test && git push"))).toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "interlint: this command runs more than Maven, so it runs without waiting for Interlint's checks\n",
      })
    })

    it("leaves a tool that is no shell as it is", async () => {
      expect(await hook("pre-shell", postToolUse(JAVA_FILE()))).toEqual({ exitCode: 0, stdout: "", stderr: "" })
    })
  })

  it("leaves a Maven command as it is when interlint is not on the PATH, and says why in Copilot's log", async () => {
    vi.stubEnv("PATH", tempDir)

    expect(await hook("pre-shell", preShell("mvn test"))).toEqual({
      exitCode: 0,
      stdout: "",
      stderr: "interlint: interlint is not on the PATH, so this Maven command runs without waiting for Interlint's checks\n",
    })
  })
})

describe("lockedShellCommand", () => {
  const call = (command: string, tool: "powershell" | "bash") => ({ tool, command, args: { command } })

  it("doubles every quote that ends a PowerShell string in the project path, the typographic ones too", () => {
    expect(lockedShellCommand(call("mvn test", "powershell"), "C:\\work\\it's \u2018a\u2019 \u201Ab\u201B")).toContain(
      "--cwd 'C:\\work\\it''s \u2018\u2018a\u2019\u2019 \u201A\u201Ab\u201B\u201B' ",
    )
  })

  it("closes and reopens the bash string around a quote in the project path", () => {
    expect(lockedShellCommand(call("mvn test", "bash"), "/work/it's")).toContain("--cwd '/work/it'\\''s' ")
  })
})

describe("the progress lines of the Copilot hooks", () => {
  it("tells the user which checks failed after an edit, before the context for the agent", async () => {
    writeCheck("edit", VIOLATIONS_XML)

    const { stdout } = await hook("post-edit", postToolUse(JAVA_FILE()))

    expect(progress).toEqual([{ message: "✗ Interlint · checks failed after this edit: architecture" }])
    expect(JSON.parse(stdout).additionalContext).toContain("ARCH-01")
  })

  it("tells the user which checks passed after an edit", async () => {
    writeCheck("edit", PASSING_XML)

    await hook("post-edit", postToolUse(JAVA_FILE()))

    expect(progress).toEqual([{ message: expect.stringMatching(/^✓ Interlint · checks passed: architecture \(\d+(\.\d+)?m?s\)$/) }])
  })

  it("writes no line when no check runs", async () => {
    writeCheck("edit", VIOLATIONS_XML)

    await hook("post-edit", postToolUse(join(projectDir, "README.md")))

    expect(progress).toEqual([])
  })

  it("tells the user when a stop blocks, and when the task may end with failures", async () => {
    writeCheck("task-end", VIOLATIONS_XML)
    await hook("post-edit", postToolUse(join(projectDir, "README.md")))

    await hook("stop", agentStop(false))
    expect(progress).toEqual([{ message: "✗ Interlint · the task cannot end yet (attempt 1 of 3)." }])

    await hook("stop", agentStop(true))
    await hook("stop", agentStop(true))
    await hook("stop", agentStop(true))
    expect(progress).toEqual([{ message: "✗ Interlint · the checks still fail after 3 attempts, so the task may end." }])
  })

  it("tells the user when the task-end checks pass", async () => {
    writeCheck("task-end", PASSING_XML)
    await hook("post-edit", postToolUse(join(projectDir, "README.md")))

    await hook("stop", agentStop(false))

    expect(progress).toEqual([{ message: expect.stringMatching(/^✓ Interlint · checks passed: architecture \(\d+(\.\d+)?m?s\)$/) }])
  })

  it("tells the user when a subagent's stop blocks", async () => {
    writeCheck("task-end", VIOLATIONS_XML)
    await hook("post-edit", postToolUse(join(projectDir, "README.md"), inSubagent("writer-1")))

    const { stdout } = await hook("subagent-stop", subagentStopInput())

    expect(JSON.parse(stdout).decision).toBe("block")
    expect(progress).toEqual([{ message: "✗ Interlint · the task cannot end yet (attempt 1 of 3)." }])
  })
})

describe("withRunningNotice", () => {
  function fakeIo() {
    let stdout = ""
    return { io: { cwd: ".", stdout: (text: string) => (stdout += text), stderr: () => {} }, written: () => stdout }
  }

  it("tells the user the checks are running, in a line Copilot drops, once they run longer than the delay", async () => {
    const { io, written } = fakeIo()

    const result = await withRunningNotice(io, () => new Promise((done) => setTimeout(() => done("ran"), 50)), 10)

    expect(result).toBe("ran")
    expect(written()).toBe(`${JSON.stringify({ type: "progress", message: "Interlint: running checks", temporary: true })}\n`)
  })

  it("writes nothing when the checks end before the delay", async () => {
    const { io, written } = fakeIo()

    await withRunningNotice(io, async () => "ran", 1000)
    await new Promise((done) => setTimeout(done, 20))

    expect(written()).toBe("")
  })
})

describe("interlint hook copilot", () => {
  it("exits 1 for an unknown event, so a typo never blocks the agent", async () => {
    const { exitCode, stderr } = await hook("post-commit", "{}")

    expect(exitCode).toBe(1)
    expect(stderr).toContain("copilot hooks are session-start, user-prompt, pre-edit, pre-shell, post-edit, stop, subagent-start and subagent-stop")
  })
})
