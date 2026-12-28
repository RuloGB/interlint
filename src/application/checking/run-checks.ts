import {
  type Check,
  type Config,
  EDIT_SHOWS_CHANGED_FILES_ONLY,
  editsAreDue,
  fromRoot,
  inProject,
  isInProjectOf,
  isTriggeredBy,
  type Report,
  waitsForEdits,
} from "../../domain/check.js"
import { MAVEN_DAEMON, usesMaven, withMavenDaemon } from "../../domain/maven-command.js"
import type { AgentContext } from "../../domain/metric.js"
import type { Fingerprint } from "../../domain/protected-files.js"
import { withChangesBetweenTurns } from "../../domain/turn-baseline.js"
import type { RuleFailure, Violation } from "../../domain/violation.js"
import { recordRun, type RunEntry } from "./check-metrics.js"
import type {
  BrokenClassRemover,
  BrokenStore,
  ChangeTracker,
  CommandResult,
  CommandRunner,
  DirectoryLookup,
  EditScope,
  ExecutableLookup,
  MetricsSink,
  PendingEdit,
  PendingEdits,
  ProjectChange,
  ProjectLock,
  ReportReader,
  ResumeBaselines,
  ReportReaders,
  ReportResult,
} from "./ports.js"

export type CheckOutcome = (
  /** `fromBuild` when it passed without running, on the reports of a build since the last change. */
  | { check: Check; durationMs: number; status: "passed"; fromBuild?: true }
  /** `incomplete` as in `ReportResult`, here and in a failed one: there may be more failures. */
  | { check: Check; durationMs: number; status: "violations"; failures: RuleFailure[]; incomplete?: string }
  | { check: Check; durationMs: number; status: "failed"; command: string; exitCode: number; outputTail: string; incomplete?: string }
  | { check: Check; durationMs: number; status: "missing-dir" }
  | { check: Check; durationMs: number; status: "broken-build"; typesWithoutPackage: string[] }
) & {
  /** The FreezingArchRule stores written from broken classes, with paths from the root: for the user, not the agent. */
  brokenStores?: BrokenStore[]
}

const OUTPUT_TAIL_LINES = 30

/** The adapters a run needs, wired by the entry point. */
export interface CheckDeps {
  run: CommandRunner
  readers: ReportReaders
  hasExecutable: ExecutableLookup
  lock: ProjectLock
  changes: ChangeTracker
  hasDirectory: DirectoryLookup
  /** For the report formats whose tool can check only some files, how to limit its command at edit. */
  editScopes: Partial<Record<Report, EditScope>>
  removeBrokenClasses: BrokenClassRemover
  pending: PendingEdits
  metrics: MetricsSink
  /** Absent, resuming Interlint in a session takes no project as it is. */
  resumes?: ResumeBaselines
}

export interface TaskEndOptions {
  /** Runs only the checks of the projects that changed since their checks last passed, as the agent's task end does. */
  changedOnly?: boolean
  /**
   * Runs only the projects that hold one of these files, relative to the project: those an agent changed,
   * so it gets the failures of its own projects only.
   */
  files?: string[]
  /** Who runs the checks, for their metrics. */
  agent?: AgentContext
}

/**
 * Runs the checks that apply at task end: all of them, `edit` ones included, or with `changedOnly` those of the
 * projects that changed, and with `files` only those of the projects that hold one of them.
 * With `changedOnly`, a check whose reports from a build since the last change show it passed passes without running.
 * A project whose checks all pass is remembered as passing, as it is now.
 * A check whose `dir` does not exist fails every time, changed or not, so a typo in `dir` never goes unnoticed;
 * the other projects still run.
 */
