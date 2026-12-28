# ESLint and dependency-cruiser rules

## Choose the tool

| Tool | What it sees | Use it for |
|---|---|---|
| dependency-cruiser | The imports of the whole project, each resolved to its file | Who imports whom: layers, packages, Node modules, cycles, files nobody uses |
| ESLint | The source of one file, with types if `typescript-eslint` reads them | What is written inside: calls, names, sizes, types |

- Take a rule the tool already has, or one of a plugin the project uses, before you write one. Look it up in the documentation of the installed version; do not trust your memory for its name or options.
- For imports, take dependency-cruiser. ESLint's `no-restricted-imports` misses `import()`, and `fs` and `node:fs` are two names for it. Use it only when the user does not want to add dependency-cruiser, and say what it misses.
- When neither has a rule for it, write a [script](scripts.md), not an ESLint plugin.
- An `eslint-disable` comment silences any ESLint rule. A rule that forbids those comments is a script.

## Write it in a copy

The configuration is usually protected, so prove the rule in a copy of the project and change the real files once, after the approval.

1. From the directory that holds the lockfile, run `node <this skill's folder>/assets/copy-project.mjs`. It prints the path of the copy, which has no `node_modules`: install them there with the project's package manager, as in `npm ci`. Do steps 2 to 5 there.
2. Run the tool: `npx --no -- eslint .` or `npx --no -- depcruise . -T err`. It must report no error before you change anything.
3. Write the rule with severity `error` and a message that says what to do instead: `message` in ESLint, `comment` in dependency-cruiser. A `warn` does not block, and a dependency-cruiser rule without `severity` is a `warn`.
4. Run it again and count: those are the violations the project already has.
5. Add the bad and the good files, as step 5 of the skill says, and run it again.

**A rule that names nobody may not be looking.** A path or a selector with a typo matches nothing, and the run passes. So does an import the tool cannot resolve.

### dependency-cruiser

A whole `.dependency-cruiser.cjs`. In one that exists, add only the rule to `forbidden`:

```js
module.exports = {
  forbidden: [
    {
      name: "domain-without-infrastructure",
      severity: "error",
      comment: "Declare a port in the domain and implement it in infrastructure",
      from: { path: "^src/domain/" },
      to: { path: "^src/infrastructure/" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "^dist/" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
  },
}
```

- `path` is a regular expression on the resolved path, from the project's root and with `/`. A package is `node_modules/<name>/`. A Node module loses its prefix: `node:fs` is `fs`. For all of them, use `to: { dependencyTypes: ["core"] }`.
- Without `tsPreCompilationDeps`, `import type` is not seen. Without `tsConfig`, an alias such as `@/infrastructure/db` is not resolved, and the rule passes. If the project's configuration lacks them and the rule needs them, ask before you add them: they change what its other rules see.
- Write a bad file for each way the project imports: relative, alias, `import type`, `import()` and `export ... from`.

### ESLint

A whole `eslint.config.mjs` for TypeScript. The first rule names no folder, so it covers every file; the second is only for the domain. In a configuration that exists, add only the objects with your rules, at the end:

```js
import tseslint from "typescript-eslint"

const noEnum = { selector: "TSEnumDeclaration", message: "Write a union of literals" }

export default [
  { ignores: ["dist/"] },
  { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
  { files: ["**/*.ts"], rules: { "no-restricted-syntax": ["error", noEnum] } },
  {
    files: ["src/domain/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        noEnum,
        { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message: "Take the time from the Clock the use case receives" },
        { selector: "MemberExpression[object.name='Date'][property.name='now']", message: "Take the time from the Clock the use case receives" },
      ],
    },
  },
]
```

- **The last object that sets a rule for a file replaces its options,** it does not add to them: without `noEnum` in the second one, the domain could use enums. The selectors the project already has are turned off the same way. See them with `npx --no -- eslint --print-config <file>` and repeat them in yours.
- Do not write the selector from memory: prove it. `new Date("2026-01-01")` is correct here, and `const { now } = Date` gets past it. Tell the user what stays out.
- A rule that needs types, such as `@typescript-eslint/no-floating-promises`, needs `parserOptions: { projectService: true }` too, and makes ESLint slower.

## Violations the project already has

When the user accepts them for now, write them in the tool's own list, only those of the approved rules.

- **dependency-cruiser:** `npx --no -- depcruise-baseline .` writes `.dependency-cruiser-known-violations.json` with those of every rule, warnings too: delete the entries of the others. Then name it in `options`, so the check and the project's own scripts both read it:

  ```js
  knownViolations: require("./.dependency-cruiser-known-violations.json"),
  ```

  In an ES module, import it: `import known from "./.dependency-cruiser-known-violations.json" with { type: "json" }`. Each entry is one file that imports another; any other pair still fails.
- **ESLint 9.24 or later:** `npx --no -- eslint . --suppress-rule <rule>` writes `eslint-suppressions.json`, with how many each file has. One more in the same file fails, and shows them all. Every selector of `no-restricted-syntax` shares one count: tell the user.
  - Add `--pass-on-unpruned-suppressions` to the check's command, before the ` .` it ends with. Without it, ESLint fails when someone fixes one, and blocks the agent.
  - The project's own `lint` script fails then too, until a person runs `npx eslint . --prune-suppressions`: tell the user.
- **An older ESLint** has no such list: leave the rule out until they are fixed, or write it as a script.

Never accept them with `eslint-disable`, with `warn` or by leaving a file out. After someone fixes one, its entry stays until a person deletes it: tell the user. With more than about 20, propose to leave the rule out until they are fixed.

Run the check in the copy once more: it must pass with the known violations and still report the bad files. Then delete the bad and good files, and see it pass.

## Install a tool the project does not have

Only when the user accepts it. Say that it changes `package.json` for the whole team.

- Add `dependency-cruiser`, or `eslint` and, for TypeScript, `typescript-eslint`, as development dependencies, with the project's package manager.
- Each supports only some versions of TypeScript. If `typescript-eslint` does not install, do not force it. dependency-cruiser installs all the same, warns `missing-tsc-transpiler` and leaves out every TypeScript file. In both cases, do not change the project's TypeScript: tell the user, and offer a script.
- Write the configuration as above, with the names `init` looks for: `eslint.config.*` and `.dependency-cruiser.*`. It holds only the approved rules. Do not use the tools' `--init` or a recommended set, which would block the agent for rules nobody asked for.
- Leave out the build output, whatever its folder is.
- Prove it in the copy too, the installation included.

## Add it to Interlint

After the approval, make the same changes in the real files, all the rules of one file in one edit, and delete the copy.

- **The check exists:** it already runs the new rule. Do not add another one.
- **It does not:** add it:

```yaml
  - name: eslint
    run: npx --no -- eslint -f json -o node_modules/.cache/interlint/eslint.json .
    report: eslint
    when: edit
  - name: depcruise
    run: npx --no -- depcruise . -T json --output-to node_modules/.cache/interlint/depcruise.json
    report: depcruise
    when: edit
```

- Keep the reports in those files: Interlint reads them there.
- Add the configuration and its list of known violations to `protected`.
