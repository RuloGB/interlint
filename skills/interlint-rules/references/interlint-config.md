# interlint.yaml

## When a check runs

Propose, say why, and let the user decide.

| Check | Propose |
|---|---|
| Fast: a script, Checkstyle | `when: edit` |
| Slower: ArchUnit, PMD, SpotBugs | `when: edit` with `every: 5` and `lines: 200`: it runs after 5 edited files or 200 written lines, whichever comes first |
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
- Write `./mvnw`, or `mvn` without the wrapper, as the other checks do. Interlint uses `mvnd` by itself when it can.

## Protected files

```yaml
protected:
  - src/test/java/**/AgentsMdRulesTest.java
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