export async function runTaskEndChecks(
  projectDir: string,
  config: Config,
  deps: CheckDeps,
  { changedOnly = false, files, agent }: TaskEndOptions = {},
): Promise<CheckOutcome[]> {
  return deps.lock(projectDir, async () => {
    const holds = (check: Check) => files === undefined || files.some((file) => isInProjectOf(check, file))
    const present = config.checks.filter((check) => holds(check) && deps.hasDirectory(checkDirOf(projectDir, check)))
    // Looked up before the checks run, so an edit made while they run keeps its project changed.
    const projects = [...new Set(present.map((check) => checkDirOf(projectDir, check)))].map((dir) => ({
      dir,
      seen: deps.changes.lookup(dir),
    }))
    // A project the session has not changed since the user resumed Interlint in it is not this session's to check.
    const resumed = changedOnly && agent?.session !== undefined ? deps.resumes?.read(projectDir, agent.session) : undefined
    const selected = changedOnly ? projects.filter(({ dir, seen }) => seen.changed && resumed?.[dir] !== seen.fingerprint) : projects
    const dirs = selected.map(({ dir }) => dir)
    const checks = config.checks.filter(
      (check) => holds(check) && (!present.includes(check) || dirs.includes(checkDirOf(projectDir, check))),
    )
    // Decided before any check runs, since a check writes the reports of others, such as when it compiles.
    const fresh = changedOnly ? checks.filter((check) => passedInLastBuild(projectDir, check, selected, deps)) : []
    const rechecked = changedOnly
      ? await passedOnRecheck(projectDir, checks.filter((check) => !fresh.includes(check)), selected, deps)
      : new Map<Check, number>()
    const built = [...fresh, ...rechecked.keys()]
    const ran = await runInOrder(projectDir, checks.filter((check) => !built.includes(check)), deps)
    const outcomes = checks.map((check): CheckOutcome =>
      built.includes(check)
        ? { check, durationMs: rechecked.get(check) ?? 0, status: "passed", fromBuild: true }
        : ran.shift()!,
    )
    for (const { dir, seen } of selected) {
      const ofProject = outcomes.filter((outcome) => checkDirOf(projectDir, outcome.check) === dir)
      if (ofProject.every((outcome) => outcome.status === "passed")) deps.changes.accept(dir, seen)
    }
    clearPassed(projectDir, outcomes, deps)
    const unchanged = config.checks.filter((check) => present.includes(check) && !checks.includes(check))
    const entries: RunEntry[] = [
      ...checks.map((check, index): RunEntry =>
        built.includes(check) ? { check, skipped: "build" } : { check, outcome: outcomes[index]! },
      ),
      ...unchanged.map((check): RunEntry => ({ check, skipped: "unchanged" })),
    ]
    recordRun(projectDir, config, "task-end", entries, agent, deps.metrics)
    return outcomes
  })
}

/**
 * Whether the reports a build left, such as `mvn verify` run by the agent itself, show the check passed, each written
 * after the project last changed: running it again would give the same. A report with any failure, or one that shows
 * the classes or the FreezingArchRule store were broken, does not count, and the check runs as usual.
 */
function passedInLastBuild(
  projectDir: string,
  check: Check,
  projects: { dir: string; seen: ProjectChange }[],
  deps: CheckDeps,
): boolean {
  const dir = checkDirOf(projectDir, check)
  const project = projects.find((candidate) => candidate.dir === dir)
  if (project === undefined) return false
  const result = deps.readers[check.report].readFresh?.(dir, check.run, project.seen.lastModifiedMs)
  return (
    result !== undefined &&
    result.found &&
    result.failures.length === 0 &&
    result.incomplete === undefined &&
    result.typesWithoutPackage === undefined &&
    result.brokenStores === undefined &&
    result.otherFailure !== true
  )
}

/**
 * The checks whose tool writes no report but can check again what a build since the project's last change left, such
 * as the coverage data of `mvn verify` run by the agent, and passed that way, with how long it took. A check whose
 * recheck fails, or that has nothing fresh to recheck, runs as usual.
 */
