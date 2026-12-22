import { MAX_CONSECUTIVE_BLOCKS } from "./stop-policy.js"

/** How a blocked subagent ended: its checks pass, still fail with `failures`, or did not run again. */
export type SubagentEnd = { checks: "pass" } | { checks: "fail"; failures: string } | { checks: "not-run" }

/**
 * What the agent that delegated the work reads when a blocked subagent ends: the answer it first gave, which reports
 * its work, how its checks ended, and its last answer, which may only be about the failures.
 */
export function subagentAnswer(first: string, end: SubagentEnd, last: string): string {
  const parts = [first.trimEnd(), "---", `Interlint: the checks failed after this report, so the subagent went on to fix them. ${endOf(end)}`]
  if (last.trim() !== "") parts.push("The subagent's last answer:", last)
  return parts.join("\n\n")
}

function endOf(end: SubagentEnd): string {
  if (end.checks === "pass") return "They pass now."
  if (end.checks === "not-run") return "They did not run again."
  return `They still fail after ${MAX_CONSECUTIVE_BLOCKS} attempts, so they are yours now.\n\n${end.failures.trimEnd()}`
}
