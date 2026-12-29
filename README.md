<h1 align="center">
  <img src="assets/logo/interlint-banner.svg" alt="Interlint: your AGENTS.md rules are only a request. Turn them into deterministic checks." width="100%">
</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/interlint"><img src="https://img.shields.io/npm/v/interlint?color=059669" alt="npm version"></a>
  <a href="https://github.com/RuloGB/interlint/actions/workflows/ci.yml"><img src="https://github.com/RuloGB/interlint/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/node/v/interlint" alt="Node version">
  <a href="LICENSE"><img src="https://img.shields.io/npm/l/interlint" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#know-which-agents-follow-your-rules">Metrics report</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="docs/usage.md">Docs</a>
</p>

**A rule in `AGENTS.md`, `CLAUDE.md` or `copilot-instructions.md` is a request: your AI agent may forget it. Interlint makes it a check.** It turns the rules you wrote about your code into linter rules, architecture tests and scripts, and runs them inside the agent's session, with the checks your project already has. When the agent breaks a rule, it hears about it right away and fixes it before it moves on. Not in CI. Not by hand.

Works with **[Claude Code](docs/claude-code.md)**, **[GitHub Copilot](docs/copilot.md)**, **[Codex](docs/codex.md)** and **[OpenCode](docs/opencode.md)**, on Maven projects, with or without linters, that can use **ArchUnit, Checkstyle, PMD, SpotBugs or JaCoCo** coverage rules, and on TypeScript and JavaScript projects, with or without linters, that can use **ESLint** or **dependency-cruiser** architecture rules.

The agent puts infrastructure code in the domain. Interlint tells it right away, with the rule, the file and the line. The agent fixes it and carries on:

<p align="center">
  <img src="assets/demo/agent-session.svg" alt="An agent session. The agent edits Order.java in the domain. Interlint sends it: ✗ architecture · ARCH-01: domain depends on nothing outside domain. Method Order.toEntity() calls constructor OrderEntity.init() in (Order.java:27), at src/main/java/com/acme/domain/Order.java:27. Fix these problems before continuing. The agent moves the mapping to infrastructure. At task end Interlint shows: ✓ Interlint · checks passed: architecture (3.1s), checkstyle (1.2s), pmd (6.8s)." width="100%">
</p>

## Why Interlint