async function passedOnRecheck(
  projectDir: string,
  checks: Check[],
  projects: { dir: string; seen: ProjectChange }[],
  deps: CheckDeps,
): Promise<Map<Check, number>> {
  const passed = new Map<Check, number>()
  for (const check of checks) {
    const dir = checkDirOf(projectDir, check)
    const project = projects.find((candidate) => candidate.dir === dir)
    const reader = deps.readers[check.report]
    const recheck = project === undefined ? undefined : reader.recheck?.(dir, check.run, project.seen.lastModifiedMs)
    if (recheck === undefined) continue
    const command = usesMaven(recheck) && deps.hasExecutable(MAVEN_DAEMON) ? withMavenDaemon(recheck) : recheck
    const startedAt = performance.now()
    const ran = await deps.run(command, dir)
    const { exitCode, output } = ran
    const { found, failures, incomplete, otherFailure } = reader.read(dir, new Map(), output, ran, command)
    if (exitCode === 0 && found && failures.length === 0 && incomplete === undefined && otherFailure !== true) {
      passed.set(check, Math.round(performance.now() - startedAt))
    }
  }
  return passed
}

/**
 * Runs the `edit` checks that verify one of the changed files, given relative to the project: a check
 * runs when a changed file is inside its `dir` and is one of its sources. Every project with a changed file,
 * a source or not, is marked as changed, so its checks run at task end. A check whose `dir` does not exist is
 * left to task end, which reports it, so it does not block every edit.
 * A check whose tool can check only some files runs on the changed ones, and a check whose report rates each file on
 * its own shows only their failures (`EDIT_SHOWS_CHANGED_FILES_ONLY`).
 * A check with `every` or `lines` waits until its pending sources, or the lines written in them, add up to it.
 * `linesWritten` gives the lines the edit wrote in each changed file; a file it leaves out wrote none.
 * Without the Maven Daemon a Maven check is too slow for every edit, so it waits for task end (decision 12).
 * `agent` tells who runs the checks, for their metrics.
 */
export async function runEditChecks(
  projectDir: string,
  config: Config,
  changedFiles: string[],
  deps: CheckDeps,
  linesWritten: ReadonlyMap<string, number> = new Map(),
  agent?: AgentContext,
): Promise<CheckOutcome[]> {
  const touched = config.checks.filter(
    (check) =>
      changedFiles.some((file) => isInProjectOf(check, file)) && deps.hasDirectory(checkDirOf(projectDir, check)),
  )
  for (const dir of new Set(touched.map((check) => checkDirOf(projectDir, check)))) deps.changes.touch(dir)

  const daemon = deps.hasExecutable(MAVEN_DAEMON)
  const checks = touched.filter(
    (check) =>
      check.when === "edit" &&
      changedFiles.some((file) => isInProjectOf(check, file) && isTriggeredBy(check, file)) &&
      (daemon || !usesMaven(check.run)),
  )
  if (checks.length === 0) return []
  return deps.lock(projectDir, async () => {
    const due = new Map<Check, string[]>()
    for (const check of checks) {
      const edited = changedFiles.filter((file) => isInProjectOf(check, file) && isTriggeredBy(check, file))
      if (!waitsForEdits(check)) {
        due.set(check, edited)
        continue
      }
      const listed = deps.pending.list(projectDir, check.name)
      // Unreadable, the files cannot be counted: the check runs now on the edited ones and leaves them as they are.
      if (listed === undefined) {
        due.set(check, edited)
        continue
      }
      // A file can stop being a source of the check, as when its `dir` or `report` changed since it was saved.
      const sources = listed.filter(({ file }) => isInProjectOf(check, file) && isTriggeredBy(check, file))
      const pending = withEdits(sources, [...new Set(edited)], linesWritten)
      const lines = pending.reduce((sum, edit) => sum + edit.lines, 0)
      // Unsaved, the files would be forgotten and the check might never run at edit: it runs now instead.
      const saved = deps.pending.save(projectDir, check.name, pending)
      if (editsAreDue(check, pending.length, lines) || !saved) due.set(check, pending.map(({ file }) => file))
    }
    const outcomes = await runInOrder(projectDir, [...due.keys()], deps, (check) => due.get(check) ?? [])
    clearPassed(projectDir, outcomes, deps)
    const ran = [...due.keys()]
    const entries = checks.map((check): RunEntry => {
      const index = ran.indexOf(check)
      return index < 0 ? { check, skipped: "pending" } : { check, outcome: outcomes[index]! }
    })
    recordRun(projectDir, config, "edit", entries, agent, deps.metrics)
    return outcomes
  })
}

