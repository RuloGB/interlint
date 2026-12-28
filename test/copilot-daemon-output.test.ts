import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

/** How long the process the fake `mvnd` leaves behind lives: well past the end of the hook. */
const DAEMON_MS = 12_000

let scratch: string
let projectDir: string

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "interlint-daemon-"))
  projectDir = join(scratch, "a project")
  const bin = join(scratch, "bin")
  for (const dir of [bin, projectDir]) mkdirSync(dir)
  writeFileSync(join(bin, "mvnd.cmd"), `@node "%~dp0mvnd.mjs" %*\r\n`)
  writeFileSync(
    join(bin, "mvnd.mjs"),
    `import { spawn } from "node:child_process"
spawn(process.execPath, ["-e", "setTimeout(() => {}, ${DAEMON_MS})"], { cwd: ${JSON.stringify(tmpdir())}, detached: true, stdio: "ignore", windowsHide: true }).unref()
console.log("[ERROR] the build says " + process.argv.slice(2).join(" "))
process.exit(1)
`,
  )
  writeFileSync(join(projectDir, "interlint.yaml"), "checks:\n  - name: style\n    run: mvn -q verify\n    report: exit-code\n    when: edit\n")
})

// Windows keeps a directory until the last process in it ends. `rmSync` does not wait for that.
afterEach(() => rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

/** Runs the built hook through PowerShell, as Copilot does on Windows, and waits until nothing holds its output. */
function postEdit(): Promise<{ stdout: string; ms: number }> {
  const main = join(import.meta.dirname, "..", "dist", "main.js")
  const { Path, PATH = Path, ...rest } = process.env
  const env = {
    ...rest,
    PATH: `${join(scratch, "bin")}${delimiter}${PATH}`,
    LOCALAPPDATA: join(scratch, "state"),
    COPILOT_CLI: "1",
    COPILOT_PROJECT_DIR: projectDir,
  }
  const input = {
    sessionId: "session-1",
    timestamp: 1,
    cwd: projectDir,
    toolName: "edit",
    toolArgs: { path: join(projectDir, "Order.java"), old_str: "a", new_str: "b" },
    toolResult: { resultType: "success" },
  }
  return new Promise((done, fail) => {
    const startedAt = performance.now()
    const child = spawn("powershell", ["-NoProfile", "-Command", `& '${process.execPath}' '${main}' hook copilot post-edit`], {
      cwd: projectDir,
      env,
      windowsHide: true,
    })
    let stdout = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.on("error", fail)
    child.on("close", () => done({ stdout, ms: performance.now() - startedAt }))
    child.stdin.end(JSON.stringify(input))
  })
}

// Copilot waits until the hook's output closes. A daemon that inherited it kept each edit waiting until the timeout.
describe.runIf(process.platform === "win32")("a Copilot hook that starts the Maven Daemon", () => {
  it("lets go of its output when it ends, with the daemon still running", async () => {
    const { stdout, ms } = await postEdit()

    expect(stdout).toContain("the build says -q verify")
    expect(ms).toBeLessThan(DAEMON_MS - 2_000)
  }, 40_000)
})
