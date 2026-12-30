# Turn the rules of AGENTS.md into checks

A rule that is only written in `AGENTS.md`, `CLAUDE.md` or `.github/copilot-instructions.md` is a request: the agent may forget it. The `interlint-rules` skill finds the rules about your source code that no tool checks and writes the checks with you. It is one skill for every agent Interlint supports, and it is for every project:

- **With linters,** it reviews whether they cover all your rules about the source code, tells you which ones are missing and proposes a check for each one that can be checked.
- **Without linters,** it also proposes the tools your rules need and sets up Interlint with them.

## Start

1. In your project, run `interlint init --agent <agent>`, with `claude-code`, `copilot`, `codex` or `opencode`.
2. Open your agent in the project and paste the prompt `init` prints. In a project without linters:

   ```text
   Use the interlint-rules skill to turn the rules in AGENTS.md, CLAUDE.md or
   copilot-instructions.md about the source code into checks, and set up Interlint
   in this project.
   ```

   In a project with linters:

   ```text
   Use the interlint-rules skill to find the rules in AGENTS.md, CLAUDE.md or
   copilot-instructions.md about the source code that no check covers, and turn
   them into checks.
   ```

3. Choose the rules, approve each check, and commit what it wrote. The project is ready: you do not run `init` again.

## Where it is installed

`interlint init --agent <agent>` installs it in your user's skills folder, for all your projects. It writes nothing of the skill in the project, so there is nothing to commit:

| Agent | Folder | How to run it |
|---|---|---|
| Claude Code | `~/.claude/skills/interlint-rules/` | `/interlint-rules` |
| Codex | `~/.agents/skills/interlint-rules/` | `$interlint-rules` |
| GitHub Copilot | `~/.agents/skills/interlint-rules/` | `/interlint-rules` |
| OpenCode | `~/.agents/skills/interlint-rules/` | `@interlint-rules` |

You can also ask for it in your own words, such as "use interlint-rules to check the rules of CLAUDE.md".

- The skill is Interlint's own: do not edit it. `init` replaces a copy that differs.
- After you update Interlint, run `init --agent <agent>` again in any project, so the skill matches the installed version. `interlint doctor` warns when it is missing or from another version. The checks work without it.
- When the folder cannot be written, `init` says so and still sets up the project.
- Claude Code asks before it reads the skill's references, since they are outside the project. Allow it: without them, the skill writes nothing.
- To remove it, delete its folder.

## What it does

1. **It shows a table with every rule about your source code,** from `AGENTS.md`, `CLAUDE.md` or `.github/copilot-instructions.md`: the ones a tool already checks, the ones that can be checked and the ones that stay as text, with the reason. It also names the tools you are missing and the rules they would cover. Rules about anything else, such as which package manager to use or how to write a commit, stay out: it only names them.
2. **You choose which rules to turn into checks,** and it writes each one with the tool that sees it:
   - **In a Maven project,** an ArchUnit test for what shows in the compiled code, such as "never call `LocalDateTime.now()` without a `Clock`", and a Checkstyle or PMD rule for what shows in one source file, such as "never call a repository inside a loop". For a bug SpotBugs already detects, it turns its detector on.
   - **In an npm project,** a dependency-cruiser rule for who imports whom, such as "the domain never imports the infrastructure", and an ESLint rule for what shows in one source file, such as "never read the system clock in the domain".
   - **In both,** a script for what only shows in the files, such as the names of your SQL migrations. The scripts go to `scripts/interlint/`, one per rule.
