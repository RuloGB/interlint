---
name: interlint-rules
description: "Trigger: interlint-rules, enforce AGENTS.md, CLAUDE.md or copilot-instructions.md rules, set up Interlint. Turns the rules about source code no tool checks into ArchUnit tests, linter rules or scripts in interlint.yaml."
license: MIT
metadata:
  author: "RuloGB"
  version: "1.0"
---

# interlint-rules

## Activation Contract

Load it when the user wants the rules written in `AGENTS.md`, `CLAUDE.md` or `.github/copilot-instructions.md` checked by Interlint, or asks which ones nobody checks. The project may have no linter and no `interlint.yaml` yet: when you finish, it is ready to use. It covers Maven projects, with ArchUnit tests and Checkstyle, PMD and SpotBugs rules; npm projects, with ESLint and dependency-cruiser rules; and scripts in both. They can have several modules or packages, or share a folder.

## Hard Rules

- Work with the rules about the source code the agent writes, and only with them.
- Answer in the user's language. Write code, rule names and comments in the project's.
- Activate nothing on your own: the user chooses the rules (step 3) and approves each finished check (step 6).
- Never edit those files of rules, weaken an existing rule or fix the project's violations.
- Change `interlint.yaml` and protected files as [references/interlint-config.md](references/interlint-config.md#change-a-protected-file) says for your client. Never change them from the shell.
- Never add a frozen ArchUnit store, such as `archunit_store/`, to `protected`: ArchUnit rewrites it when a violation is fixed, and that would block the task.
- Never say a check works without having seen it report the bad examples and accept the good ones. A false alarm blocks the agent for correct code. Violations the project already has do not replace either.
- Accept only the violations you counted, each by its place: never a whole rule, file or package.
- Add a dependency, plugin or package only after the user agrees, and with the approved rules only.

## Decision Gates

| The rule | What to do |
|---|---|
| Is not about the source code: the package manager, commits, branches, how to answer | Out of the table. Name all of them together in one line below it |
| An existing check already covers it | Name that check; write nothing |
| Maven: shows in the compiled code, as dependencies, calls, annotations or names | ArchUnit: [references/archunit.md](references/archunit.md) |
| Maven: shows in one Java file, as Javadoc, sizes, how a declaration is written or what a method does inside | Checkstyle or PMD: [references/maven-linters.md](references/maven-linters.md) |
| Maven: is a bug SpotBugs already detects, in a build that runs it | Turn on its detector: [references/maven-linters.md](references/maven-linters.md) |
| npm: is about who imports whom | dependency-cruiser: [references/npm-linters.md](references/npm-linters.md) |
| npm: shows in one source file, as calls, names, sizes or types | ESLint: [references/npm-linters.md](references/npm-linters.md) |
| Shows in what no tool above sees: comments, SQL, file names, two files that must agree | Script: [references/scripts.md](references/scripts.md) |
| Asks for a command before finishing, such as the tests | That command as a check, with no script |
| Forbids changing some files | Add them to `protected` |
| Forbids skipping the linters, as with `-Dcheckstyle.skip`, `-Dpmd.skip` or `-Dspotbugs.skip` | Never a check, whole or as part of another. Interlint runs the linters, so the agent runs only the tests of the code it changed, without them. Tell the user the rule goes against that, and give a line to replace it |
| Asks to run the tests with those options, without the linters | It is right. Leave it as text and suggest no change |
| Leaves no trace in the files, or is a matter of judgement | Leave it as text and say why |

Neither a `pom.xml` nor a `package.json` in the project: give only the table of step 2. No `interlint.yaml`: go on without it, and create it in step 7 as [references/interlint-config.md](references/interlint-config.md#create-interlintyaml) says.

## Execution Steps

1. Find every `AGENTS.md`, `CLAUDE.md` and `.github/copilot-instructions.md`, which belongs to the folder that holds `.github`. Those of one folder are one file of rules: read them all, and list once a rule that is in several or that `CLAUDE.md` takes from the other with `@AGENTS.md`. When several folders have one and the user named none, ask which ones to work with, and wait. With several, with modules or with several projects, read [references/modules.md](references/modules.md). Read the chosen ones and the files they send to. Read `interlint.yaml` if there is one, the build or `package.json`, the `@ArchTest` classes and the linters' rule files.
2. Show one table with every rule about the source code, by file: the rule, its state (checked, can be checked, stays as text) and the check or the reason. Name each missing tool and the rules it would cover.
3. Ask which rules to turn into checks and, when you doubt it, which of the project's `@ArchTest` classes each ArchUnit rule goes in, and wait.
4. Write each chosen check, following its reference. It covers every file its rule talks about: the whole project when it names no folder. Leave `interlint.yaml` and every protected file as they are: a linter rule goes in a temporary copy of the project, and an ArchUnit rule goes in a temporary class when it will end in one the project already has. Step 5 proves them there.
5. Prove each one: count the violations the project already has. Add temporary files that break the rule, one per way of breaking it and at least one in each folder the rule covers, and others with the correct code that looks most like it. The check must name all the first and none of the second. Correct it until it does, then delete them. Each time you widen a rule, prove it again with the correct code closest to what you added. Then run `interlint check`: the project's own checks must accept your new files before step 7 protects them. Without `interlint.yaml`, run the project's build and its linters instead.
6. Read [references/interlint-config.md](references/interlint-config.md). For each check show the proof, the existing violations and when it would run, with the reason. Ask for approval, and wait. If there are violations, ask whether to accept them for now or to leave the check out until they are fixed.
7. Write the approved linter rules in the real files. Move the approved ArchUnit rules to the project's class, when they were proven in the temporary one. A check that already runs that linter or that class needs nothing else. Add the approved checks to `interlint.yaml` and their files to `protected`. Without `interlint.yaml`, create it now. Delete the files of the rejected ones, the temporary class and the copy.
8. Run `interlint doctor`, which runs no check, and then `interlint check`. When you added a tool, run the project's whole build too, such as `./mvnw verify`, or the build, lint and test scripts of `package.json`. Fix what your changes broke. If the user paused Interlint for step 7, ask them to resume it.

## Output Contract

End with: the checks and linter rules added, with when each runs; the violations accepted; the rules left as text, with the reason; the ones that are not about the source code; the tools recommended; and the result of `interlint doctor` and `interlint check`. Remind the user to commit the new files.

## References

- [references/archunit.md](references/archunit.md): which class the rule goes in, how to prove it, freezing.
- [references/maven-linters.md](references/maven-linters.md): which linter to use, the copy, accepted violations, installing one. The copy is made with [assets/copy-project.mjs](assets/copy-project.mjs).
- [references/npm-linters.md](references/npm-linters.md): the same for ESLint and dependency-cruiser.
- [references/modules.md](references/modules.md): which files of rules, where a check goes with several modules, packages or projects, limiting a rule to a folder.
- [references/scripts.md](references/scripts.md): the script's contract. Start from [assets/rule-script.mjs](assets/rule-script.mjs).
- [references/interlint-config.md](references/interlint-config.md): creating it, when a check runs and what to protect.
