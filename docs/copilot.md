# GitHub Copilot

Interlint works with GitHub Copilot through eight hooks in the repository. Copilot CLI, the GitHub Copilot app and the Copilot agent in VS Code share one hook system, so one setup covers them.

Copilot's hooks are in preview and may change. This page was tested on Windows, on a Copilot Free plan, with edits by the main agent and by a subagent, through `edit`, `create` and `apply_patch`:

- Copilot CLI 1.0.110, run by the GitHub Copilot app.
- The Copilot agent in VS Code 1.145.3, with **Copilot** as the Session Target. VS Code's older **Local** target, which VS Code removes in February 2027, was not tested and is not supported.

## Set it up

```bash
interlint init --agent copilot
```

Besides `interlint.yaml`, when the project has a linter (see [Using Interlint](usage.md#interlint-init)), this writes `.github/hooks/interlint.json`, which you commit:

```json
{
  "version": 1,
  "hooks": {
    "sessionStart": [{ "type": "command", "command": "interlint hook copilot session-start", "timeoutSec": 30 }],
    "userPromptSubmitted": [{ "type": "command", "command": "interlint hook copilot user-prompt", "timeoutSec": 600 }],
    "preToolUse": [
      {
        "type": "command",
        "matcher": "edit|create|str_replace_editor|apply_patch",
        "command": "interlint hook copilot pre-edit",
        "timeoutSec": 30
      },
      { "type": "command", "matcher": "powershell|bash", "command": "interlint hook copilot pre-shell", "timeoutSec": 30 }
    ],
    "postToolUse": [
      {
        "type": "command",
        "matcher": "edit|create|str_replace_editor|apply_patch",
        "command": "interlint hook copilot post-edit",
        "timeoutSec": 120
      }
    ],
    "agentStop": [{ "type": "command", "command": "interlint hook copilot stop", "timeoutSec": 600 }],
    "subagentStart": [{ "type": "command", "command": "interlint hook copilot subagent-start", "timeoutSec": 30 }],
    "subagentStop": [{ "type": "command", "command": "interlint hook copilot subagent-stop", "timeoutSec": 600 }]
  }
}
```

- The file is Interlint's own. Other files in `.github/hooks/` stay as they are.
- Running `init` again leaves the file unchanged, and replaces an older version of it.
- If you edited `interlint.yaml`, `init --agent copilot` keeps it and still writes the hooks. Only `--force` replaces it.
- `timeoutSec` gives Maven time. When a hook takes longer, Copilot goes on without it and does not block.
- On Windows, Interlint starts `mvnd` through PowerShell's `Start-Process`, in a hidden window. Otherwise Copilot would wait for the Maven Daemon, which goes on running after the hook, until the timeout. It adds less than half a second to each check. Without PowerShell, `mvnd` runs as in the other agents.

`init` also installs the `interlint-rules` skill in your user's folder, outside the project. It [turns the rules of your `AGENTS.md` into checks](rules-skill.md): type `/interlint-rules`.

`interlint` must be on the `PATH` that Copilot runs hooks with.

### Trust the folder

Copilot runs the hooks of a repository only in a folder you trust. In a folder you have not trusted, it skips them without telling you; its log in `~/.copilot/logs` says so. Trust the folder when Copilot asks, or add it to `trustedFolders` in `~/.copilot/config.json`.

In the GitHub Copilot app:

- The app asks you to trust a repository the first time you open a session in it. You can check it in **Settings**, under **Repositories**: the repository shows **Repository trust: Trusted**.
- A session that was already open when you trusted the repository runs without hooks. Start a new session.
- The app runs each session in a worktree of the repository, under `copilot-worktrees`. Trust covers all of them.
- To check that a session runs the hooks, look in the newest `github-app.*.log` in `~/.copilot/logs`. The line that creates the session ends with `repository_hooks_trusted=true`, or `false` when it runs without them.

Copilot Business and Enterprise can turn hooks off for an organization. Then Interlint does not run.

## What the hooks do

- **When the session starts,** `session-start` keeps a hash of each [protected file](usage.md#protected-files), so the task end can tell which ones changed.
- **When you send a message,** `user-prompt` reads `interlint: pause` and `interlint: resume` in it (see [Pausing Interlint](usage.md#pausing-interlint)). Without them, it takes what changed since the agent's last turn ended, such as a `git pull`, as yours (see [Changes made between two turns](usage.md#changes-made-between-two-turns)). If the task-end checks of the agent's last turn, or other checks on the project, are still running, your message waits for them, up to 10 minutes, so the agent does not start while they run.
- **Before the agent runs Maven in a shell,** `pre-shell` makes the build wait for Interlint's checks (see [The agent's own Maven builds](#the-agents-own-maven-builds)).
- **Before a tool changes a protected file,** `pre-edit` makes Copilot ask you whether to allow it, with a message that names the file. In autopilot and in the Copilot cloud agent nobody can answer, so Copilot denies the edit. An edit you allow becomes the new reference for that file.
- **After a tool changes a file** (`edit`, `create`, `str_replace_editor` or `apply_patch`; a `str_replace_editor` that only views a file runs nothing), `post-edit` runs the `edit` checks for that file. Copilot adds the failures to the tool's result, so the agent reads them right after the edit. A check with [`every` or `lines`](usage.md#every-n-files-or-lines) runs only on the edit that brings it to that many edited files or written lines. The hook counts the lines each `edit` adds or changes, every line of a `create`, and the added lines of a patch.
- **When the agent finishes,** `stop` runs the checks of the projects that changed since their checks last passed (see [At task end](usage.md#at-task-end)). If one fails, the agent cannot stop: Copilot gives it the failures as its next prompt. The message tells it to fix them even if you asked it to change nothing else: asking you whether to fix them does not end the task. A protected file changed without your approval, by any means, blocks it too. After 3 blocks in a row it lets the task end; it does not block again until the next turn. Copilot itself stops after 8 blocks in a row.
- **When a subagent starts,** `subagent-start` keeps a fingerprint of each project's files, so its stop can tell what it changed by any means, such as a shell command.
- **When a subagent finishes,** `subagent-stop` runs the checks of the projects holding the files that subagent changed with an edit tool, and of the projects whose files changed since it started, such as through a shell command. A subagent that changed no file runs nothing. The subagent waits until the checks end, whether they pass or fail, and only then does the main agent get its answer. If a check fails, the subagent cannot stop and gets the failures. The failures come with a request to end with the full report of its whole task, since the main agent may read only its last answer. After 3 blocks in a row it lets the subagent stop, and the main agent's `stop` gets the failures it could not fix.
- **When a blocked subagent ends,** `subagent-stop` gives the main agent the answer the subagent first gave, which reports its work, then whether the checks pass now or what still fails, and the subagent's last answer. Copilot alone would give it only the last one, which may be just about the failures. A subagent that was never blocked keeps its answer as it is. When you interrupt a blocked subagent and it later gets another task, `user-prompt` forgets the report of the interrupted one.

### What you see

`user-prompt`, `post-edit`, `stop` and `subagent-stop` write progress lines for you. Copilot never gives them to the agent:

- The confirmation of `interlint: pause` and `interlint: resume`, and `ℹ Interlint · paused in this session.` at the task end while Interlint is paused.

- `Interlint: running checks` while the checks run longer than 2 seconds. It goes away when they end.
- `✓ Interlint · checks passed: architecture (3.2s)` when they pass. `subagent-stop` does not write it: the main agent's task end does.
- `✗ Interlint · checks failed after this edit: architecture` when an edit's checks fail.
- `✗ Interlint · the task cannot end yet (attempt 1 of 3).` when a stop blocks, and `✗ Interlint · the checks still fail after 3 attempts, so the task may end.` when it lets the task end.

Copilot CLI shows them in its timeline (tested with Copilot CLI 1.0.129). **The GitHub Copilot app does not show them** (tested with the app's Copilot runtime 1.0.126), nor any other hook output, such as a `systemMessage`. Whether the Copilot agent in VS Code shows them was not tested. In the app, you see Interlint only through the agent: it fixes the failures it gets, and its answer says so. To see what ran, read your [metrics](usage.md#metrics).

When the task ends after 3 blocks, the failures, the checks that passed and any notice also go to stderr, which Copilot keeps in its log. A notice for the agent, such as a [FreezingArchRule store frozen from broken classes](usage.md#freezingarchrule-store-frozen-from-broken-classes), comes after the failures when a stop blocks.

The count of blocks, the files each subagent changed and the first answer of a blocked subagent are kept in your user's state directory, as for [Claude Code](claude-code.md).

Each check the hooks run is kept in your [metrics](usage.md#metrics) with `agent: "copilot"`, the session, and the model of the agent's last answer, read from the end of the session's `events.jsonl`. A subagent's checks have `subagent: true` and its type, but no model: the file does not say which answers are the subagent's. When the file cannot be read, the model is left out and the checks run the same.

## The agent's own Maven builds

Interlint's checks and a Maven build the agent runs itself must not share `target/` at the same time: the two builds would mix their classes and both could fail. So when the agent's shell tool (`powershell` on Windows, `bash` elsewhere) is about to run a command with `mvn`, `mvnw` or `mvnd`, such as `./mvnw test` or `cd orders; mvn verify`, `pre-shell` wraps it in `interlint lock --command`, an internal command that takes the same lock as the checks and runs the agent's command in the same shell while it holds it.

- If checks are running, the command waits for them to end. Its output then starts with a line that says so, such as `Interlint: this command waited 12 s for Interlint's checks on this project to finish, so the two builds did not share target/.`
- While the command runs, Interlint's checks wait for it. When it ends, also when it fails or is stopped, the lock is released.
- A command the agent leaves in the background holds the lock until it ends. A goal that starts a server and runs until it is stopped, such as `spring-boot:run`, `quarkus:dev` or `jetty:run`, only waits for the checks before it starts: it would otherwise hold the lock for good.
- A command without Maven runs as it is. Copilot shows you the command the agent wrote, not the wrapped one.
- Only a line that runs Maven alone, with at most a `cd` before it, is wrapped, such as `mvn test`, `./mvnw -q verify -pl api` or `cd orders && ./mvnw test`. A line with anything else, such as `mvn test && git push`, `mvn test | tail` or `mvn test > build.log`, runs as it is, without waiting, and Copilot's log says why. Wrapped, that other command would be inside the base64 `--command`, where Copilot's shell permission rules could not read it.
- The wrapped command runs `interlint` from the shell's `PATH`, by name: a path outside the project in a command makes Copilot ask you to approve it. In PowerShell it runs the first program named `interlint`, such as npm's `interlint.cmd`, never npm's `interlint.ps1`, which an execution policy may block. When `interlint` is not on the `PATH`, the command runs as it is, without waiting, and Copilot's log says why.
- If `interlint lock` is killed while the command runs, the lock is released, as when a check is killed.

## With Claude Code in the same project

Copilot also runs the hooks in `.claude/settings.json`. There they could not block, and `post-edit` could not see the edited file. So when Copilot runs `interlint hook claude-code`, it runs no check and leaves a line in Copilot's log that says why. The checks run once, through `.github/hooks/interlint.json`. A project can keep both setups: Claude Code runs its own hooks, and Copilot runs its own.

## Not tested yet

- Copilot in other IDEs, such as IntelliJ.
- The Copilot cloud agent. It reads only `.github/hooks/`, but needs `interlint`, Node and Maven in its container.

## `interlint hook copilot`

`interlint hook copilot session-start|user-prompt|pre-edit|pre-shell|post-edit|stop|subagent-start|subagent-stop` reads the hook's JSON on stdin and runs the checks in the project (`COPILOT_PROJECT_DIR`, or the input's `cwd`). It always exits 0 when it ran, as Copilot reads a hook's answer only then:

| Exit code | Meaning |
|---|---|
| 0 | The hook ran. For `pre-edit`, stdout holds `"permissionDecision": "ask"` with the question for you when the edit changes a protected file. For `pre-shell`, stdout holds `modifiedArgs` with the wrapped command when the command runs Maven. When a check failed, stdout holds the answer: `additionalContext` with the failures for `post-edit`, or `"decision": "block"` with the failures as `reason` for `stop` and `subagent-stop`. When a blocked subagent ends, stdout holds `modifiedResponse`, the answer the main agent gets. Before that answer, `user-prompt`, `post-edit`, `stop` and `subagent-stop` write the [lines for you](#what-you-see), one `{"type": "progress", "message": "..."}` per line, which Copilot keeps out of the answer |
| 1 | Interlint could not run, for example with an `interlint.yaml` that is not valid. Copilot logs it and the agent goes on |