3. **It proves each check:** it must report the bad examples and accept the good ones, all temporary. The good ones are the correct code closest to the bad, so the check does not block your agent for nothing. It also counts how many times your project already breaks the rule. A linter rule is proven in a temporary copy of your project, because its configuration is usually [protected](usage.md#protected-files): the real file changes once, when you approve the rule. An ArchUnit rule is proven in a temporary test class, for the same reason.
4. **You approve each check** and when it runs: after edits or at task end. Nothing is turned on before that.
5. **It adds the approved checks** to `interlint.yaml` and their files to [`protected:`](usage.md#protected-files), writes the approved linter rules in your configuration and the approved ArchUnit rules in the test class you already have, and runs `interlint doctor` and `interlint check`. When it is not clear which of your ArchUnit classes a rule goes in, it asks you. It creates a class, `AgentsMdRulesTest`, only when you have none. When it added a tool, it also runs the whole build of the project.

The skill uses your agent's model, which can misread a rule: read each check before you approve it. Once approved, a check runs without AI. The skill never edits those files of rules, and does not fix the violations it finds.

## Approve the change of `interlint.yaml`

`interlint.yaml` is always protected, so a change needs your approval. When the project has none yet, the skill creates it with the checks you approved and there is nothing else to allow. From then on:

- **Claude Code and GitHub Copilot** ask you before the edit. Allow it.
- **Codex and OpenCode** cannot tell Interlint that you allowed an edit. The skill asks you to send `interlint: pause`, makes the changes, and asks you to send `interlint: resume`. See [Pausing Interlint](usage.md#pausing-interlint).

If a client that should ask does not, Interlint blocks the end of the task because the file changed without your approval. The skill then puts the file back and uses `interlint: pause` and `interlint: resume` there too.

## Rules against skipping the linters

Interlint runs your linters, so your agent only needs to run the tests of the code it changed, without them: `./mvnw test -Dtest=OrderTest -Dcheckstyle.skip -Dpmd.skip -Dspotbugs.skip`. The skill never writes a check against those options. If your rules forbid them, it tells you and suggests another line; you decide whether to change it.

## Violations you already have

You can accept them for now, so only new ones block the agent:

- An ArchUnit rule is frozen with `FreezingArchRule`. ArchUnit removes the violations that get fixed from its store, `archunit_store/` by default. In `protected:`, that change would block the task, so the skill leaves the store out. Interlint does not warn when an agent adds violations to it: look at its changes in review.
- A script gets a list beside it, such as `scripts/interlint/migration-names.known.txt`. When you fix one of its violations, delete its line.
- A Checkstyle, PMD or SpotBugs rule names each method that breaks it, in the linter's own configuration. A new violation in another method blocks; one more in the same method does not. When you fix one, delete its entry.
- A dependency-cruiser rule gets the list `.dependency-cruiser-known-violations.json`, with each file and what it imports. When you fix one, delete its entry.
- An ESLint rule gets ESLint's own list, `eslint-suppressions.json`, with how many each file has: one more in the same file blocks. It needs ESLint 9.24 or later. The `eslint` check gets `--pass-on-unpruned-suppressions`, so fixing one does not block your agent. Your own `lint` script does fail then, until you run `npx eslint . --prune-suppressions`.

## Linters you do not have

When a rule needs ArchUnit, Checkstyle or PMD and your build does not run it, the skill says which rules it would cover. If you accept, it adds the tool to your `pom.xml` with only the rules you approved. In an npm project it does the same with ESLint and dependency-cruiser, in your `package.json`. That changes the build of your whole team, so look at it in review. SpotBugs is only recommended. When ESLint's TypeScript plugin or dependency-cruiser does not support your version of TypeScript, the skill says so and does not change it.

In a project without any of them, the skill adds the first ones you accept and then writes `interlint.yaml` for them. If no rule you chose needs a tool, it writes only scripts.

## Several files of rules, modules or projects

Run the skill where you ran `init`. When several folders have files of rules and you named none, it asks which ones to work with; you can choose several. The files of one folder count as one, with its `.github/copilot-instructions.md`, and a `CLAUDE.md` that imports `AGENTS.md` does not repeat its rules. The rules of the one at the root apply to everything, and those of any other only to its folder.

- **In a Maven project with modules,** a linter rule goes in the configuration the modules share, and an ArchUnit rule in the test class you already have, in its module.
- **In an npm monorepo,** the rules and the tools go at the root, where dependency-cruiser sees the imports between packages.
- **In a folder with several projects,** each one gets its own rules, since each has its own configuration. A script for a rule of all of them is one for all, and a script for a rule of one project runs only when that project changes.
- **In a module that does not run a linter,** its rules do nothing: the skill names those modules, and turns the linter on only if you agree.

## Limits

It covers Maven projects, with ArchUnit tests and Checkstyle, PMD and SpotBugs rules; npm projects, with ESLint and dependency-cruiser rules; and scripts in both. It writes no new SpotBugs detector nor ESLint plugin, and changes no configuration shared from outside the project, such as that of an external parent. In any other project it gives only the table.
