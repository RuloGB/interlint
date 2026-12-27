import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cmdFindsCommand, runCommand, shFindsCommand, toPlatformCommand } from "../src/adapters/driven/process/command-runner.js"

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
    cwd = mkdtempSync(join(tmpdir(), "interlint-run-"))
  })

  afterEach(() => rmSync(cwd, { recursive: true, force: true }))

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
  describe.runIf(process.platform === "win32")("mvnd in a Copilot hook", () => {
    let project: string

    beforeEach(() => {
      const bin = join(cwd, "bin")
      project = join(cwd, "a (project) & more!")
      for (const dir of [bin, project]) mkdirSync(dir)
      writeFileSync(join(bin, "mvnd.cmd"), `@node "%~dp0mvnd.mjs" %*\r\n`)
      writeFileSync(
        join(bin, "mvnd.mjs"),
        `console.log(JSON.stringify([process.argv.slice(2), process.cwd(), process.env.INTERLINT_FILES ?? null]))
console.error("warning: ñ")
if (process.argv.includes("chatty")) for (let i = 1; i <= 20000; i++) console.log("line " + i)
process.exit(process.argv.includes("fail") ? 3 : 0)
`,
      )
      vi.stubEnv("PATH", `${bin};${process.env.PATH}`)
    })
    afterEach(() => vi.unstubAllEnvs())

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

    it("runs mvnd as elsewhere when PowerShell cannot be started", async () => {
      vi.stubEnv("COPILOT_CLI", "1")
      vi.stubEnv("PATH", `${join(cwd, "bin")};${dirname(process.execPath)}`)

      expect(await runCommand("mvnd fail", project)).toMatchObject({ exitCode: 3 })
    })
  })
})
