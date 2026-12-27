# ArchUnit checks

## Where the rule goes

- Put the new rules in one class, `AgentsMdRulesTest`, beside the project's `@ArchTest` classes. Without any, use the project's base package in `src/test/java`. Copy the packages and import options of the existing `@AnalyzeClasses`, or import only production classes.
- In a project with modules, use the module whose tests already hold the `@ArchTest` classes: its classpath must see the code the rule covers.
- One `@ArchTest static final ArchRule` per rule, named after the rule. `.because(...)` tells the agent why, and what to do instead.
- Without ArchUnit in the build, propose adding it with test scope (`archunit-junit5` with JUnit 5) and say which rules it would cover. Look up the current version; do not write one from memory.

## Prove it

1. Run the class alone with the project's Maven, as `./mvnw -q test -Dtest=AgentsMdRulesTest`. On Windows use `mvnw.cmd` from PowerShell. Reuse the `-D...skip` and module options of the `architecture` check.
2. Count the violations the rule reports. They are the ones the project already has.
3. Add two temporary production classes: one breaks the rule, the other does the same thing correctly, such as `LocalDateTime.now(clock)` for a rule against `LocalDateTime.now()`. Do not change an existing class for this.
4. Run again. The rule must report the first class and not the second, besides the ones of step 2. Delete both.
5. A rule that matches no class fails with `failed to check any classes`: correct the package. Do not hide it with `allowEmptyShould`.

## Violations the project already has

When the user accepts them for now, freeze the rule:

```java
@ArchTest
static final ArchRule NOW_NEEDS_A_CLOCK = FreezingArchRule.freeze(noClasses()
    .should().callMethod(LocalDateTime.class, "now")
    .because("tests cannot control the time: pass a Clock"));
```

- Create its store once, with `-Darchunit.freeze.store.default.allowStoreCreation=true` on that command only. Do not set it in `archunit.properties`: with it on, a lost store would silently accept every violation.
- The store is `archunit_store`, or `freeze.store.default.path` in `src/test/resources/archunit.properties`. Tell the user to commit it.
- Check that it holds the violations counted before and no others, then repeat the bad example: a new violation must still fail. Delete it and see the check pass.
- Leave the store out of `protected`, and leave `allowStoreUpdate` as it is: ArchUnit removes the violations that get fixed, and must be able to. Tell the user that Interlint will therefore not warn if an agent adds violations to the store, so changes to it need a look in review.

## Add it to Interlint

- With an `architecture` check, add the class to its `-Dtest=`: `-Dtest=ArchitectureRulesTest,AgentsMdRulesTest`. Do not add a second ArchUnit check: it would build the project twice.
- Without one, add it. The name, `report` and timing are those `interlint init` would write:

```yaml
  - name: architecture
    run: ./mvnw -q test -Dtest=AgentsMdRulesTest
    report: archunit
    when: edit
    every: 5
    lines: 200
```

- Add the class to `protected`.
