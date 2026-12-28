# Checkstyle, PMD and SpotBugs rules

## Choose the tool

| Tool | What it sees | Use it for |
|---|---|---|
| Checkstyle | The source of one file, without types | Names, Javadoc, sizes, imports, annotations, how a declaration is written |
| PMD | The source of one file, with types | What happens inside a method: loops, `catch` blocks, literals |
| SpotBugs | The compiled classes | Only a bug it already has a detector for |
| ArchUnit | The compiled classes | Who depends on whom, who calls what: [archunit.md](archunit.md) |

- Take a rule the tool already has before you write one. Look it up in the documentation of the version the build uses; do not trust your memory for its name or properties.
- When two tools fit, take the one the build already runs. When the project already breaks the rule and ArchUnit fits, take ArchUnit: it notices each new violation and forgets the fixed ones.
- SpotBugs: turn on or filter the detectors of the build's version and plugins. Never write a detector. When it misses one way of breaking the rule, use ArchUnit.

## Find the rule file

Look in the plugin's configuration in `pom.xml`, in its parents and in the execution the check names (`checkstyle:check@style`).

| Tool | Setting | Without a file of the project's own |
|---|---|---|
| Checkstyle | `configLocation` | It takes one file only, such as `google_checks.xml`. Use PMD, ArchUnit or a script instead |
| PMD | `rulesets` | Add a `<ruleset>` of the project beside the ones listed. With none listed, list the plugin's default too, `/rulesets/java/maven-pmd-plugin-default.xml` |
| SpotBugs | `includeFilterFile`, `excludeFilterFile` | Every detector is on already. Add an exclude filter only for accepted violations |

A file that comes from a dependency or from a parent outside the project is shared with other projects: do not change it. Tell the user where it is.

## Write it in a copy

The rule files are usually protected, so prove the rule in a copy of the project and change the real files once, after the approval. Do not try a rule with `-Dcheckstyle.config.location` or `-Dpmd.rulesets`: Maven ignores them when `pom.xml` has the setting.

1. From the directory of the outermost `pom.xml`, run `node <this skill's folder>/assets/copy-project.mjs`. It prints the path of the copy. Do steps 2 to 5 there.
2. Run the check's own command from `interlint.yaml`, with `./mvnw` (or `mvn`) and not `mvnd`, whose daemon would keep the copy open. It must report nothing before you change anything. With `-fn` Maven always exits with 0: read the reports.
3. Write the rule with an identifier made from its text, a message that says what to do instead, and a severity that fails the build: `error` in Checkstyle unless `violationSeverity` says other, a PMD `priority` within `failurePriority`.
4. Run it again and count: those are the violations the project already has.
5. Add the bad and the good files, as step 5 of the skill says, and run it again. Read the report in `target/`: `checkstyle-result.xml`, `pmd.xml` or `spotbugsXml.xml`. A failed build is no proof, since another rule may have failed it.

**A rule that names nobody may not be running.** PMD leaves out a rule whose XPath is wrong, and the build can pass: look for `the rule will not be run` in the output.

### Checkstyle

`MatchXpath` reports every node its query finds. It goes inside `TreeWalker`:

```xml
<module name="MatchXpath">
  <property name="id" value="noOptionalParameter"/>
  <property name="query" value="//PARAMETER_DEF/TYPE[./IDENT[@text='Optional'] or ./DOT/IDENT[@text='Optional']]"/>
  <message key="matchxpath.match" value="Never take an Optional as a parameter: overload the method"/>
</module>
```

- It sees no types: cover the imported and the fully qualified name, as here. A class of yours with the same name is a false alarm.
- Do not use `RegexpSingleline` for code: it also matches comments and strings.

### PMD

An XPath rule goes in the ruleset, beside the others:

```xml
<rule name="NoRepositoryCallInLoop" language="java"
      message="Load them in one call, outside the loop"
      class="net.sourceforge.pmd.lang.rule.xpath.XPathRule">
  <description>One query for each item is slow.</description>
  <priority>3</priority>
  <properties>
    <property name="xpath">
      <value><![CDATA[
(
  //(WhileStatement|DoStatement)/* | //ForStatement/*[not(self::ForInit)] | //ForeachStatement/*[last()]
  | //MethodCall[*[1][pmd-java:typeIs('java.util.stream.BaseStream')]
      or @MethodName = ('forEach', 'forEachRemaining', 'removeIf', 'replaceAll')]
    /ArgumentList/(LambdaExpression|MethodReference)
)/descendant-or-self::*[self::MethodCall or self::MethodReference][*[1][pmd-java:typeIs('shop.OrderRepository')]]
]]></value>
    </property>
  </properties>
</rule>
```

