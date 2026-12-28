import { resolve } from "node:path"
import {
  afterEdit,
  beforeEdit,
  type FeedbackDeps,
  isSetUp,
  mainStop,
  recordSetUp,
  sessionStart,
  type SubagentStopOutcome,
  subagentStart,
  subagentStop,
  userPrompt,
} from "../../../application/feedback/agent-events.js"
import { onlyMaven, runsMaven } from "../../../domain/agent-build.js"
import type { AgentContext } from "../../../domain/metric.js"
import { protectedEditQuestion } from "../../../domain/protected-files.js"
import { type Io, reportError, UsageError } from "../cli/cli-io.js"
import { agentProjectDir, plainPath, projectFiles } from "../cli/project-paths.js"
import {
  COPILOT_HOOK_EVENTS,
  editNote,
  failedLine,
  hookEventNames,
  isHookEvent,
  stopLine,
  withNotice,
  withPassed,
} from "../hooks/hook-text.js"
import { type CopilotHookInput, parseCopilotHookInput } from "./hook-input.js"
import { INTERLINT_PROGRAM, lockedShellCommand } from "./shell-wrap.js"

/**
 * Exit codes as GitHub Copilot reads them: 0 reads the JSON on stdout, 2 is only a warning, and any other code is
 * logged and the agent goes on. A Copilot hook blocks through its JSON, never through its exit code.
 */
export const COPILOT_HOOK_EXIT = { pass: 0, error: 1 } as const

/** Who the hook fires for, for the metrics. The model is the last one in the session's `events.jsonl`. */
function contextOf(input: CopilotHookInput, deps: FeedbackDeps): AgentContext {
  const { sessionId, agentId, agentType, transcriptPath } = input
  const model = transcriptPath === undefined ? undefined : deps.transcriptModel({ path: transcriptPath, agentId })
  return {
    agent: "copilot",
    ...(sessionId === "" ? {} : { session: sessionId }),
    ...(agentId === undefined ? {} : { subagent: true as const }),
    ...(agentType === undefined ? {} : { agentType }),
    ...(model === undefined ? {} : { model }),
  }
}

/** Writes a Copilot hook's JSON output. */
function answer(io: Io, output: Record<string, unknown>): void {
  io.stdout(`${JSON.stringify(output)}\n`)
}

/** How long the checks run before the hook tells the user they are running, as the OpenCode plugin does. */
export const RUNNING_NOTICE_MS = 2 * 1000

/**
 * Shows the user each line of the text in Copilot CLI's timeline. Copilot reads a progress line before the hook's JSON
 * output, keeps it out of that output, and never gives it to the agent. The GitHub Copilot app shows none of them.
 * A temporary line goes away when the next one comes or the hook ends.
 */
function tellUser(io: Io, text: string, temporary = false): void {
  for (const line of text.split("\n")) {
    if (line.trim() !== "") answer(io, { type: "progress", message: line.trimEnd(), ...(temporary ? { temporary } : {}) })
  }
}