/** The pending edits with the edited files added, each once, and the lines written in them added to theirs. */
function withEdits(pending: PendingEdit[], edited: string[], linesWritten: ReadonlyMap<string, number>): PendingEdit[] {
  const lines = new Map(pending.map(({ file, lines }) => [file, lines]))
  for (const file of edited) lines.set(file, (lines.get(file) ?? 0) + (linesWritten.get(file) ?? 0))
  return [...lines].map(([file, lines]) => ({ file, lines }))
}

/**
 * Forgets the pending files of the checks with `every` or `lines` that passed. A check that failed keeps them, so each next
 * edit of one of its sources runs it again on them all, until it passes. Called under the project lock.
 */
/**
 * Starts tracking the session's changes again from the project's files as they are now (F26): until the session changes
 * a project, its task end does not check it, and no `edit` check waits for earlier edits any more. The change tracker,
 * which every session of the project shares, stays as it is, so another session's unchecked changes still count.
 */
export async function restartTracking(projectDir: string, config: Config, session: string, deps: CheckDeps): Promise<void> {
  await deps.lock(projectDir, async () => {
    const fingerprints: Record<string, string> = {}
    for (const dir of presentProjects(projectDir, config, deps)) {
      fingerprints[dir] = deps.changes.lookup(dir).fingerprint
    }
    deps.resumes?.save(projectDir, session, fingerprints)
    for (const check of config.checks.filter(waitsForEdits)) {
      if ((deps.pending.list(projectDir, check.name)?.length ?? 1) > 0) deps.pending.save(projectDir, check.name, [])
    }
  })
}

/**
 * When the main agent's turn ends in `session`: the fingerprint of each project the session leaves with nothing to
 * check, because its checks passed or it has not changed since the user resumed Interlint. A project left changed,
 * such as one whose checks still fail, is left out, so the user's changes never hide the agent's. Call it under the
 * project lock.
 */
export function projectsAtTurnEnd(projectDir: string, config: Config, session: string, deps: CheckDeps): Record<string, string> {
  const resumed = deps.resumes?.read(projectDir, session)
  const projects: Record<string, string> = {}
  for (const dir of presentProjects(projectDir, config, deps)) {
    const seen = deps.changes.lookup(dir)
    if (!seen.changed || resumed?.[dir] === seen.fingerprint) projects[dir] = seen.fingerprint
  }
  return projects
}

/**
 * When the user sends the next prompt in `session`: the projects that changed since the turn ended in `turnEnd` are
 * taken as they are now, as a resume takes them (F26), so the session's task end skips each until the agent changes
 * it. Call it under the project lock.
 */
export function takeProjectsBetweenTurns(projectDir: string, session: string, turnEnd: Fingerprint, deps: CheckDeps): void {
  if (deps.resumes === undefined) return
  const now: Record<string, string> = {}
  for (const dir of Object.keys(turnEnd)) now[dir] = deps.changes.lookup(dir).fingerprint
  if (Object.keys(now).every((dir) => now[dir] === turnEnd[dir])) return
  deps.resumes.save(projectDir, session, withChangesBetweenTurns(deps.resumes.read(projectDir, session) ?? {}, turnEnd, now))
}

/** The directories the checks of the project run in that exist, each once. */
function presentProjects(projectDir: string, config: Config, deps: CheckDeps): string[] {
  const present = config.checks.filter((check) => deps.hasDirectory(checkDirOf(projectDir, check)))
  return [...new Set(present.map((check) => checkDirOf(projectDir, check)))]
}

function clearPassed(projectDir: string, outcomes: CheckOutcome[], deps: CheckDeps): void {
  for (const { check, status } of outcomes) {
    if (status !== "passed" || !waitsForEdits(check)) continue
    if ((deps.pending.list(projectDir, check.name)?.length ?? 0) > 0) deps.pending.save(projectDir, check.name, [])
  }
}