- `pmd-java:typeIs` and `pmd-java:matchesSig` compare types, so names need no guessing. They need the compiled classes: keep `compile` in the command.
- `typeIs` takes one type. For a rule about a package, list all its types with `or`, and tell the user that a new one has to be added.
- `/*//MethodCall` leaves out a call that is itself the child, as in `while (repository.exists(id))`: use `descendant-or-self`, as here.
- Of the arguments of a stream or `forEach`, take only lambdas and method references. The others run once: `all.addAll(repository.findAll())` and `cache.put(id, repository.find(id))` are correct.
- No rule sees everything: this one misses a private method that calls the repository and is called in a loop. Tell the user what stays out.

### SpotBugs

With an include filter, only what it names is reported. Turn on a detector there:

```xml
<Match>
  <Bug pattern="DM_EXIT"/>
</Match>
```

Without one, a detector that reports nothing is under the build's `threshold` or `effort`. Changing those affects every rule: ask the user first.

## Violations the project already has

When the user accepts them for now, name each method that has one, in the same file as the rule. A new violation in another method, even of the same class, still fails. One more in the same method does not: tell the user.

- **Checkstyle,** inside `TreeWalker`:

  ```xml
  <module name="SuppressionXpathSingleFilter">
    <property name="files" value="[\\/]shop[\\/]OrderService\.java$"/>
    <property name="id" value="noOptionalParameter"/>
    <property name="query" value="//METHOD_DEF[./IDENT[@text='find']]//*"/>
  </module>
  ```

- **PMD,** a property of the rule, with one path for each class joined with `|`:

  ```xml
  <property name="violationSuppressXPath">
    <value><![CDATA[
  ./ancestor::MethodDeclaration[@Name = 'find']/ancestor::ClassDeclaration[@BinaryName = 'shop.OrderService']
  ]]></value>
  </property>
  ```

- **SpotBugs,** in the exclude filter:

  ```xml
  <Match>
    <Class name="shop.OrderService"/>
    <Method name="find"/>
    <Bug pattern="DM_EXIT"/>
  </Match>
  ```

Never accept them with `@SuppressWarnings`, `// NOPMD` or a whole file or package. After someone fixes one, its entry stays until a person deletes it: tell the user. With more than about 20, propose to leave the rule out until they are fixed, or to write it with ArchUnit.

Run the check in the copy once more: it must pass with the known violations and still report the bad files. Then delete the bad and good files, and see it pass.

## Install a tool the build does not have

Only when the user accepts it, and only Checkstyle or PMD: recommend SpotBugs without installing it. Say that it changes the build of the whole team.

- Add the plugin to `<build><plugins>` with its current version, one execution of `check` with an `id` and `<phase>verify</phase>`, and a rule file of the project, such as `config/checkstyle/checkstyle.xml` or `config/pmd/pmd.xml`. In a project with modules, add it to the parent. Checks of several modules: [modules.md](modules.md).
- The rule file holds only the approved rules. Never start from a whole ruleset, which would block the agent for rules nobody asked for.
- Prove it in the copy too, `pom.xml` included. If Maven cannot download the tool, show the user the error and stop there: never turn off a certificate check or change their Maven settings.
- For Checkstyle, add the current `com.puppycrawl.tools:checkstyle` to the plugin's `<dependencies>`: the plugin brings an old one that cannot read recent Java.

## Add it to Interlint

After the approval, make the same changes in the real files, all the rules of one file in one edit, and delete the copy. If something keeps it open, tell the user its path.

- **The check exists:** it already runs the new rule. Do not add another one.
- **It does not:** add it. `@style` and `@pmd` are the `id` of the plugin's execution:

```yaml
  - name: checkstyle
    run: ./mvnw -q checkstyle:check@style
    report: maven
    when: edit
  - name: pmd
    run: ./mvnw -q compile pmd:check@pmd
    report: maven
    when: edit
    every: 5
    lines: 200
```

- Add each rule file to `protected` if no entry covers it.
- `interlint check` shows only the most severe level that failed, so a new rule can be hidden behind an older failure until that one is fixed.
