import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/** What PowerShell runs before the script it is given. */
const powershell = vi.hoisted(() => ({ prelude: "" }))

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>()
  const spawn = (...args: unknown[]) => {
    if (args[0] === "powershell.exe" && powershell.prelude !== "") {
      const given = args[1] as string[]
      args[1] = [...given.slice(0, -1), `${powershell.prelude}; ${given.at(-1)}`]
    }
    return (actual.spawn as (...spawnArgs: unknown[]) => ReturnType<typeof actual.spawn>)(...args)
  }
  return { ...actual, spawn }
})

const { cmdFindsCommand, runCommand, shFindsCommand, toPlatformCommand } = await import(
  "../src/adapters/driven/process/command-runner.js"
)

/** A `Start-Process` that starts the program and then gives something else, whose `WaitForExit` runs `body`. */
const losesProcess = (body: string) =>
  "function Start-Process { $null = Microsoft.PowerShell.Management\\Start-Process @args; " +
  `New-Object psobject | Add-Member ScriptMethod WaitForExit { ${body} } -PassThru }`

/** A `Start-Process` that comes back once the program has ended, as on a slow machine. */
const COMES_BACK_LATE =
  "function Start-Process { $process = Microsoft.PowerShell.Management\\Start-Process @args; " +
  "while (-not $process.HasExited) { Start-Sleep -Milliseconds 50 }; $process }"

describe("toPlatformCommand", () => {
  it("turns a leading ./ into .\\ on Windows, so cmd.exe finds mvnw.cmd", () => {
    expect(toPlatformCommand("./mvnw -q test -Dtest=ArchitectureRulesTest", "win32")).toBe(
      ".\\mvnw -q test -Dtest=ArchitectureRulesTest",
    )
  })

  it("leaves ./ inside the arguments alone", () => {
    expect(toPlatformCommand("mvnd -f ./pom.xml test", "win32")).toBe("mvnd -f ./pom.xml test")
  })

  it("leaves the command alone on other platforms", () => {
    expect(toPlatformCommand("./mvnw test", "linux")).toBe("./mvnw test")
  })
})

// cmd.exe rules: Windows paths, case-insensitive files. Interlint looks commands up this way only on Windows.
describe.runIf(process.platform === "win32")("cmdFindsCommand", () => {
  let cwd: string
  let bin: string
  const env = () => ({ PATH: bin, PATHEXT: ".COM;.EXE;.BAT;.CMD" })

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "interlint-cmd-"))
    bin = join(cwd, "bin")
    mkdirSync(bin)
    writeFileSync(join(bin, "npm.cmd"), "")
    writeFileSync(join(cwd, "mvnw.cmd"), "")
    writeFileSync(join(cwd, "script.sh"), "")
  })

  afterEach(() => rmSync(cwd, { recursive: true, force: true }))

  it.each(["npm test", "NPM.CMD test", "mvnw test", ".\\mvnw test", "cd web && npm test", "echo ok", "\"npm\" test"])(
    "finds %s",
    (command) => {
      expect(cmdFindsCommand(command, cwd, env())).toBe(true)
    },
  )

  it.each(["vitest run", "interlint-no-such-command-f24", ".\\gradlew build", "script.sh"])("does not find %s", (command) => {
    expect(cmdFindsCommand(command, cwd, env())).toBe(false)
  })
})

// POSIX rules: executable files only. Interlint looks commands up this way only off Windows. Case is left out: macOS file systems ignore it.
describe.runIf(process.platform !== "win32")("shFindsCommand", () => {
  let cwd: string
  let bin: string
  const env = () => ({ PATH: bin })

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "interlint-sh-"))
    bin = join(cwd, "bin")
    mkdirSync(bin)
    for (const [file, mode] of [[join(bin, "npm"), 0o755], [join(cwd, "run.sh"), 0o755], [join(cwd, "plain.sh"), 0o644]] as const) {
      writeFileSync(file, "")
      chmodSync(file, mode)
    }
  })

  afterEach(() => rmSync(cwd, { recursive: true, force: true }))

  it.each(["npm test", "./run.sh", "cd web && npm test", "echo ok", "FOO=1 vitest run", "$RUNNER test", "'npm' test"])(
    "finds %s",
    (command) => {
      expect(shFindsCommand(command, cwd, env())).toBe(true)
    },
  )

  it.each(["vitest run", "interlint-no-such-command-f24", "./plain.sh", "./gradlew build"])("does not find %s", (command) => {
    expect(shFindsCommand(command, cwd, env())).toBe(false)
  })
})

