import { writtenLines } from "../../../domain/written-lines.js"
import { UserFacingError } from "../cli/cli-io.js"
import { type FileEdit, patchEdits } from "../hooks/patch-edits.js"

/** The fields of a GitHub Copilot hook's JSON input, in its camelCase format, that Interlint reads. */
export interface CopilotHookInput {
  /**
   * The session. Inside a subagent Copilot gives the subagent's ID as `sessionId` and the session as `parentAgentId`,
   * while its `subagentStop` gives the session in both: the session is read from `parentAgentId` whenever there is one,
   * so a subagent's edits and its stop share one key.
   */
  sessionId: string
  cwd?: string
  /** The files an edit tool changed, as it gives them (absolute in Copilot's own tools), each with the lines it wrote. */
  edits: FileEdit[]
  /** Whether Copilot is already continuing because a stop hook blocked. */
  stopHookActive: boolean
  /** The subagent the hook fires in. */
  agentId?: string
  /** The kind of that subagent, as Copilot names it. */
  agentType?: string
  /** The session's `events.jsonl`. */
  transcriptPath?: string
  /** The user's prompt, in a `userPromptSubmitted` hook. */
  prompt?: string
  /** The subagent's answer, in a `subagentStop` hook. */
  response?: string
  /** The command a shell tool is about to run, with the tool's arguments as Copilot gave them. */
  shell?: CopilotShellCall
}

/** A call of Copilot's shell tool: `powershell` on Windows, `bash` elsewhere. */
export interface CopilotShellCall {
  tool: (typeof SHELL_TOOLS)[number]
  command: string
  args: Record<string, unknown>
}

export class CopilotHookInputError extends UserFacingError {}

/**
 * Copilot's tools that change files. `view`, `bash` and the others change none, or none Interlint can name. The
 * post-edit matcher that `init --agent copilot` writes lists the same tools.
 */
export const EDIT_TOOLS = ["edit", "create", "str_replace_editor", "apply_patch"] as const

/** Copilot's tools that run a shell command. The pre-shell matcher that `init --agent copilot` writes lists the same tools. */
export const SHELL_TOOLS = ["powershell", "bash"] as const

/** The one `str_replace_editor` command that changes no file. `undo_edit` puts back an earlier version, so it counts. */
const EDITOR_VIEW = "view"

export function parseCopilotHookInput(text: string): CopilotHookInput {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new CopilotHookInputError("the hook input on stdin is not JSON")
  }
  if (!isObject(value)) throw new CopilotHookInputError("the hook input on stdin is not a JSON object")
  const { sessionId, parentAgentId, cwd, toolName, toolArgs, stop_hook_active, agentId, agentType, agentName, transcriptPath, prompt, response } =
    value
  const session = nonEmpty(agentId) === undefined ? undefined : nonEmpty(parentAgentId)
  return {
    sessionId: session ?? (typeof sessionId === "string" ? sessionId : ""),
    cwd: nonEmpty(cwd),
    edits: (EDIT_TOOLS as readonly unknown[]).includes(toolName) ? editsOf(toolName, toolArgs) : [],
    stopHookActive: stop_hook_active === true,
    agentId: nonEmpty(agentId),
    agentType: nonEmpty(agentType) ?? nonEmpty(agentName),
    transcriptPath: nonEmpty(transcriptPath),
    ...(typeof prompt === "string" ? { prompt } : {}),
    ...(nonEmpty(response) === undefined ? {} : { response: nonEmpty(response) }),
    ...shellOf(toolName, toolArgs),
  }
}

function shellOf(toolName: unknown, toolArgs: unknown): { shell?: CopilotShellCall } {
  const tool = SHELL_TOOLS.find((name) => name === toolName)
  const args = typeof toolArgs === "string" ? parsedOr(toolArgs) : toolArgs
  if (tool === undefined || !isObject(args) || typeof args.command !== "string" || args.command.trim() === "") return {}
  return { shell: { tool, command: args.command, args } }
}

/**
 * The files in a tool's arguments: `path` with `old_str` and `new_str` (`edit`, `str_replace_editor`) or `file_text`
 * (`create`), or the files a patch adds or updates (`apply_patch`). Copilot may give the arguments as a JSON string.
 */
function editsOf(toolName: unknown, toolArgs: unknown): FileEdit[] {
  const args = typeof toolArgs === "string" ? parsedOr(toolArgs) : toolArgs
  if (typeof args === "string") return patchEdits(args)
  if (!isObject(args)) return []
  const { path, old_str, new_str, file_text, input, patch, command } = args
  if (toolName === "str_replace_editor" && command === EDITOR_VIEW) return []
  const patchText = typeof input === "string" ? input : patch
  if (typeof patchText === "string") return patchEdits(patchText)
  if (typeof path !== "string" || path === "") return []
  if (typeof new_str === "string") return [{ path, linesWritten: writtenLines(typeof old_str === "string" ? old_str : "", new_str) }]
  return [{ path, linesWritten: typeof file_text === "string" ? writtenLines("", file_text) : 0 }]
}

function parsedOr(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
