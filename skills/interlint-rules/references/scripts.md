# Script checks

A script checks the result, not the steps the agent took. It fits a rule only when breaking it leaves a trace in the files.

## Write it

1. Copy [../assets/rule-script.mjs](../assets/rule-script.mjs) to `scripts/interlint/<rule>.mjs`. Interlint already needs Node, so the script runs the same on Windows, Linux and macOS. Add no dependency.
2. Change `RULE`, `FIX`, `ROOTS`, `covers` and `violationsOf`. Leave the rest: it reads the edited files, the known violations and the arguments.
3. Accept only what the rule accepts. With "`TODO(#123)`" in the rule, `TODO PROJ-123` is a violation: ask the user before you allow another form. For a rule about comments, look only in comments.
4. For a rule about two files that must agree, let `covers` match either of them and read the other one in `violationsOf`. Report the violation on the file to correct.

The contract:

- **One script and one check per rule.** Interlint counts one failure per run, under the check's name.
- Exit with 0 when the rule holds and with 1 when it does not. Interlint reads nothing else.
- Print the file and line of each violation, and the rule and its fix at the end: the agent gets only the last 60 lines.
- With `INTERLINT_FILES`, check only those files. Without it, check the whole project: that is what happens at task end.
- Never write a file. A script that updated its own list of known violations would block the task, since the list is protected.

## Prove it

Run it from the directory of `interlint.yaml`, or from the check's `dir`:

1. `node scripts/interlint/<rule>.mjs --list` prints every violation the project has, one per line. That is the count.
2. Read a few of them. One that does not break the rule is a false alarm, and would block the agent for no reason: correct the script.
3. Add temporary files:
   - **Bad:** one for each way of writing the violation. For `@SuppressWarnings("PMD.X")`, also `@SuppressWarnings({"unchecked", "PMD.X"})`, `@SuppressWarnings(value = "PMD.X")` and `@SuppressWarnings("all")`, which silences PMD too.
   - **Good:** the correct text closest to it, such as another `@SuppressWarnings`, or the same words inside a string.
4. Run the script without `--list`. It must fail, name every bad case and no good one. Correct it until it does, then delete the files.
5. Run it once more. It must exit with 0 when the project has no violations, or once its list of known ones is written.

## Violations the project already has

When the user accepts them for now, write the output of `--list`, as it is, to `scripts/interlint/<rule>.known.txt`. The script then fails only on new ones.

- An entry has no line number, so moving the code does not bring it back. Two equal violations in one file need two entries.
- After someone fixes one, its entry stays until a person deletes it. Tell the user.

## Add it to Interlint

```yaml
  - name: todo-has-ticket
    run: node scripts/interlint/todo-has-ticket.mjs
    report: exit-code
    when: edit
    triggers:
      - "src/**/*.java"
```

- Name the check after the rule: it is what the agent and the metrics show.
- `triggers` holds the same files as `covers`. Without it, an edit of any file runs the script.
- Add `scripts/interlint/*` to `protected` once. It covers the scripts and their lists.

### A rule for one project of a workspace

Set `dir` to that project. Without it, the script runs at task end after a change in any project, since `triggers` only decides which edits run it.

```yaml
  - name: web/file-names
    dir: web
    run: node ../scripts/interlint/web-file-names.mjs
    report: exit-code
    when: edit
    triggers:
      - "src/**/*.vue"
```

- The script stays in `scripts/interlint/` beside `interlint.yaml`, so `run` goes up from `dir`.
- `ROOTS`, `covers`, `triggers` and the known violations are relative to `dir`: `src`, not `web/src`. With the prefix, the script finds no file and always passes.
