# Several files of rules, modules or projects

## Which files of rules

Look for every `AGENTS.md`, `CLAUDE.md` and `.github/copilot-instructions.md` of the project, out of `node_modules`, `target` and any other hidden folder. The last one belongs to the folder that holds `.github`.

- **One folder with them, or the user named the ones they want:** use them, without asking.
- **Several folders:** show the path of each and how many rules it has, ask which ones to work with, and wait. The user can choose more than one.

The rules of the one at the root apply to the whole project, those of any other only to its folder. When a nested file contradicts the root's, it wins in its folder: leave that folder out of the root's rule, and say so in the table.

## Where each check goes

- **A reactor** is one `pom.xml` with `<modules>`. Its modules usually share the linters' rule files, so one rule covers all of them.
- **An npm monorepo** has one `package.json` at the root and one in each package, with one lockfile. Put the tools and the rules at the root: dependency-cruiser sees there the imports between packages, and one check covers all. A rule for one package names its folder: `^packages/web/` in dependency-cruiser, `files: ["packages/web/**/*.ts"]` in ESLint. From ESLint 10, a package with a configuration of its own does not get the root's rules: write them there too.
- **A workspace** is a folder without `pom.xml` or `package.json` that holds several projects. Each one has its own build, rule files and checks, which name it in `dir`. A rule for all of them goes in each one: say so, since the user approves a change in each.

| Check | Reactor or npm monorepo | Workspace |
|---|---|---|
| ArchUnit | In the `@ArchTest` class the project already has; in doubt, [ask which one](archunit.md#where-the-rule-goes). Without any, in a new class of the module that depends on all the code the rule covers. If no module does, one class in each | In the class each project has. Without any, in a new one |
| Checkstyle, PMD, SpotBugs | In the rule file the parent names | In the rule file of each project |
| ESLint, dependency-cruiser | In the configuration at the root of the monorepo | In the configuration of each project |
| Script | One, in `scripts/interlint/` beside `interlint.yaml` | A rule for every project: the same, without `dir`. A rule for one project: also there, with [`dir` set to that project](scripts.md#a-rule-for-one-project-of-a-workspace) |

**A linter finds nothing in a module that does not turn it on.** Interlint leaves out what it reports in a module when neither its `pom.xml` nor a parent's has the plugin in `<build><plugins>`: in `<pluginManagement>` alone it does not count. The rule would look active and never block. Name those modules in the table. Turning the linter on there changes the build, so it needs the user's agreement; ArchUnit or a script may cover them without it.

## Limit a rule to a folder

By package when the folder has one of its own, and otherwise by path. These limit a rule to the `application` module:

- **ArchUnit:** `.that().resideInAPackage("com.acme.orders.application..")`. By path, of the compiled classes or of the jar a longer build, such as `verify`, takes them from:

  ```java
  static final DescribedPredicate<JavaClass> IN_APPLICATION = DescribedPredicate.describe("are in the application module",
      type -> type.getSource().map(source -> source.getUri().toString().contains("/application/target/")).orElse(false));
  ```

- **PMD:** start the query at the file's package, as in `//CompilationUnit[PackageDeclaration[starts-with(@Name, 'com.acme.orders.application')]]//MethodCall[...]`.
- **Checkstyle:** accept the rule in every other path, inside `TreeWalker`:

  ```xml
  <module name="SuppressionXpathSingleFilter">
    <property name="files" value="^(?!.*[\\/]application[\\/]src[\\/])"/>
    <property name="id" value="noOptionalParameter"/>
  </module>
  ```

- **SpotBugs:** add the package to the `<Match>` of the detector: `<Class name="~com\.acme\.orders\.application\..*"/>`.
- **Script:** the folder in `ROOTS`, as in `const ROOTS = ["application/src"]`.

For a script that covers the main code of every module, also those added later:

```js
const ROOTS = ["."]
const covers = (file) => /(^|\/)src\/main\/java\/.*\.java$/.test(file)
```

Its `triggers` are then `**/src/main/java/**/*.java`.

## Prove it

- Copy the project the rule belongs to: run `copy-project.mjs` in the directory of its outermost `pom.xml` or of its lockfile, which in a workspace is the check's `dir`.
- Put a bad example in **each** module the rule covers and, when it is limited to a folder, the same code in a module out of it as a good one.
- Use `-fn` with a Maven linter, as the checks of a reactor do. Without it, Maven stops at the first module that fails and you count too few. With it, Maven always exits with 0: read the report in the `target/` of every module.
- Run one linter per command. With two, a module that fails one of them leaves the modules that depend on it unchecked.
- ArchUnit keeps the frozen store in the module of the test, such as `launcher/archunit_store`.

## Add it to Interlint

Take the options from the project's other checks. These are the ones `interlint init` writes, for a reactor in the folder `orders` of a workspace. At the root there is no `dir` and no prefix in the name:

```yaml
  - name: orders/architecture
    dir: orders
    # -Dtest: the project's ArchUnit class, or AgentsMdRulesTest if it had none
    run: ./mvnw -q test -pl launcher -am -Dtest=ArchitectureRulesTest -Dsurefire.failIfNoSpecifiedTests=false
    report: archunit
    when: edit
    every: 5
    lines: 200
  - name: orders/pmd
    dir: orders
    run: ./mvnw -q -fn compile pmd:check@pmd
    report: maven
    when: edit
    every: 5
    lines: 200
```

The entries of `protected` are always relative to `interlint.yaml`, also for a check with `dir`: `orders/config/pmd.xml`.
