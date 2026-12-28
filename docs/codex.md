# Codex

Interlint works with Codex CLI, OpenAI's coding agent, through six hooks in the project's `.codex/hooks.json`.

## Set it up

```bash
interlint init --agent codex
```

Besides `interlint.yaml`, when the project has a linter (see [Using Interlint](usage.md#interlint-init)), this writes `.codex/hooks.json`, which you commit:

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "interlint hook codex session-start", "timeout": 30 }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "interlint hook codex user-prompt", "timeout": 120 }] }],
    "PostToolUse": [
      {
        "matcher": "apply_patch|Edit|Write",
        "hooks": [{ "type": "command", "command": "interlint hook codex post-edit", "timeout": 120, "statusMessage": "Interlint: running checks" }]
      }
    ],
    "Stop": [{ "hooks": [{ "type": "command", "command": "interlint hook codex stop", "timeout": 600, "statusMessage": "Interlint: running checks" }] }],
    "SubagentStart": [{ "hooks": [{ "type": "command", "command": "interlint hook codex subagent-start", "timeout": 30 }] }],
    "SubagentStop": [{ "hooks": [{ "type": "command", "command": "interlint hook codex subagent-stop", "timeout": 600, "statusMessage": "Interlint: running checks" }] }]
  }
}
```

- Other hooks in `.codex/hooks.json` stay as they are. `.codex/config.toml` is never touched.
- Running `init` again leaves the file byte for byte as it was, and replaces an older version of Interlint's hooks.
- If you edited `interlint.yaml`, `init --agent codex` keeps it and still writes the hooks. Only `--force` replaces it.
- `timeout` is in seconds and gives Maven time. When a hook takes longer, Codex goes on without it and does not block.
- `statusMessage` is what Codex shows while the hook runs, so you know the checks are still running after the agent writes its last message.

`init` also installs the `interlint-rules` skill in your user's folder, outside the project. It [turns the rules of your `AGENTS.md` into checks](rules-skill.md): type `$interlint-rules`.

`interlint` must be on the `PATH` that Codex runs hooks with.

### Trust the hooks

Codex runs a project's hooks only after you trust them. **Until you do, Codex skips them without telling you**: the agent edits and finishes as if Interlint were not there, and `interlint metrics --agent codex` shows nothing.

1. Open Codex in the project and trust the project when Codex asks. Codex loads `.codex/` only from a trusted project.
2. Approve Interlint's six hooks:
   - **Codex CLI:** run `/hooks` and trust the hooks from this project.
   - **Codex app:** open **Review hooks** (or **Settings > Hooks**). It lists the six hooks as **New**, with **This project** as their origin: the session start with `interlint hook codex session-start`, the prompt with `interlint hook codex user-prompt`, `PostToolUse` with `interlint hook codex post-edit`, the subagent start with `interlint hook codex subagent-start`, **Subagent stop** with `interlint hook codex subagent-stop` and **Stop** with `interlint hook codex stop`. Choose **Allow all**, or select the six and choose **Allow selected**. **Not now** leaves them off.

To check that they run, ask the agent for an edit that breaks a check. After the edit, Codex shows `✗ Interlint · checks failed after this edit`.

Codex trusts each hook by its content. When a hook changes, for example after a new Interlint version updates `.codex/hooks.json`, Codex skips it until you approve it again. `init` reminds you of this when it writes the file, and never trusts the hooks for you.

## What the hooks do

- **When the session starts,** `session-start` keeps a hash of each [protected file](usage.md#protected-files), so the task end can tell which ones changed. Codex also runs it for each subagent, with the session's ID: the first hash stays.
- **When you send a message,** `user-prompt` reads `interlint: pause` and `interlint: resume` in it (see [Pausing Interlint](usage.md#pausing-interlint)). Without them, it takes what changed since the agent's last turn ended, such as a `git pull`, as yours (see [Changes made between two turns](usage.md#changes-made-between-two-turns)).
- Codex hooks cannot ask you before an edit. When a patch changes a protected file, `post-edit` tells the agent so right away, and the task end blocks until the file is back as it was, up to the limit of 3 blocks.
- **After a patch,** `post-edit` reads the files the `apply_patch` call adds, updates or moves to, and runs the `edit` checks for them in one run. A patch that only deletes files, or that touches no file a check reads, runs nothing. If the input holds no patch Interlint can read, it runs nothing and says why on stderr. Codex adds the failures to the agent's context next to the patch's result, and shows you a line saying which checks failed. When the checks pass, you see a line saying so. A check with [`every` or `lines`](usage.md#every-n-files-or-lines) counts the files and the added lines of the whole patch.
- **When the agent finishes,** `stop` runs the checks of the projects that changed since their checks last passed (see [At task end](usage.md#at-task-end)). If one fails, the agent cannot stop: Codex gives it the failures as a new prompt. The message tells it to fix them even if you asked it to change nothing else: asking you whether to fix them does not end the task. A protected file changed since the session started blocks it too, and the message asks the agent to put it back or ask you. After 3 blocks in a row it lets the task end and shows you the failures; it does not block again until the next turn.
- **When a subagent starts,** `subagent-start` keeps the fingerprint of each project's files, so its stop can tell what it changed by any means. Codex 0.149 and later fire it; an older Codex does not.
- **When a subagent finishes,** `subagent-stop` runs the checks of the projects it changed: those holding the files it changed with a patch, and those whose files changed since it started, such as through a shell command like PowerShell's `Add-Content` or `sed -i`. A subagent that changed no file, by any means, runs nothing. Two subagents that run at the same time can see each other's shell changes. Until you approve the `subagent-start` hook, or with a `.codex/hooks.json` written by an older `init`, only the files changed with a patch count. If a check fails, the subagent cannot stop and gets the failures. The failures come with a request to end with the full report of its whole task, since the main agent may read only its last answer. After 3 blocks in a row it lets the subagent stop, and the main agent's `stop` gets the failures it could not fix.

Codex does not give a hook the project's directory, so the hooks start from the session's working directory, from the input's `cwd`, and look for `interlint.yaml` there and in the folders above it, up to the root of the Git repository. Outside a Git repository, start Codex in the folder that holds `interlint.yaml`.

The count of blocks and the files each subagent changed are kept in your user's state directory, as for [Claude Code](claude-code.md).

Each check the hooks run is kept in your [metrics](usage.md#metrics) with `agent: "codex"`, the session and the model, which Codex gives in each hook's input. A subagent's checks also have `subagent: true` and its type.

## `interlint hook codex`

`interlint hook codex session-start|user-prompt|post-edit|stop|subagent-start|subagent-stop` reads the hook's JSON on stdin and runs the checks in the project (found from the input's `cwd`). It always exits 0 when it ran, as Codex reads a hook's JSON answer only then:

| Exit code | Meaning |
|---|---|
| 0 | The hook ran. When a check failed, stdout holds the answer: `hookSpecificOutput.additionalContext` with the failures for `post-edit`, or `"decision": "block"` with the failures as `reason` for `stop` and `subagent-stop`. Otherwise stdout holds a `systemMessage` for you, or nothing |
| 1 | Interlint could not run, for example with an `interlint.yaml` that is not valid. The agent goes on |