- **From written rules to checks.** One prompt finds the rules of your `AGENTS.md`, `CLAUDE.md` or `copilot-instructions.md` about the source code that nothing checks yet, and turns the ones you choose into checks that do not depend on the agent's memory. It works in projects with and without linters.
- **Your rules, enforced.** Interlint has no rules of its own. It runs your ArchUnit tests, Checkstyle, PMD, SpotBugs, JaCoCo coverage rules, ESLint, dependency-cruiser and any command of yours, such as your tests, so your build stays the single source of truth.
- **Fixed while the context is fresh.** Checks run after edits, so the agent fixes a violation before it builds more code on top of it.
- **No green, no done.** At task end every check runs. The agent cannot finish while a rule is broken.
- **One command to set up.** `interlint init` finds your checks, wires your agent and gives you the prompt for the rules nothing checks yet.
- **Know your agents.** A [metrics report](#know-which-agents-follow-your-rules) shows which models follow your rules, and which rules they break most.
- **Private by design.** No telemetry, no account, no server, no network calls.

## Know which agents follow your rules

Your team uses several models and agents. Which ones follow your rules? Which rules do they break most? Is it getting better?

`interlint metrics report` answers that in one report, with charts, ready to share with your team or a client.

<p align="center">
  <img src="assets/screenshots/metrics-report-pdf.png" alt="Three pages of the PDF metrics report: headline figures and totals, the top 20 rules, and the models side by side. Sample report with invented data." width="100%">
</p>

**The rules your agents break most.** The top 20, by type: architecture, Checkstyle, PMD, SpotBugs and coverage. Fix the prompt, the `AGENTS.md` or the rule itself where it hurts most.

<p align="center">
  <img src="assets/screenshots/metrics-report-top-rules.png" alt="Bars of the 10 most broken rules and a table of the top 20, with their violations and type. Sample report with invented data." width="680">
</p>

**The models side by side.** Failed checks by model, and violations per check run: the fair comparison, since a model you use more fails more often.

<p align="center">
  <img src="assets/screenshots/metrics-report-by-model.png" alt="Pie chart of failed checks by model, with the checks and sessions behind each model, and bars of violations per check run by model. Sample report with invented data." width="680">
</p>

**Week by week.** Checks run and violations, to see whether your rules and prompts are working.

<p align="center">
  <img src="assets/screenshots/metrics-report-over-time.png" alt="Bars of checks run and a line of violations, week by week. Sample report with invented data." width="680">
</p>

<p align="center"><sub>Sample report with <strong>invented data</strong>, made for this demo. It is not a benchmark of any model.</sub></p>

The report also shows how often each model tried to finish with a broken rule and fixed it in the same session, and how long your checks take.

```bash
interlint metrics report                 # Markdown, with charts GitHub draws
interlint metrics report --format html   # one page that opens anywhere, offline
interlint metrics report --format pdf    # a PDF to send
```

The PDF is printed with the Chrome, Edge or Chromium you already have, so Interlint adds no dependency. For a quick look in the terminal, run `interlint metrics`. See [Metrics](docs/usage.md#metrics) for every option.

## Quick start

Requires Node 22 or later and one of these:

- A Maven project, with or without linters. `init` finds ArchUnit tests, Checkstyle, PMD, and a SpotBugs or JaCoCo `check` goal.
- An npm project, with or without linters. `init` finds ESLint with its flat configuration (`eslint.config.*`), and dependency-cruiser with its configuration (`.dependency-cruiser.*`).

1. Install the CLI:

   ```bash
   npm install -g interlint
   ```

2. In the root of your project, or of a workspace that holds several projects, set up your agent:

   ```bash
   interlint init --agent claude-code   # or: --agent copilot, --agent codex, --agent opencode
   ```

   It writes the agent's hooks, an `interlint.yaml` with the checks it finds, and installs the `interlint-rules` skill on your computer. In a project without linters there is nothing to put in `interlint.yaml` yet: the next step creates it.

3. Open your agent in the project and paste the prompt `init` prints. It is for every project, with or without linters:

   ```text
   Use the interlint-rules skill to turn the rules in AGENTS.md, CLAUDE.md or
   copilot-instructions.md about the source code into checks, and set up Interlint
   in this project.
   ```

   - **Your project already has linters:** the skill reviews whether they cover all your rules about the source code. It tells you which ones are missing and proposes a check for each one that can be checked. `init` words the prompt for this case, but the one above works too.
   - **It has none yet:** the skill also proposes the tools your rules need, such as ArchUnit or ESLint, and creates `interlint.yaml`.

   In both, you choose the rules and approve each check before it is turned on, and the skill proves that each one works. See [Turn the rules of AGENTS.md into checks](docs/rules-skill.md).

4. Commit `interlint.yaml` and the agent's files (`.claude/settings.json`, `.github/hooks/interlint.json`, `.codex/hooks.json` or `.opencode/`) with what the skill wrote, and go on working with your agent as usual.

5. To check that it all works, on any machine of the team:

   ```bash
   interlint doctor
   ```

   It names what is missing, such as a removed hook, a tool that is not installed or an old `interlint.yaml`, and the command that fixes it.

> [!IMPORTANT]
> **On a Maven project, install [`mvnd`](https://github.com/apache/maven-mvnd) too.** It keeps Maven running between checks, which makes checks after each edit fast enough. Without it on your `PATH`, every Maven check waits for task end, after the agent may have built more code on top of a broken rule. Interlint finds `mvnd` on its own: there is nothing to configure.

## How it works

| When | What runs | What the agent gets |
|---|---|---|
| **After each edit** | Checkstyle, ESLint and dependency-cruiser, with the failures of the changed files. ArchUnit, PMD and SpotBugs, which are slower, after 5 edited files or 200 written lines. The Maven checks need `mvnd`. | The violations, right away, in the same session. |
| **At task end** | Every check of the projects the agent changed, including the [JaCoCo coverage rules](docs/usage.md#jacoco-coverage) of your `pom.xml`. | It cannot finish until everything is green. |

**No endless loops.** After 3 blocks in a row, Interlint lets the task end and shows you what is still failing.

**No weakened rules.** Before the agent edits a file that defines your rules, such as the ArchUnit test or `checkstyle.xml`, you are asked whether it may. A change you did not approve, even one made from the terminal, blocks the task end. See [Protected files](docs/usage.md#protected-files).

**From written rules to checks.** The `interlint-rules` skill finds the rules of your `AGENTS.md`, `CLAUDE.md` or `.github/copilot-instructions.md` about the source code that no tool checks, writes an ArchUnit test, a linter rule or a script for each one you choose, proves that it works and adds it to `interlint.yaml` once you approve it. `init` installs it for your agent, also when the project has no linter. See [Turn the rules of AGENTS.md into checks](docs/rules-skill.md).

## Make it fit your team

`interlint.yaml` decides when each check runs. `init` writes a starting point; the file is yours to edit, and you commit it so the whole team gets the same behavior.

| Field | What it does |
|---|---|
| `when: edit` | Runs after edits, and again at task end. |
| `when: task-end` | Runs only at task end. |
| `every: <n>` | With `when: edit`, waits until `n` distinct source files were edited. |
| `lines: <n>` | With `when: edit`, waits until `n` lines were written in its sources. |
| `triggers:` | With `when: edit` and `report: exit-code`, the paths and globs of the files whose edit runs your command. Without it, any file does. |
| `protected:` | Paths and globs of the files the agent may change only with your approval. `interlint.yaml` always is. |

For example, to run ArchUnit once the agent has written 200 lines, so a log line in three files waits for task end but a new feature does not:

```yaml
checks:
  - name: architecture
    run: ./mvnw -q test -Dtest=ArchitectureRulesTest -Dcheckstyle.skip -Dpmd.skip
    report: archunit
    when: edit
    lines: 200
```

With both `every` and `lines`, the check runs at whichever comes first. With neither, it runs after each edit. Whatever the setting, every check still runs at task end, so nothing is left unchecked. `init` never overwrites your edited `interlint.yaml` unless you pass `--force`.

See [Every N files or lines](docs/usage.md#every-n-files-or-lines) for the full rules, and [Using Interlint](docs/usage.md) for every field, such as `run`, `report` and `dir`.

## Built for teams

- **The same checks for everyone.** `interlint.yaml` and the agent setup live in the repository, so every developer and every agent runs the same rules. `interlint doctor` tells each developer whether it works on their machine.
- **Deterministic.** Your own build decides, not a prompt the agent may ignore.
- **Your data never leaves your machine.** Metrics are plain files in your user's state directory, never in the project. They keep only the check, its result and time, the rule, type and file of each violation, and the agent, model and session. Never your code, the violation messages or anything personal. To keep none, set `metrics: false`.
- **No lock-in.** Interlint adds no rules. Remove it, and your checks still run in your build and CI as before.
- **Windows, Linux and macOS.** CI tests every change on all three.
- **Open source.** [MIT](LICENSE) licensed.

## Supported today

| | |
|---|---|
| Agents | Claude Code, GitHub Copilot (hooks in preview), Codex, OpenCode V2 |
| Checks | ArchUnit, Checkstyle, PMD, [SpotBugs](docs/usage.md#spotbugs), JaCoCo coverage rules (at task end), [ESLint](docs/usage.md#eslint), [dependency-cruiser](docs/usage.md#dependency-cruiser), and [any command](docs/usage.md#any-command), such as your tests or `tsc --noEmit` |
| Build | Maven, with or without the Maven Wrapper, and `mvnd` for checks after each edit; npm with the project's own ESLint and dependency-cruiser |
| Layout | One project, a multi-module reactor, or a workspace of several Maven and npm projects |

Known limits:

- Only Maven and npm projects. On npm projects `init` writes no test, `tsc` or coverage check: add your tests or `tsc --noEmit` as [a command check](docs/usage.md#any-command). In a monorepo whose root has ESLint, `init` writes one check for the root and does not look for a configuration in each package. Below a root with dependency-cruiser alone, it still writes each package's ESLint check.
- `init` finds ESLint only with its flat configuration (`eslint.config.*`). With `.eslintrc`, [write the check yourself](docs/usage.md#eslint).
- dependency-cruiser does not support TypeScript 7.0, and supports 7.1 from its version 18.8. Without a TypeScript it supports, it leaves out the TypeScript files. The `depcruise` check blocks then, but only with dependency-cruiser 18.1 or later and a configuration that asks for TypeScript: [install one it supports](docs/usage.md#dependency-cruiser).
- PMD and SpotBugs cannot be limited to one file from the command line, so they check the whole project each time they run. `init` gives them [`every: 5` and `lines: 200`](docs/usage.md#every-n-files-or-lines), so they wait for 5 edited files or 200 written lines and shows the failures of all of them.

## Documentation

- [Using Interlint](docs/usage.md): `init`, `interlint.yaml`, `check`, `metrics` and exit codes.
- [Turn the rules of AGENTS.md into checks](docs/rules-skill.md): the `interlint-rules` skill, in every agent.
- [Claude Code](docs/claude-code.md): the hooks, their exit codes, the retry limit and subagents.
- [GitHub Copilot](docs/copilot.md): the hooks, trusting the folder, and what was tested.
- [Codex](docs/codex.md): the hooks and trusting them.
- [OpenCode](docs/opencode.md): the plugin, what it does after edits and at turn end, and subagents.
- [Development](docs/development.md): building, testing and packing Interlint.

## License

[MIT](LICENSE)