/** Runs the checks and, once they run longer than `delayMs`, tells the user they are running. */
export async function withRunningNotice<T>(io: Io, run: () => Promise<T>, delayMs = RUNNING_NOTICE_MS): Promise<T> {
  const timer = setTimeout(() => tellUser(io, "Interlint: running checks", true), delayMs)
  try {
    return await run()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * A GitHub Copilot hook, for Copilot CLI, the GitHub Copilot app and the Copilot agent in VS Code, which share one hook
 * system. Any error exits 1: Copilot logs it and the agent goes on.
 */
export async function copilotHook(args: string[], io: Io, deps: FeedbackDeps): Promise<number> {
  try {
    const [, event, ...extra] = args
    if (!isHookEvent(event, COPILOT_HOOK_EVENTS) || extra.length > 0) {
      throw new UsageError(`copilot hooks are ${hookEventNames(COPILOT_HOOK_EVENTS)} (got "${args.slice(1).join(" ")}")`)
    }
    const input = parseCopilotHookInput(io.stdin ? await io.stdin() : "")
    const projectDir = agentProjectDir(resolve(io.cwd, plainPath(process.env.COPILOT_PROJECT_DIR || input.cwd || ".")), deps.checking)
    const context = () => contextOf(input, deps)

    // The user's marks pause the session also before it has checks.
    if (event !== "user-prompt") {
      if (!isSetUp(projectDir, deps.checking)) return COPILOT_HOOK_EXIT.pass
      recordSetUp(projectDir, deps.checking)
    }

    if (event === "session-start") {
      sessionStart(projectDir, context(), deps)
      return COPILOT_HOOK_EXIT.pass
    }

    // The subagent's stop then also checks what it changes without an edit tool, such as through a shell command.
    if (event === "subagent-start") {
      subagentStart(projectDir, input, deps)
      return COPILOT_HOOK_EXIT.pass
    }

    // Copilot drops a prompt hook's answer, so the message goes to its log with the rest, and to the user as progress.
    if (event === "user-prompt") {
      const message = await userPrompt(projectDir, input.prompt ?? "", input, deps, context())
      tellUser(io, message)
      if (message !== "") io.stderr(`${message}\n`)
      return COPILOT_HOOK_EXIT.pass
    }

    if (event === "pre-edit") {
      const cwd = input.cwd ?? io.cwd
      const files = input.edits.flatMap(({ path }) => projectFiles(cwd, projectDir, [path]))
      const guarded = beforeEdit(projectDir, [...new Set(files)], deps, input.sessionId)
      // Copilot asks the user before the tool runs. In autopilot and in the cloud agent nobody can answer: it denies.
      if (guarded.length > 0) answer(io, { permissionDecision: "ask", permissionDecisionReason: protectedEditQuestion(guarded) })
      return COPILOT_HOOK_EXIT.pass
    }

    // A Maven build the agent starts runs under the project lock, so it never shares `target/` with the checks. No hook
    // sees such a command end, and none can keep a process alive past its own end, so the command holds the lock.
    // A line that runs more than Maven, or a PATH without `interlint`, runs as it is, and Copilot's log says why.
    if (event === "pre-shell") {
      const { shell } = input
      if (shell === undefined || !runsMaven(shell.command)) return COPILOT_HOOK_EXIT.pass
      if (!onlyMaven(shell.command)) {
        io.stderr("interlint: this command runs more than Maven, so it runs without waiting for Interlint's checks\n")
        return COPILOT_HOOK_EXIT.pass
      }
      if (!deps.checking.hasExecutable(INTERLINT_PROGRAM)) {
        io.stderr(`interlint: ${INTERLINT_PROGRAM} is not on the PATH, so this Maven command runs without waiting for Interlint's checks\n`)
        return COPILOT_HOOK_EXIT.pass
      }
      answer(io, { modifiedArgs: { ...shell.args, command: lockedShellCommand(shell, projectDir) } })
      return COPILOT_HOOK_EXIT.pass
    }

    if (event === "post-edit") {
      if (input.edits.length === 0) return COPILOT_HOOK_EXIT.pass
      const cwd = input.cwd ?? io.cwd
      const linesWritten = new Map<string, number>()
      for (const { path, linesWritten: lines } of input.edits) {
        for (const file of projectFiles(cwd, projectDir, [path])) linesWritten.set(file, (linesWritten.get(file) ?? 0) + lines)
      }
      const changed = [...linesWritten.keys()]
      if (changed.length === 0) return COPILOT_HOOK_EXIT.pass
      const { report, passed, failed } = await withRunningNotice(io, () =>
        afterEdit(projectDir, input, changed, deps, linesWritten, context(), true),
      )
      if (report === "") {
        tellUser(io, passed)
        return COPILOT_HOOK_EXIT.pass
      }
      tellUser(io, failedLine(failed))
      // Copilot appends it to the tool's result, so the agent reads the failures next to the edit that made them.
      answer(io, { additionalContext: editNote(report) })
      return COPILOT_HOOK_EXIT.pass
    }

    // Copilot also fires agentStop when a subagent ends, before its subagentStop: subagent-stop checks its files.
    if (event === "stop" && input.agentId !== undefined) return COPILOT_HOOK_EXIT.pass
    // A subagent's stop_hook_active is not known to tell a continued stop, so each stop of a subagent continues its
    // count. The count starts again once its checks pass.
    const { decision, notice, passed, answer: kept }: SubagentStopOutcome = await withRunningNotice(io, () =>
      event === "subagent-stop"
        ? subagentStop(projectDir, { sessionId: input.sessionId, agentId: input.agentId, stopHookActive: true }, deps, context(), input.response)
        : mainStop(projectDir, { sessionId: input.sessionId, stopHookActive: input.stopHookActive }, deps, context(), true),
    )
    if (decision.action === "block") {
      tellUser(io, stopLine(decision.text))
      // Copilot sends the reason to the agent as the next prompt.
      answer(io, { decision: "block", reason: withNotice(decision.text, notice) })
      return COPILOT_HOOK_EXIT.pass
    }
    // Past the limit the task may end. The user sees why in Copilot CLI, and the failures go to Copilot's log.
    const failures = decision.action === "report" && event === "stop" ? decision.text : ""
    const shownPassed = event === "stop" ? passed : ""
    tellUser(io, withPassed(withNotice(failures === "" ? "" : stopLine(failures), notice), shownPassed))
    const text = withPassed(withNotice(failures, notice), shownPassed)
    if (text !== "") io.stderr(`${text}\n`)
    // Copilot gives the main agent only the subagent's last answer, or this one in its place.
    if (kept !== undefined) answer(io, { modifiedResponse: kept })
    return COPILOT_HOOK_EXIT.pass
  } catch (error) {
    reportError(error, io)
    return COPILOT_HOOK_EXIT.error
  }
}