describe("runCommand", () => {
  let cwd: string

  beforeEach(() => {
    // The long name: Windows may give the temporary folder with a short one, such as RUNNER~1, which PowerShell expands.
    cwd = realpathSync.native(mkdtempSync(join(tmpdir(), "interlint-run-")))
  })

  // Windows keeps a directory until the last process in it ends. `rmSync` does not wait for that.
  afterEach(() => rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

  it("counts the lines it leaves out to keep the output bounded", async () => {
    writeFileSync(join(cwd, "chatty.mjs"), 'for (let i = 1; i <= 20000; i++) console.log(`line ${i}`)\n')

    const { exitCode, output, droppedLines = 0 } = await runCommand("node chatty.mjs", cwd)

    const kept = output.trimEnd().split(/\r?\n/)
    expect(exitCode).toBe(0)
    expect(droppedLines).toBeGreaterThan(0)
    expect(kept.at(-1)).toBe("line 20000")
    expect(droppedLines + kept.length).toBe(20000)
  })

  it("does not take a command that started and exited 127 for one that was not found", async () => {
    writeFileSync(join(cwd, "nested.mjs"), "process.exit(127)\n")

    expect(await runCommand("node nested.mjs", cwd)).toEqual({ exitCode: 127, output: "" })
  })

  describe("the files given to the command", () => {
    const show = "node show.mjs"

    beforeEach(() => writeFileSync(join(cwd, "show.mjs"), "console.log(JSON.stringify(process.env.INTERLINT_FILES ?? null))"))
    afterEach(() => vi.unstubAllEnvs())

    const shown = async (files?: string[]) => JSON.parse((await runCommand(show, cwd, files)).output)

    it("are in INTERLINT_FILES, one per line", async () => {
      expect(await shown(["src/A.java", "with space/ñ & %PATH%.java"])).toBe("src/A.java\nwith space/ñ & %PATH%.java")
      expect(process.env.INTERLINT_FILES).toBeUndefined()
    })

    it("leave INTERLINT_FILES unset when there are none, even when Interlint itself has it", async () => {
      vi.stubEnv("INTERLINT_FILES", "from/outside.java")

      expect(await shown()).toBeNull()
    })

    it("leave INTERLINT_FILES unset when the list cannot be given whole", async () => {
      expect(await shown(Array.from({ length: 2000 }, (_, index) => `src/main/java/shop/Order${index}.java`))).toBeNull()
      expect(await shown(["a\nb.java"])).toBeNull()
    })
  })

  it("marks a command that does not exist as not found", async () => {
    expect(await runCommand("interlint-no-such-command-f24", cwd)).toMatchObject({ notFound: true })
  })

  // In a Copilot hook on Windows, `mvnd` runs apart from the hook's output. The result must be the same.
  // The first PowerShell of a CI machine can take seconds to start.
  describe.runIf(process.platform === "win32")("mvnd in a Copilot hook", { timeout: 30_000 }, () => {
    let project: string

    beforeEach(() => {
      const bin = join(cwd, "bin")
      project = join(cwd, "a (project) & more!")
      for (const dir of [bin, project]) mkdirSync(dir)
      writeFileSync(join(bin, "mvnd.cmd"), `@node "%~dp0mvnd.mjs" %*\r\n`)
      writeFileSync(
        join(bin, "mvnd.mjs"),
        `import { appendFileSync } from "node:fs"
console.log(JSON.stringify([process.argv.slice(2), process.cwd(), process.env.INTERLINT_FILES ?? null]))
console.error("warning: ñ")
if (process.argv.includes("count")) appendFileSync("runs.txt", "run\\n")
if (process.argv.includes("chatty")) for (let i = 1; i <= 20000; i++) console.log("line " + i)
process.exit(process.argv.includes("fail") ? 3 : 0)
`,
      )
      vi.stubEnv("PATH", `${bin};${process.env.PATH}`)
      // So that nothing Interlint leaves behind outlives the test.
      for (const name of ["TEMP", "TMP"]) vi.stubEnv(name, cwd)
    })
    afterEach(() => {
      vi.unstubAllEnvs()
      powershell.prelude = ""
    })

    it.each([
      ["mvnd -q verify"],
      ["mvnd fail"],
      ['mvnd "-Dname=a b" "x & y" -Dbang=! -Dpercent=100%'],
      ["mvnd one && mvnd two"],
      ["mvnd chatty"],
    ])("gives for %s what it gives outside Copilot", async (command) => {
      const files = ["src/A.java", "with space/ñ & %PATH%.java"]
      vi.stubEnv("COPILOT_CLI", "")
      const outside = await runCommand(command, project, files)
      vi.stubEnv("COPILOT_CLI", "1")

      expect(await runCommand(command, project, files)).toEqual(outside)
      expect(outside.output).not.toBe("")
    })

    it("marks a missing mvnd as not found", async () => {
      vi.stubEnv("COPILOT_CLI", "1")
      vi.stubEnv("PATH", `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0`)

      expect(await runCommand("mvnd verify", project)).toMatchObject({ exitCode: 1, notFound: true })
    })

    it.each([
      ["cannot wait for it", "throw 'the process is gone'", "the process is gone"],
      ["cannot read its exit code", "", "could not read the exit code"],
    ])("runs mvnd only once, and fails with the reason, when PowerShell %s", async (_, waitForExit, reason) => {
      vi.stubEnv("COPILOT_CLI", "1")
      powershell.prelude = losesProcess(waitForExit)

      const { exitCode, output } = await runCommand("mvnd count", project)

      expect(exitCode).not.toBe(0)
      expect(output).toContain(reason)
      await vi.waitFor(() => expect(readFileSync(join(project, "runs.txt"), "utf8")).toBe("run\n"), 5_000)
    })

    it.each([
      ["mvnd verify", 0],
      ["mvnd fail", 3],
    ])("gives the result of %s when it ends before PowerShell waits for it", async (command, exitCode) => {
      const outside = await runCommand(command, project)
      vi.stubEnv("COPILOT_CLI", "1")
      powershell.prelude = COMES_BACK_LATE

      expect(await runCommand(command, project)).toEqual(outside)
      expect(outside.exitCode).toBe(exitCode)
    })

    it("runs mvnd as elsewhere when the temporary folder cannot be written", async () => {
      vi.stubEnv("COPILOT_CLI", "1")
      for (const name of ["TEMP", "TMP"]) vi.stubEnv(name, join(cwd, "no", "such", "folder"))

      expect(await runCommand("mvnd fail", project)).toMatchObject({ exitCode: 3 })
    })

    it("runs mvnd as elsewhere when PowerShell cannot be started", async () => {
      vi.stubEnv("COPILOT_CLI", "1")
      vi.stubEnv("PATH", `${join(cwd, "bin")};${dirname(process.execPath)}`)

      expect(await runCommand("mvnd fail", project)).toMatchObject({ exitCode: 3 })
    })
  })
})