/** The directory a check runs in: its `dir` inside the project, or the project itself. */
function checkDirOf(projectDir: string, check: Check): string {
  return check.dir === undefined ? projectDir : `${projectDir}/${check.dir}`
}

/**
 * Checks run one after another, under the project lock, because two builds must not share `target/` at the same time.
 * That holds across processes too: two edits in a row start two Interlint processes.
 * `editedFiles`, given at edit only, gives for each check the files, among its sources, it runs for.
 */
async function runInOrder(
  projectDir: string,
  checks: Check[],
  deps: CheckDeps,
  editedFiles?: (check: Check) => string[],
): Promise<CheckOutcome[]> {
  const daemon = checks.some((check) => usesMaven(check.run)) && deps.hasExecutable(MAVEN_DAEMON)
  const outcomes: CheckOutcome[] = []
  for (const check of checks) {
    if (!deps.hasDirectory(checkDirOf(projectDir, check))) {
      outcomes.push({ check, durationMs: 0, status: "missing-dir" })
      continue
    }
    const command = daemon && usesMaven(check.run) ? withMavenDaemon(check.run) : check.run
    const edited = editedFiles?.(check)
    if (edited === undefined) {
      outcomes.push(await runCheck(projectDir, check, command, deps))
      continue
    }
    const scope = deps.editScopes[check.report]
    const files = edited.map((file) => inProject(check, file))
    const scoped = scope ? scope(command, files, checkDirOf(projectDir, check)) : command
    const onlyFiles = EDIT_SHOWS_CHANGED_FILES_ONLY[check.report] ? edited : undefined
    // Interlint cannot limit a team command itself: the command gets the files and may do it.
    const given = check.report === "exit-code" ? files : undefined
    outcomes.push(await runCheck(projectDir, check, scoped, deps, { onlyFiles, given, limited: scoped !== command }))
  }
  return outcomes
}

/** What is particular to running a check for an edit. */
interface EditRun {
  /** Relative to the project: only the failures in these files are shown. */
  onlyFiles?: string[]
  /** Relative to the check's directory: the edited files its command gets. */
  given?: string[]
  /** Whether its command checks only the edited files, so its reports say nothing of the others. */
  limited?: boolean
}

/**
 * Runs one check in its own directory. Its reports are read there, and their paths given from `projectDir`.
 *
 * A Maven check first removes the classes an IDE compiled with errors, so Maven compiles them again. An IDE that
 * builds automatically can still write some while the check runs: when the check fails and such classes appeared,
 * they are removed and the check runs once more, and that run is the one shown.
 */
async function runCheck(
  projectDir: string,
  check: Check,
  command: string,
  deps: CheckDeps,
  edit: EditRun = {},
): Promise<CheckOutcome> {
  const checkDir = checkDirOf(projectDir, check)
  const maven = usesMaven(command)
  if (maven) deps.removeBrokenClasses(checkDir)
  const first = await attempt(checkDir, check, command, deps, edit)
  const failed = first.exitCode !== 0 || first.typesWithoutPackage !== undefined
  const retry = maven && failed && deps.removeBrokenClasses(checkDir).length > 0
  const result = retry ? await attempt(checkDir, check, command, deps, edit) : first
  if (retry) result.durationMs += first.durationMs
  return outcomeOf(check, command, deps.readers[check.report], result, edit.onlyFiles)
}

interface Attempt extends CommandResult, ReportResult {
  durationMs: number
}

async function attempt(
  checkDir: string,
  check: Check,
  command: string,
  { run, readers }: CheckDeps,
  { given, limited }: EditRun,
): Promise<Attempt> {
  const reader = readers[check.report]
  const before = reader.snapshot(checkDir)
  const startedAt = performance.now()
  const ran = await run(command, checkDir, given)
  const durationMs = Math.round(performance.now() - startedAt)
  const read = reader.read(checkDir, before, ran.output, ran, command)
  // Task end would take a report of the edited files alone for that of a whole build, and pass the other files.
  if (limited) reader.discardPartial?.(checkDir, before)
  // A command that always exits 0 failed when its output says so: it then counts as having exited with 1.
  const exitCode = read.failed === true && ran.exitCode === 0 ? 1 : ran.exitCode
  return { exitCode, output: ran.output, durationMs, ...read }
}

