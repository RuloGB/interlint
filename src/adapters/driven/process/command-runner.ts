import { spawn } from "node:child_process"
import { accessSync, constants, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, extname, join, resolve } from "node:path"
import type { CommandResult, CommandRunner } from "../../../application/checking/ports.js"

/** Keeps memory bounded on chatty builds; only the end of the output is ever shown. */
const MAX_OUTPUT_CHARS = 64 * 1024

/** Gives a command the edited files, one per line. Only its process has it. */
const FILES_VARIABLE = "INTERLINT_FILES"

/** Windows takes at most 32,767 characters in a variable. The same limit everywhere, so a check does the same on each. */
const MAX_FILES_CHARS = 32_000

/** The exit codes a POSIX shell gives a command it cannot run (126) or cannot find (127). */
const POSIX_NOT_STARTED = [126, 127]

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD"

/** cmd.exe's own commands, which are no file to find. */
const CMD_BUILTINS = new Set(
  [
    "assoc", "break", "call", "cd", "chdir", "cls", "color", "copy", "date", "del", "dir", "echo", "endlocal", "erase",
    "exit", "for", "ftype", "goto", "if", "md", "mkdir", "mklink", "move", "path", "pause", "popd", "prompt", "pushd",
    "rd", "rem", "ren", "rename", "rmdir", "set", "setlocal", "shift", "start", "time", "title", "type", "ver",
    "verify", "vol",
  ],
)

/** A POSIX shell's own commands, and its keywords, which are no file to find. */
const SH_BUILTINS = new Set(
  [
    ".", ":", "[", "alias", "break", "case", "cd", "command", "continue", "echo", "eval", "exec", "exit", "export",
    "false", "for", "if", "printf", "pwd", "read", "return", "set", "shift", "source", "test", "time", "times", "trap",
    "true", "type", "ulimit", "umask", "unalias", "unset", "until", "wait", "while", "{", "(", "!",
  ],
)

/**
 * `interlint.yaml` is shared across operating systems, but cmd.exe does not run `./mvnw`.
 * On Windows a leading `./` becomes `.\`, which finds `mvnw.cmd`.
 */
