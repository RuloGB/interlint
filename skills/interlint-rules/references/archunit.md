# ArchUnit checks

## Where the rule goes

- **The project has `@ArchTest` classes:** the rule ends in one of them, never in a new class of yours. Take the one about the same subject whose `@AnalyzeClasses` imports the code the rule covers. When several fit or none does, ask the user which of them it goes in, and wait. Say what each one imports: widening an `@AnalyzeClasses` also widens the rules already there, so do it only if the user agrees. Until the user approves the rule, write it in a temporary class beside that one, `InterlintProofTest`, with the `@AnalyzeClasses` that class will have. See "Move it to the project's class".
- **It has none:** create `AgentsMdRulesTest` in the project's base package in `src/test/java`, import only production classes, and leave the rules there.
- In a project with modules, use the module whose tests already hold the `@ArchTest` classes: its classpath must see the code the rule covers. See [modules.md](modules.md).
- One `@ArchTest static final ArchRule` per rule, named after the rule, or as the project's class names its own. `.because(...)` tells the agent why, and what to do instead.
- Without ArchUnit in the build, propose adding it with test scope (`archunit-junit5` with JUnit 5) and say which rules it would cover. Look up the current version; do not write one from memory.

## Prove it

1. Run the class that holds the new rules alone, with the project's Maven, as `./mvnw -q test -Dtest=InterlintProofTest`. On Windows use `mvnw.cmd` from PowerShell, with each `-D` option in quotes: `'-Dtest=InterlintProofTest' '-Dpmd.skip'`. PowerShell splits them at the dot or the comma without quotes. In `interlint.yaml` they need none. Reuse the `-D...skip` and module options of the `architecture` check.
2. Count the violations the rule reports. They are the ones the project already has.
3. Add temporary production classes. Do not change an existing class for this.
   - **Bad:** one for each way of breaking the rule, such as each overload of a forbidden method.
   - **Good:** the correct code closest to the bad one, such as `LocalDateTime.now(clock)` for a rule against `LocalDateTime.now()`. See "Avoid false alarms".
4. Run again. The rule must report every bad class and no good one, besides the ones of step 2. Delete them all.
5. A rule that matches no class fails with `failed to check any classes`: correct the package. Do not hide it with `allowEmptyShould`.

## Avoid false alarms

Match what the rule forbids, not everything that mentions it:

- **A dependency is more than a use.** `dependOnClassesThat` and `getDirectDependenciesFromSelf` also see what a class catches, declares or receives. For a rule about what a class creates or throws, match the constructor call.
- **The compiler adds code nobody wrote.** A `switch` over an enum or a sealed type can create a `MatchException`; records, lambdas and enums get methods of their own. Leave it out of the rule.

A rule such as "the domain throws only its own exceptions", which accepts a caught `NumberFormatException` and a `switch` over an enum:

```java
@ArchTest
static final ArchRule DOMAIN_THROWS_ITS_OWN_EXCEPTIONS = noClasses()
    .that().resideInAPackage("..domain..")
    .should().callConstructorWhere(target(owner(assignableTo(Throwable.class)
        .and(not(resideInAPackage("..domain.exception..")))
        .and(not(assignableTo("java.lang.MatchException"))))))
    .because("callers handle only the domain's exceptions: throw one of them");
```

The static imports: `DescribedPredicate.not`, `JavaCall.Predicates.target`, `HasOwner.Predicates.With.owner`, and `assignableTo` and `resideInAPackage` of `JavaClass.Predicates`.

## Move it to the project's class

Once the user approves the rule, and only when it was proven in the temporary class:

1. Add it to the project's class as it was proven, with its imports. Change nothing else there, except an `@AnalyzeClasses` the user agreed to widen. If the class is in `protected`, follow [interlint-config.md](interlint-config.md#change-a-protected-file).
2. Delete `InterlintProofTest`.
3. If the user accepted violations, freeze the rule now, in its final class, as the next section says.
4. Run the project's class: all its rules must pass. Put back one bad example, see the new rule report it, and delete it.

## Violations the project already has

When the user accepts them for now, freeze the rule:

```java
@ArchTest
static final ArchRule NOW_NEEDS_A_CLOCK = FreezingArchRule.freeze(noClasses()
    .should().callMethod(LocalDateTime.class, "now")
    .because("tests cannot control the time: pass a Clock"));
```

- Create its store once, with `-Darchunit.freeze.store.default.allowStoreCreation=true` on that command only. Do not set it in `archunit.properties`: with it on, a lost store would silently accept every violation.
- The store is `archunit_store`, or `freeze.store.default.path` in `src/test/resources/archunit.properties`. Look for it in its folder, not with git: it may be in `.gitignore`. Tell the user to commit it, since the rule fails on a machine without it.
- Check that it holds the violations counted before and no others, then repeat the bad example: a new violation must still fail. Delete it and see the check pass.
- Leave the store out of `protected`, and leave `allowStoreUpdate` as it is: ArchUnit removes the violations that get fixed, and must be able to. Tell the user that Interlint will therefore not warn if an agent adds violations to the store, so changes to it need a look in review.

## Add it to Interlint

- With an `architecture` check that already runs the class, there is nothing to add. If its `-Dtest=` leaves the class out, add it there, separated by a comma. Do not add a second ArchUnit check: it would build the project twice.
- Without one, add it, with the class that holds the rules. The name, `report` and timing are those `interlint init` would write:

```yaml
  - name: architecture
    run: ./mvnw -q test -Dtest=AgentsMdRulesTest
    report: archunit
    when: edit
    every: 5
    lines: 200
```

- Add the class to `protected`, unless it is already there.