function outcomeOf(
  check: Check,
  command: string,
  reader: ReportReader,
  attempt: Attempt,
  onlyFiles?: string[],
): CheckOutcome {
  const outcome = agentOutcomeOf(check, command, reader, attempt, onlyFiles)
  const brokenStores = attempt.brokenStores?.map((store) => ({ ...store, path: fromRoot(check, store.path) }))
  return brokenStores === undefined ? outcome : { ...outcome, brokenStores }
}

function agentOutcomeOf(
  check: Check,
  command: string,
  reader: ReportReader,
  { exitCode, output, durationMs, found, failures, incomplete, typesWithoutPackage, brokenStores, otherFailure }: Attempt,
  onlyFiles?: string[],
): CheckOutcome {
  // Violations read from broken classes are not the agent's: showing them would send it to fix code that is fine.
  if (typesWithoutPackage !== undefined) return { check, durationMs, status: "broken-build", typesWithoutPackage }

  // A report that also lists what the build accepted leaves the decision to the exit code: its failures count only
  // when the command failed, and a zero exit passes even without a report, since the build may skip the plugin.
  const exitCodeDecides = reader.alsoListsAccepted === true
  const leftOut = incomplete === undefined ? {} : { incomplete }
  const failed: CheckOutcome = { check, durationMs, status: "failed", command, exitCode, outputTail: tail(output), ...leftOut }
  const all = failures.map((failure) => withPathsFromRoot(check, failure))
  const shown = onlyFiles === undefined ? all : inFiles(all, onlyFiles)
  if (shown.length > 0 && (exitCode !== 0 || !exitCodeDecides)) {
    return { check, durationMs, status: "violations", failures: shown, ...leftOut }
  }
  // What the tool left out may be in the edited files, so a run that left something out never passes.
  if (incomplete !== undefined) return failed
  // At edit, failures all in files the edit did not change are not the edit's: task end reports them.
  if (all.length > 0 && shown.length === 0) return { check, durationMs, status: "passed" }
  // A run that failed only on violations frozen in a broken store failed on the team's accepted debt, not the agent's.
  // A run that also failed for another reason, such as a module that does not compile, is still a failure.
  const onlyFrozen = all.length === 0 && otherFailure !== true && brokenStores?.some(({ hidden }) => hidden > 0)
  if (onlyFrozen) return { check, durationMs, status: "passed" }
  // Without a fresh report, a zero exit code may mean the tests were skipped, not that they passed.
  if (exitCode !== 0 || (!found && !exitCodeDecides)) return failed
  return { check, durationMs, status: "passed" }
}

function withPathsFromRoot(check: Check, failure: RuleFailure): RuleFailure {
  return {
    ...failure,
    violations: failure.violations.map(({ path, related, ...violation }) => ({
      ...violation,
      ...(path === undefined ? {} : { path: fromRoot(check, path) }),
      ...(related === undefined ? {} : { related: related.map((other) => fromRoot(check, other)) }),
    })),
  }
}

/**
 * The failures with only their violations in `files`, or that also involve one of them, leaving out the failures
 * left with none.
 */
function inFiles(failures: RuleFailure[], files: string[]): RuleFailure[] {
  const involves = ({ path, related = [] }: Violation) =>
    [...(path === undefined ? [] : [path]), ...related].some((file) => files.includes(file))
  return failures
    .map((failure) => ({ ...failure, violations: failure.violations.filter(involves) }))
    .filter((failure) => failure.violations.length > 0)
}

function tail(output: string): string {
  return output.trimEnd().split(/\r?\n/).slice(-OUTPUT_TAIL_LINES).join("\n")
}
