# interlint.yaml

## Create interlint.yaml

When the project has none, once the approved tools and rules are in the real files:

1. Run `interlint init --agent <client>` yourself, where the user opens the agent, with `claude-code`, `codex`, `copilot` or `opencode`: the client you run in. If you do not know it, ask. It finds the tools you added, and writes their checks and protected files. It also sets up the client when nobody has.
2. When it says `No checks yet`, only scripts or commands were approved: write the file yourself, as in [A check](#a-check).
3. Correct what it wrote to match what the user approved, such as when a check runs. Add the scripts and commands, and the files of `protected` that are missing.

- Interlint did nothing in this session until now, so creating the file needs no `interlint: pause`. From then on its checks run in it, and a later change follows [Change a protected file](#change-a-protected-file).
- If `init` lists the client's hooks or plugin under `Wrote:`, tell the user to open a new session, and pass on what it says about trusting them.
- Its last lines ask to use this skill: you are already doing it.

## When a check runs

Propose, say why, and let the user decide.

| Check | Propose |
|---|---|
| Fast: a script, Checkstyle, ESLint, dependency-cruiser | `when: edit` |
| Slower: ArchUnit, PMD, SpotBugs, dependency-cruiser in a large project | `when: edit` with `every: 5` and `lines: 200`: it runs after 5 edited files or 200 written lines, whichever comes first |
| Slow: the whole test suite | `when: task-end` |
| JaCoCo coverage | `when: task-end`, the only value it takes |

- A check with `when: edit` also runs at task end. There, it blocks the agent until it passes, up to 3 times in a row.
- Without `mvnd` on the `PATH`, the Maven checks with `when: edit` run only at task end. `interlint doctor` says so.
- `triggers` works only with `report: exit-code`, and only decides which edits run the check.
- `every` and `lines` need `when: edit`.

## A check

```yaml
checks:
  - name: tests
    run: ./mvnw -q test
    report: exit-code
    when: task-end
```

- `name`, `run`, `report` and `when` are required. `report` is `archunit` for ArchUnit tests and `exit-code` for a script or any other command.
- `dir` is the directory the command runs in, relative to `interlint.yaml`. Use it when the project is not at the root. `triggers` are relative to it.
- A command must not write in its project a file that git does not ignore, such as a coverage report: the project would count as changed, and its checks would run again at every task end. Add the output to `.gitignore`, or send it to `target/` or `node_modules/.cache/`.
- Write `./mvnw`, or `mvn` without the wrapper, as the other checks do. Interlint uses `mvnd` by itself when it can.

## Protected files

```yaml
protected:
  - src/test/java/**/ArchitectureRulesTest.java # the project's ArchUnit class, or AgentsMdRulesTest if it had none
  - scripts/interlint/*
```

- Each entry is a path or glob relative to `interlint.yaml`. `**` matches any number of directories, `*` any characters within one.
- A change the user did not approve blocks the task end.
- `interlint.yaml` is always protected: do not list it.
- Protect the files that define a rule, and those a rule forbids changing. Leave out what a tool rewrites by itself, such as a frozen ArchUnit store.

## Change a protected file

`interlint.yaml` and every file of `protected` need the user's approval. How they give it depends on the client you run in:

| Client | What to do |
|---|---|
| Claude Code, GitHub Copilot | Edit the file with your edit tool. The client asks the user, and a change they allow is approved |
| Codex, OpenCode | No edit counts as approved there. Ask the user to send a message with `interlint: pause`, and wait for it. Make all the changes, run `interlint doctor` and `interlint check`, and ask the user to send `interlint: resume`. What changed in between is then approved |

- Only the user's own message pauses or resumes Interlint. Do not look for another way.
- While it is paused, Interlint checks nothing by itself. Change only what the user approved.
- If you do not know which client you run in, ask.
- If Interlint says a file changed without the user's approval after an edit they allowed, the client did not ask on Interlint's behalf. Do not make the same edit again: put the file back as it was and follow the steps for Codex and OpenCode. An answer to a question of yours is not an approval for Interlint.

Keep the comments and the order of the file. Change only what the user approved.
