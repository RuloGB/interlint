# Claude Code

Interlint works with Claude Code through hooks in the project's settings, and brings a skill that [turns the rules of your `AGENTS.md` into checks](#turn-the-rules-of-agentsmd-into-checks).

## Set it up

```bash
interlint init --agent claude-code
```

Besides `interlint.yaml` (see [Using Interlint](usage.md)), this adds seven hooks to the project's `.claude/settings.json`, the one you commit:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [{ "type": "command", "command": "interlint hook claude-code session-start", "timeout": 30 }]
      }
    ],
    "UserPromptSubmit": [
      {
        "hooks": [{ "type": "command", "command": "interlint hook claude-code user-prompt", "timeout": 120 }]
      }
    ],
    "PreToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [{ "type": "command", "command": "interlint hook claude-code pre-edit", "timeout": 30 }]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [{ "type": "command", "command": "interlint hook claude-code post-edit", "timeout": 120, "statusMessage": "Interlint: running checks" }]
      }
    ],
    "Stop": [
      {
        "hooks": [{ "type": "command", "command": "interlint hook claude-code stop", "timeout": 600, "statusMessage": "Interlint: running checks" }]
      }
    ],
    "SubagentStart": [
      {
        "hooks": [{ "type": "command", "command": "interlint hook claude-code subagent-start", "timeout": 30 }]
      }
    ],
    "SubagentStop": [
      {
        "hooks": [{ "type": "command", "command": "interlint hook claude-code subagent-stop", "timeout": 600, "statusMessage": "Interlint: running checks" }]
      }
    ]
  }
}
```

- Other settings and hooks in the file stay as they are.
- Running `init` again leaves the file unchanged, and replaces an older Interlint hook instead of adding a second one.
- `statusMessage` is what Claude Code shows while the hook runs, so you know the checks are still running after Claude writes its last message.
- If you edited `interlint.yaml`, `init --agent claude-code` keeps it and still writes the hooks. Only `--force` replaces it.
- If the file is not valid JSON, `init` writes nothing.

It also copies the `interlint-rules` skill to `.claude/skills/interlint-rules/`. Commit it too. It is Interlint's own: do not edit it, since `init` replaces a copy that differs. After you update Interlint, run `init --agent claude-code` again so the skill matches the installed version. `interlint doctor` tells you when it is missing or outdated.

`interlint` must be on the `PATH` that Claude Code runs hooks with.

GitHub Copilot also runs the hooks in `.claude/settings.json`. When it does, `interlint hook claude-code` does nothing: set up Copilot with `init --agent copilot` (see [GitHub Copilot](copilot.md)).

## What the hooks do

- **When the session starts,** `session-start` keeps a hash of each [protected file](usage.md#protected-files), so the task end can tell which ones changed. A resumed or compacted session keeps the first hash.
- **When you send a message,** `user-prompt` reads `interlint: pause` and `interlint: resume` in it (see [Pausing Interlint](usage.md#pausing-interlint)). Without them, it takes what changed since Claude's last turn ended, such as a `git pull`, as yours (see [Changes made between two turns](usage.md#changes-made-between-two-turns)).
- **Before `Edit` or `Write`** changes a protected file, `pre-edit` makes Claude Code ask you whether to allow it, with a message that names the file. Other edits go through as usual. An edit you allow becomes the new reference for that file.
- **After `Edit` or `Write`,** `post-edit` runs the `edit` checks for that file. Claude gets the failures right after the edit, and you see a line that names the checks that failed, such as `✗ Interlint · checks failed after this edit: architecture`. A check with [`every` or `lines`](usage.md#every-n-files-or-lines) runs only on the edit that brings it to that many edited files or written lines, on all of them; Claude and its subagents add to the same count. The hook counts the lines each `Edit` adds or changes, and every line of a `Write`.
- **When Claude finishes,** `stop` runs the checks of the projects that changed since their checks last passed (see [At task end](usage.md#at-task-end)). If one fails, Claude cannot stop and gets the failures to fix them. The message tells it to fix them even if you asked it to change nothing else: asking you whether to fix them does not end the task. A protected file changed without your approval, by any means, blocks it too. After 3 blocks in a row it lets the task end and shows you the failures once; it does not block again until the next turn. Only the main agent runs it: a subagent ends with `SubagentStop`.
- **When a subagent starts,** `subagent-start` keeps the fingerprint of each project's files, so its stop can tell what it changed by any means.
- **When a subagent finishes,** `subagent-stop` runs the checks of the projects it changed, so the failures go to the agent that wrote the code: those holding the files it changed with `Edit` or `Write`, and those whose files changed since it started, such as through a shell command like PowerShell's `Add-Content` or `sed -i`. A subagent that changed no file, by any means, such as a read-only reviewer, runs nothing. Two subagents that run at the same time can see each other's shell changes. With settings written by an older `init`, which have no `SubagentStart`, only the files changed with `Edit` or `Write` count: run `interlint init --agent claude-code` again to update them. If a check fails, the subagent cannot stop and gets the failures to fix them, before the main agent gets its answer. The failures come with a request to end with the full report of its whole task, since the main agent may read only its last answer. After 3 blocks in a row it lets the subagent stop, and the main agent's `stop` gets the failures it could not fix.

When the checks that ran pass, `post-edit` and `stop` show you a message that names them, such as `✓ Interlint · checks passed: checkstyle (1.2s)`, so you see that Interlint ran (see [`interlint check`](usage.md#interlint-check)). Claude does not get it. An edit that runs no check, such as one to `README.md`, and a stop with no changed project show nothing. `subagent-stop` shows nothing when its checks pass: the main agent's `stop` shows them.

A notice for you, such as a [FreezingArchRule store frozen from broken classes](usage.md#freezingarchrule-store-frozen-from-broken-classes), comes with `stop` and `subagent-stop`: as a message for you when the stop goes through, or after the failures, for Claude to pass on, when it blocks. `post-edit` leaves it out.

A subagent running in the background may still be fixing its failures when the main agent finishes; then the main agent's `stop` sees them too. Two agents that change the same project share its failures: Interlint checks projects, not lines.

The count of blocks, per session and per subagent, and the files each subagent changed are kept in your user's state directory; the files of a subagent that never stopped are forgotten after a week: `%LOCALAPPDATA%\interlint` on Windows, `$XDG_STATE_HOME/interlint` or `~/.local/state/interlint` elsewhere. A relative `LOCALAPPDATA` or `XDG_STATE_HOME` is ignored.

Each check the hooks run is kept in your [metrics](usage.md#metrics) with `agent: "claude-code"`, the session, and the model of Claude's last answer, read from the end of the session's transcript. In a subagent, it is the subagent's own model, from its transcript, with `subagent: true` and its type, such as `Explore`. When the transcript cannot be read, as when Claude Code changes its format, the model is left out and the checks run the same.

## Turn the rules of `AGENTS.md` into checks

A rule that is only written in `AGENTS.md` is a request: the agent may forget it. The `interlint-rules` skill finds the rules no tool checks and writes the checks with you. In Claude Code, type:

```text
/interlint-rules
```

1. **It shows a table with every rule:** the ones a tool already checks, the ones that can be checked and the ones that stay as text, with the reason. It also names the tools you are missing and the rules they would cover.
2. **You choose which rules to turn into checks.** It writes an ArchUnit test for what shows in the compiled code, such as "never call `LocalDateTime.now()` without a `Clock`", and a script for what only shows in the files, such as the names of your SQL migrations. The scripts go to `scripts/interlint/`, one per rule.
3. **It proves each check:** it must report a bad example and accept a good one, both temporary. It also counts how many times your project already breaks the rule.
4. **You approve each check** and when it runs: after edits or at task end. Nothing is turned on before that.
5. **It adds the approved checks** to `interlint.yaml` and their files to [`protected:`](usage.md#protected-files), and runs `interlint doctor` and `interlint check`. Claude Code asks you before it changes `interlint.yaml`.

- **Violations you already have.** You can accept them for now, so only new ones block the agent. An ArchUnit rule is frozen with `FreezingArchRule`. A script gets a list beside it, such as `scripts/interlint/migration-names.known.txt`: when you fix one of its violations, delete its line.
- **The ArchUnit store is not protected.** ArchUnit removes the violations that get fixed from its store, `archunit_store/` by default. In `protected:`, that change would block the task. So Interlint does not warn when an agent adds violations to the store: look at its changes in review.
- The skill uses Claude, which can misread a rule: read each check before you approve it. Once approved, a check runs without AI.
- It covers Maven projects. It recommends Checkstyle, PMD or SpotBugs when they fit a rule better, but does not write their rules yet. In a project without Maven it gives only the table.
- It never edits `AGENTS.md` and does not fix the violations it finds.

## `interlint hook claude-code`

`interlint hook claude-code session-start|user-prompt|pre-edit|post-edit|stop|subagent-start|subagent-stop` reads the hook's JSON on stdin and runs the checks in the project (`CLAUDE_PROJECT_DIR`). It exits with Claude Code's codes instead of the ones of `interlint check`:

| Exit code | Meaning |
|---|---|
| 0 | The checks passed, or no check reads the edited file. For `session-start`, the hashes were kept. For `pre-edit`, stdout holds `"permissionDecision": "ask"` with the question for you when the edit changes a protected file, and is empty otherwise. A message for you, if any, is on stdout as `systemMessage`. For `post-edit`, it is also the code when a check failed: stdout holds `"decision": "block"` with the failures for Claude as `reason`, and the checks that failed for you as `systemMessage` |
| 2 | A check failed at `stop` or `subagent-stop`: the failures go to Claude on stderr, and it cannot stop yet |
| 1 | Interlint could not run, for example without `interlint.yaml`. Claude Code shows it to you and does not block |