export function toPlatformCommand(command: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? command.replace(/^\.\//, ".\\") : command
}

/**
 * Whether cmd.exe finds what `command` starts with: one of its own commands, a file it names from `cwd`, or a file in
 * `cwd` or on the PATH, with a PATHEXT extension. A first word it cannot tell, such as one with `%VAR%`, counts as found.
 */
export function cmdFindsCommand(command: string, cwd: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const name = firstWord(command)
  if (name === undefined || name.includes("%") || CMD_BUILTINS.has(name.toLowerCase())) return true
  const extensions = (env.PATHEXT ?? DEFAULT_PATHEXT).split(";").filter(Boolean).map((ext) => ext.toLowerCase())
  const files = extensions.includes(extname(name).toLowerCase()) ? [name] : extensions.map((ext) => name + ext)
  const dirs = /[\\/:]/.test(name) ? [cwd] : [cwd, ...pathDirs(env)]
  return dirs.some((dir) => files.some((file) => isFile(resolve(dir, file))))
}

/**
 * Whether a POSIX shell finds what `command` starts with: one of its own commands, an executable file it names from
 * `cwd`, or one on the PATH. A first word it cannot tell, such as a variable or an assignment, counts as found.
 */
export function shFindsCommand(command: string, cwd: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const name = firstWord(command)
  if (name === undefined || /[$=`~]/.test(name) || SH_BUILTINS.has(name)) return true
  const dirs = name.includes("/") ? [cwd] : pathDirs(env)
  return dirs.some((dir) => isExecutable(resolve(dir, name)))
}

/**
 * Whether a command that exited with `exitCode` never ran: the shell could not find or start what it starts with.
 * A command that started and passed on such a code from a tool it ran, as `npm test` does without its test runner,
 * did run: its first word is found.
 */
export function didNotStart(
  command: string,
  cwd: string,
  exitCode: number,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  // Run with `/c`, cmd.exe exits 1 for a command it does not recognize, the same as one that ran and failed.
  if (platform === "win32") return exitCode === 1 && !cmdFindsCommand(command, cwd, env)
  return POSIX_NOT_STARTED.includes(exitCode) && !shFindsCommand(command, cwd, env)
}

/**
 * Interlint's own environment, with the edited files when there are some. A list that is too long, or with a path that
 * has a line break, is left out whole: a command given only part of it would miss files without knowing.
 */
function environment(files: string[] = []): NodeJS.ProcessEnv {
  const env = { ...process.env }
  delete env[FILES_VARIABLE]
  const list = files.join("\n")
  const whole = list.length <= MAX_FILES_CHARS && !files.some((file) => /[\r\n]/.test(file))
  return files.length > 0 && whole ? { ...env, [FILES_VARIABLE]: list } : env
}

/** Keeps the end of a command's output and counts the lines left out before it. */
function outputTail(): { append: (text: string) => void; result: (exitCode: number, notFound: boolean) => CommandResult } {
  let output = ""
  let droppedLines = 0
  return {
    append(text) {
      output += text
      const extra = output.length - MAX_OUTPUT_CHARS
      if (extra <= 0) return
      droppedLines += output.slice(0, extra).split("\n").length - 1
      output = output.slice(extra)
    },
    result: (exitCode, notFound) => ({
      exitCode,
      output,
      ...(notFound ? { notFound: true } : {}),
      ...(droppedLines > 0 ? { droppedLines } : {}),
    }),
  }
}

/** Runs a check's `run` command through the shell, as the team would type it. */
export const runCommand: CommandRunner = async (command, cwd, files) => {
  const platformCommand = toPlatformCommand(command)
  const env = environment(files)
  const unattached = holdsCopilotOutput(platformCommand) ? await runUnattached(platformCommand, cwd, env) : undefined
  return unattached ?? runAttached(platformCommand, cwd, env)
}

function runAttached(command: string, cwd: string, env: NodeJS.ProcessEnv): Promise<CommandResult> {
  return new Promise((done) => {
    const { append, result } = outputTail()
    // windowsHide: a parent without a console, such as an agent's desktop app, would otherwise get a console window.
    const child = spawn(command, { cwd, env, shell: true, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
    child.stdout.on("data", (chunk: Buffer) => append(chunk.toString("utf8")))
    child.stderr.on("data", (chunk: Buffer) => append(chunk.toString("utf8")))
    child.on("error", (error) => {
      append(`${error.message}\n`)
      done(result(127, true))
    })
    child.on("close", (code) => {
      const exitCode = code ?? 1
      done(result(exitCode, didNotStart(command, cwd, exitCode)))
    })
  })
}

/**
 * Whether a command may leave a daemon that keeps the output of a Copilot hook open. On Windows Copilot runs its hooks
 * through PowerShell, whose output every process below inherits, and waits until the last one closes it: a hook that
 * started the Maven Daemon waited until its timeout, and then Copilot stopped the daemon too.
 */
function holdsCopilotOutput(command: string): boolean {
  return process.platform === "win32" && process.env.COPILOT_CLI === "1" && /^mvnd(?:\.(?:exe|cmd))?$/i.test(firstWord(command) ?? "")
}

/** What PowerShell writes as soon as the command runs. Without it, the command never started and can run another way. */
const STARTED = "interlint-started"

/**
 * Runs the command in a cmd.exe that inherits nothing, which only the Windows shell API behind `Start-Process` does.
 * The command and its output file go in variables that cmd.exe expands after it reads the line, so no quoting changes
 * them. The inner cmd.exe gets the command as `spawn` with `shell: true` would give it.
 */
const UNATTACHED_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  `$line = '/d /s /v:on /c ">"!INTERLINT_OUTPUT!" 2>&1 cmd.exe /d /s /c "!INTERLINT_COMMAND!""'`,
  "$process = Start-Process -FilePath cmd.exe -ArgumentList $line -WindowStyle Hidden -PassThru",
  `Write-Output '${STARTED}'`,
  // PowerShell gives the exit code only of a process whose handle it opened while the process ran.
  "$null = $process.Handle",
  // `Wait-Process` fails when the process has already ended.
  "$process.WaitForExit()",
  // `exit $null` would be a success.
  "if ($null -eq $process.ExitCode) { throw 'Interlint could not read the exit code of the command' }",
  "exit $process.ExitCode",
].join("; ")

/** Undefined when the command could not start this way, such as without PowerShell. */
function runUnattached(command: string, cwd: string, env: NodeJS.ProcessEnv): Promise<CommandResult | undefined> {
  const dir = temporaryDir()
  if (dir === undefined) return Promise.resolve(undefined)
  const file = join(dir, "output.txt")
  return new Promise<CommandResult | undefined>((done) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", UNATTACHED_SCRIPT], {
      cwd,
      env: { ...env, INTERLINT_COMMAND: command, INTERLINT_OUTPUT: file },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
    let answer = ""
    let failure = ""
    child.stdout.on("data", (chunk: Buffer) => (answer += chunk.toString("utf8")))
    child.stderr.on("data", (chunk: Buffer) => (failure += chunk.toString("utf8")))
    child.on("error", () => done(undefined))
    child.on("close", (code) => {
      if (!answer.includes(STARTED)) return done(undefined)
      const { append, result } = outputTail()
      append(readOr(file, "") + failure)
      const exitCode = code ?? 1
      done(result(exitCode, didNotStart(command, cwd, exitCode)))
    })
  }).finally(() => removeQuietly(dir))
}

/** Undefined when the temporary folder cannot be written. */
function temporaryDir(): string | undefined {
  try {
    return mkdtempSync(join(tmpdir(), "interlint-run-"))
  } catch {
    return undefined
  }
}

function readOr(file: string, fallback: string): string {
  try {
    return readFileSync(file, "utf8")
  } catch {
    return fallback
  }
}

/** A daemon may still hold the file. It is in the temporary folder, so leaving it there breaks nothing. */
function removeQuietly(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // Left for the system to clean.
  }
}

/** The program a command starts with, without the quotes around it. */
function firstWord(command: string): string | undefined {
  return /^\s*(?:"([^"]+)"|'([^']+)'|([^\s&|;<>()]+))/.exec(command)?.slice(1).find((part) => part !== undefined)
}

function pathDirs(env: NodeJS.ProcessEnv): string[] {
  return (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean)
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function isExecutable(path: string): boolean {
  if (!isFile(path)) return false
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Whether the shell `runCommand` uses finds the program `command` starts with, from `cwd`. */
export function findsCommand(command: string, cwd: string, platform: NodeJS.Platform = process.platform): boolean {
  const platformCommand = toPlatformCommand(command, platform)
  return platform === "win32" ? cmdFindsCommand(platformCommand, cwd) : shFindsCommand(platformCommand, cwd)
}
