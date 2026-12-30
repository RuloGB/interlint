import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fileChangeTracker } from "../src/adapters/driven/state/change-tracker.js"

let projectDir: string
let stateDir: string

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), "interlint-changes-"))
  stateDir = mkdtempSync(join(tmpdir(), "interlint-changes-state-"))
  write("pom.xml", "<project/>")
  write("domain/src/main/java/shop/Order.java", "class Order {}")
})

afterEach(() => {
  for (const dir of [projectDir, stateDir]) rmSync(dir, { recursive: true, force: true })
})

function write(path: string, content: string) {
  mkdirSync(dirname(join(projectDir, path)), { recursive: true })
  writeFileSync(join(projectDir, path), content)
}

describe("fileChangeTracker", () => {
  it("counts a project it sees for the first time as unchanged, so the first task end does not run every project", () => {
    expect(fileChangeTracker(stateDir).lookup(projectDir).changed).toBe(false)
  })

  it("counts a project as changed once one of its files is added, changed or removed after that", () => {
    const tracker = fileChangeTracker(stateDir)
    tracker.lookup(projectDir).changed
    write("domain/src/main/java/shop/Customer.java", "class Customer {}")
    expect(tracker.lookup(projectDir).changed).toBe(true)

    tracker.accept(projectDir, tracker.lookup(projectDir))
    write("domain/src/main/java/shop/Order.java", "class Order { int id; }")
    expect(tracker.lookup(projectDir).changed).toBe(true)

    tracker.accept(projectDir, tracker.lookup(projectDir))
    rmSync(join(projectDir, "domain/src/main/java/shop/Customer.java"))
    expect(tracker.lookup(projectDir).changed).toBe(true)
  })

  it("counts a file whose modification time changed, as an edit that keeps the size does", () => {
    const tracker = fileChangeTracker(stateDir)
    tracker.lookup(projectDir).changed
    const later = new Date(Date.now() + 60_000)
    utimesSync(join(projectDir, "pom.xml"), later, later)

    expect(tracker.lookup(projectDir).changed).toBe(true)
  })

  it("ignores build output, Node dependencies and hidden directories, which a build or an IDE rewrites", () => {
    const tracker = fileChangeTracker(stateDir)
    tracker.lookup(projectDir).changed
    write("domain/target/surefire-reports/TEST-A.xml", "<testsuite/>")
    write("target/classes/Order.class", "x")
    write("web/node_modules/left-pad/index.js", "x")
    write(".git/index", "x")
    write(".idea/workspace.xml", "x")

    expect(tracker.lookup(projectDir).changed).toBe(false)
  })

  it("stays unchanged after its checks pass until a file changes again", () => {
    const tracker = fileChangeTracker(stateDir)
    write("domain/src/main/java/shop/Customer.java", "class Customer {}")
    tracker.accept(projectDir, tracker.lookup(projectDir))

    expect(tracker.lookup(projectDir).changed).toBe(false)
    expect(fileChangeTracker(stateDir).lookup(projectDir).changed).toBe(false)
  })

  it("counts a project an edit touched as changed, even when its files look the same, until its checks pass", () => {
    const tracker = fileChangeTracker(stateDir)
    tracker.lookup(projectDir).changed
    tracker.touch(projectDir)

    expect(tracker.lookup(projectDir).changed).toBe(true)
    expect(tracker.lookup(projectDir).changed).toBe(true)
    tracker.accept(projectDir, tracker.lookup(projectDir))
    expect(tracker.lookup(projectDir).changed).toBe(false)
  })

  it("keeps a project changed when an edit touched it while its checks ran", () => {
    const tracker = fileChangeTracker(stateDir)
    tracker.touch(projectDir)
    const seen = tracker.lookup(projectDir)

    tracker.touch(projectDir)
    tracker.accept(projectDir, seen)

    expect(tracker.lookup(projectDir).changed).toBe(true)
  })

  it("keeps a project changed when a file changed while its checks ran, even without an edit", () => {
    const tracker = fileChangeTracker(stateDir)
    tracker.touch(projectDir)
    const seen = tracker.lookup(projectDir)

    // A shell command, an IDE or another session changes a file while the checks run.
    write("domain/src/main/java/shop/Customer.java", "class Customer {}")
    tracker.accept(projectDir, seen)

    expect(tracker.lookup(projectDir).changed).toBe(true)
  })

  it("keeps each project on its own", () => {
    const other = mkdtempSync(join(tmpdir(), "interlint-changes-other-"))
    try {
      const tracker = fileChangeTracker(stateDir)
      tracker.touch(projectDir)

      expect(tracker.lookup(other).changed).toBe(false)
      expect(tracker.lookup(projectDir).changed).toBe(true)
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
  })

  it("keeps its state in the state directory, never in the project", () => {
    const before = readdirSync(projectDir, { recursive: true }).sort()
    const tracker = fileChangeTracker(stateDir)
    tracker.touch(projectDir)
    tracker.accept(projectDir, tracker.lookup(projectDir))

    expect(readdirSync(projectDir, { recursive: true }).sort()).toEqual(before)
    expect(readdirSync(stateDir, { recursive: true })).not.toHaveLength(0)
  })

  it("counts a project as changed when it cannot keep its state, so its checks still run", () => {
    const blocked = join(stateDir, "file")
    writeFileSync(blocked, "not a directory")

    expect(fileChangeTracker(join(blocked, "projects")).lookup(projectDir).changed).toBe(true)
  })
})

describe("files git ignores", () => {
  const gitInit = (path = ".") => {
    mkdirSync(join(projectDir, path), { recursive: true })
    execFileSync("git", ["init", "--quiet"], { cwd: join(projectDir, path) })
  }

  it("stays unchanged after its checks pass when one of them wrote only ignored files, such as a coverage report", () => {
    gitInit()
    write(".gitignore", "tests/coverage\n*.log\n")
    const tracker = fileChangeTracker(stateDir)
    tracker.touch(projectDir)
    const seen = tracker.lookup(projectDir)

    write("tests/coverage/lcov.info", "1")
    write("domain/build.log", "1")
    tracker.accept(projectDir, seen)

    expect(tracker.lookup(projectDir).changed).toBe(false)
  })

  it("still counts a tracked or new file of the same project", () => {
    gitInit()
    write(".gitignore", "generated/\n")
    write("generated/kept.ts", "1")
    execFileSync("git", ["add", "--force", "generated/kept.ts"], { cwd: projectDir, stdio: "ignore" })
    const tracker = fileChangeTracker(stateDir)
    tracker.lookup(projectDir)

    write("generated/kept.ts", "changed")
    expect(tracker.lookup(projectDir).changed).toBe(true)

    tracker.accept(projectDir, tracker.lookup(projectDir))
    write("domain/src/main/java/shop/Customer.java", "class Customer {}")
    expect(tracker.lookup(projectDir).changed).toBe(true)
  })

  it("follows the ignore rules of each repository of a workspace, such as its submodules", () => {
    gitInit()
    gitInit("front")
    write("front/.gitignore", "tests/coverage\n")
    write("front/src/a.ts", "1")
    const tracker = fileChangeTracker(stateDir)
    tracker.lookup(projectDir)

    write("front/tests/coverage/lcov.info", "1")
    expect(tracker.lookup(projectDir).changed).toBe(false)
    write("front/src/a.ts", "changed")
    expect(tracker.lookup(projectDir).changed).toBe(true)
  })

  it("counts the files of a repository that the one around it ignores", () => {
    gitInit()
    write(".gitignore", "repos/\n")
    gitInit("repos/api")
    write("repos/api/src/a.ts", "1")
    const tracker = fileChangeTracker(stateDir)
    tracker.lookup(projectDir)

    write("repos/api/src/a.ts", "changed")

    expect(tracker.lookup(projectDir).changed).toBe(true)
  })

  it("counts the files of a project inside a directory its repository ignores", () => {
    gitInit()
    write(".gitignore", "sandbox/\n")
    write("sandbox/src/a.ts", "1")
    const sandbox = join(projectDir, "sandbox")
    const tracker = fileChangeTracker(stateDir)
    tracker.lookup(sandbox)

    write("sandbox/src/a.ts", "changed")

    expect(tracker.lookup(sandbox).changed).toBe(true)
  })

  it("follows the project's own ignore rules inside a git hook, which points git at the repository it runs for", () => {
    gitInit()
    write(".gitignore", "tests/coverage\n")
    gitInit("other")
    const tracker = fileChangeTracker(stateDir)
    tracker.lookup(projectDir)
    vi.stubEnv("GIT_DIR", join(projectDir, "other", ".git"))
    vi.stubEnv("GIT_WORK_TREE", join(projectDir, "other"))
    vi.stubEnv("GIT_INDEX_FILE", join(projectDir, "other", ".git", "index"))
    try {
      write("tests/coverage/lcov.info", "1")

      expect(tracker.lookup(projectDir).changed).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it("still moves the project's last change, so the reports of a build before it do not count", () => {
    gitInit()
    write(".gitignore", "local.properties\n")
    write("local.properties", "1")
    const later = Math.floor(Date.now() / 1000) + 60
    utimesSync(join(projectDir, "local.properties"), later, later)

    expect(fileChangeTracker(stateDir).lookup(projectDir).lastModifiedMs).toBe(later * 1000)
  })
})

describe("the project's last change", () => {
  /** In seconds, as `utimesSync` takes it. */
  const LONG_AGO = 1000

  /** Dates the project, its directories and its files back to `LONG_AGO`. */
  function ageProject() {
    for (const path of readdirSync(projectDir, { recursive: true }).map(String)) {
      utimesSync(join(projectDir, path), LONG_AGO, LONG_AGO)
    }
    utimesSync(projectDir, LONG_AGO, LONG_AGO)
  }

  it("is the latest modification time of the project's files", () => {
    ageProject()
    utimesSync(join(projectDir, "pom.xml"), 5000, 5000)

    expect(fileChangeTracker(stateDir).lookup(projectDir).lastModifiedMs).toBe(5_000_000)
  })

  it("moves when a file is removed, though no file left changed", () => {
    write("domain/src/main/java/shop/Customer.java", "class Customer {}")
    ageProject()
    rmSync(join(projectDir, "domain/src/main/java/shop/Customer.java"))

    expect(fileChangeTracker(stateDir).lookup(projectDir).lastModifiedMs).toBeGreaterThan(LONG_AGO * 1000)
  })

  it("ignores build output and the directories that hold it, which a build changes", () => {
    ageProject()
    write("target/classes/shop/Order.class", "x")
    write("domain/target/surefire-reports/TEST-A.xml", "<testsuite/>")

    expect(fileChangeTracker(stateDir).lookup(projectDir).lastModifiedMs).toBe(LONG_AGO * 1000)
  })
})
