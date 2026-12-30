import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { parse } from "yaml"
import { loadConfig } from "../src/adapters/driven/yaml-config/config.js"
import { AGENTS } from "../src/application/setup/init-project.js"
import { DEPCRUISE_COMMAND } from "../src/domain/depcruise-command.js"
import { ESLINT_COMMAND } from "../src/domain/eslint-command.js"

const SKILL_DIR = join(import.meta.dirname, "..", "skills", "interlint-rules")

let projectDir: string

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), "interlint-rules-"))
})

afterEach(() => {
  rmSync(projectDir, { recursive: true, force: true })
})

function writeFile(path: string, content: string) {
  mkdirSync(dirname(join(projectDir, path)), { recursive: true })
  writeFileSync(join(projectDir, path), content)
}

describe("the interlint-rules skill", () => {
  const skill = readFileSync(join(SKILL_DIR, "SKILL.md"), "utf8").replaceAll("\r\n", "\n")
  const step = (number: number) => skill.split("\n").find((line) => line.startsWith(`${number}. `))

  it("has the name of its directory and a description every client can read", () => {
    const frontmatter = parse(/^---\n([\s\S]+?)\n---\n/.exec(skill)![1]!)

    expect(frontmatter.name).toBe("interlint-rules")
    // VS Code takes no more than 1024, and the start is what an agent sees in a long list of skills.
    expect(frontmatter.description.length).toBeLessThanOrEqual(250)
  })

  it("says how to change a protected file in every client Interlint supports", () => {
    const config = readFileSync(join(SKILL_DIR, "references", "interlint-config.md"), "utf8")

    for (const client of ["Claude Code", "GitHub Copilot", "Codex", "OpenCode"]) expect(config).toContain(client)
    for (const agent of AGENTS) expect(config).toContain(`\`${agent}\``)
  })

  it("never makes a check of the options that skip the linters, which Interlint runs", () => {
    const row = skill.split("\n").find((line) => line.startsWith("| Forbids skipping the linters"))

    for (const option of ["-Dcheckstyle.skip", "-Dpmd.skip", "-Dspotbugs.skip", "Never a check"]) expect(row).toContain(option)
    expect(skill).toContain("| Asks to run the tests with those options, without the linters | It is right.")
  })

  it("finds the rules in every file the agents read, and leaves out those that are not about the source code", () => {
    const modules = readFileSync(join(SKILL_DIR, "references", "modules.md"), "utf8")
    for (const file of ["`AGENTS.md`", "`CLAUDE.md`", "`.github/copilot-instructions.md`"]) {
      expect(step(1)).toContain(file)
      expect(modules).toContain(file)
    }
    expect(skill).toContain("| Is not about the source code: ")
  })

  it("creates interlint.yaml itself, without asking the user to run init", () => {
    const config = readFileSync(join(SKILL_DIR, "references", "interlint-config.md"), "utf8")

    expect(skill).toContain("Without `interlint.yaml`, create it now.")
    expect(skill).not.toContain("ask the user to run")
    expect(config).toContain("Run `interlint init --agent <client>` yourself")
    expect(config).toContain("`No checks yet`")
  })

  it("has a place for the rules of every linter Interlint reads", () => {
    const gates = skill.split("## Decision Gates")[1]!.split("## Execution Steps")[0]!

    for (const linter of ["ArchUnit", "Checkstyle", "PMD", "SpotBugs", "ESLint", "dependency-cruiser"]) expect(gates).toContain(linter)
  })

  it("adds an ArchUnit rule to the class the project has, asks in doubt, and creates one only without any", () => {
    const archunit = readFileSync(join(SKILL_DIR, "references", "archunit.md"), "utf8").replaceAll("\r\n", "\n")
    const place = archunit.split("## Where the rule goes")[1]!.split("\n## ")[0]!

    expect(place).toContain("**The project has `@ArchTest` classes:** the rule ends in one of them, never in a new class of yours.")
    expect(place).toContain("ask the user which of them it goes in, and wait")
    expect(place).toContain("**It has none:** create `AgentsMdRulesTest`")
    expect(step(3)).toContain("which of the project's `@ArchTest` classes")
    expect(step(4)).toContain("an ArchUnit rule goes in a temporary class")
    expect(step(7)).toContain("Move the approved ArchUnit rules to the project's class")
    expect(archunit).not.toContain(",AgentsMdRulesTest")
  })

  it("covers the whole project with a rule that names no folder", () => {
    expect(step(4)).toContain("the whole project when it names no folder")
    expect(step(5)).toContain("in each folder the rule covers")

    // The example has a rule for every file and one for a folder, whose options replace the first ones: it repeats them.
    const npm = readFileSync(join(SKILL_DIR, "references", "npm-linters.md"), "utf8").replaceAll("\r\n", "\n")
    const example = [...npm.matchAll(/```js\n([\s\S]+?)```/g)].map(([, block]) => block!).find((block) => block.includes("export default"))!
    const [everywhere, domain] = example.split('files: ["src/domain/**/*.ts"]')
    for (const part of [everywhere, domain]) expect(part).toMatch(/"no-restricted-syntax": \[\s*"error",\s*noEnum\b/)
  })

  it("keeps the ESLint and dependency-cruiser reports where Interlint reads them", () => {
    const npm = readFileSync(join(SKILL_DIR, "references", "npm-linters.md"), "utf8")

    expect(npm).toContain(`run: ${ESLINT_COMMAND}`)
    expect(npm).toContain(`run: ${DEPCRUISE_COMMAND}`)
  })

  it("links only to files it ships", () => {
    const markdown = ["SKILL.md", ...readdirSync(join(SKILL_DIR, "references")).map((name) => `references/${name}`)]
    for (const file of markdown) {
      const text = readFileSync(join(SKILL_DIR, file), "utf8")
      for (const [, target] of text.matchAll(/\]\(([^)]+)\)/g)) {
        const [path, anchor] = target!.split("#")
        const linked = path === "" ? join(SKILL_DIR, file) : join(SKILL_DIR, dirname(file), path!)
        expect(existsSync(linked), `${file} links to ${target}`).toBe(true)
        if (anchor === undefined) continue
        const headings = [...readFileSync(linked, "utf8").matchAll(/^#+ (.+?)\r?$/gm)].map(([, title]) => title!.toLowerCase().replaceAll(".", "").replaceAll(" ", "-"))
        expect(headings, `${file} links to ${target}`).toContain(anchor)
      }
    }
  })

  it("shows checks this version of Interlint accepts", () => {
    const blocks = ["archunit", "interlint-config", "maven-linters", "modules", "npm-linters", "scripts"].flatMap((name) =>
      [...readFileSync(join(SKILL_DIR, "references", `${name}.md`), "utf8").replaceAll("\r\n", "\n").matchAll(/```yaml\n([\s\S]+?)```/g)].map(
        ([, block]) => block!,
      ),
    )
    const checks = blocks.filter((block) => !block.startsWith("protected:")).map((block) => (block.startsWith("checks:") ? block : `checks:\n${block}`))
    const protectedLists = blocks.filter((block) => block.startsWith("protected:"))
    expect(checks.length).toBe(7)
    expect(protectedLists.length).toBe(1)

    for (const block of [...checks, `${checks[0]}${protectedLists[0]}`]) {
      writeFile("interlint.yaml", block)
      expect(() => loadConfig(projectDir)).not.toThrow()
    }
  })
})

describe("the copy of the project the interlint-rules skill proves linter rules in", () => {
  let copy = ""

  afterEach(() => {
    if (copy !== "") rmSync(copy, { recursive: true, force: true })
    copy = ""
  })

  it("holds the project as it is, without build output, dependencies, history or secrets", () => {
    const copied = ["pom.xml", "config/checkstyle/checkstyle.xml", "orders/pom.xml", "src/main/java/shop/target/Goal.java"]
    const left = ["target/pmd.xml", "orders/target/pmd.xml", "web/node_modules/a/index.js", ".git/HEAD", ".env", "web/.env.local"]
    for (const path of [...copied, ...left]) writeFile(path, path)

    const { status, stdout } = spawnSync(process.execPath, [join(SKILL_DIR, "assets", "copy-project.mjs")], { cwd: projectDir, encoding: "utf8" })
    copy = stdout.trim()

    expect(status).toBe(0)
    expect(copy).not.toBe(projectDir)
    for (const path of copied) expect(readFileSync(join(copy, path), "utf8")).toBe(path)
    for (const path of left) expect(existsSync(join(copy, path)), path).toBe(false)
  })
})

describe("the script template of the interlint-rules skill", () => {
  const SCRIPT = "scripts/interlint/todo-has-ticket.mjs"

  beforeEach(() => {
    mkdirSync(join(projectDir, dirname(SCRIPT)), { recursive: true })
    copyFileSync(join(SKILL_DIR, "assets", "rule-script.mjs"), join(projectDir, SCRIPT))
    writeFile("src/main/java/shop/Order.java", "class Order {\n  // TODO SHOP-12 totals\n}\n")
  })

  /** Runs the script as Interlint does: from the project, with the edited files only after an edit. */
  function run({ args = [], edited, dir }: { args?: string[]; edited?: string[]; dir?: string } = {}) {
    const { INTERLINT_FILES: _, ...env } = process.env
    const { status, stdout, stderr } = spawnSync(process.execPath, [dir === undefined ? SCRIPT : `../${SCRIPT}`, ...args], {
      cwd: join(projectDir, dir ?? "."),
      encoding: "utf8",
      env: edited === undefined ? env : { ...env, INTERLINT_FILES: edited.join("\n") },
    })
    return { status, stdout, stderr }
  }

  it("passes with nothing to say when the rule holds", () => {
    expect(run()).toEqual({ status: 0, stdout: "", stderr: "" })
  })

  it("fails with the file, the line and, at the end, the rule and its fix", () => {
    writeFile("src/main/java/shop/Cart.java", "class Cart {\r\n  // TODO empty it\r\n}\r\n")

    const { status, stderr } = run()

    expect(status).toBe(1)
    expect(stderr).toBe(
      [
        "src/main/java/shop/Cart.java:2  // TODO empty it",
        "",
        "1 violation of the rule: Every TODO names its ticket, as in `TODO SHOP-123`.",
        "Add the ticket to the TODO, or do what it says and delete it.",
        "",
      ].join("\n"),
    )
  })

  it("looks for the TODO only in comments", () => {
    writeFile("src/main/java/shop/Cart.java", 'class Cart {\n  String TODO = "TODO empty it";\n  /* TODO one */\n  /**\n   * TODO two\n   */\n}\n')

    const { stderr } = run()

    expect(stderr).toContain("Cart.java:3  /* TODO one */\nsrc/main/java/shop/Cart.java:5  * TODO two\n\n2 violations")
  })

  it("checks only the edited files after an edit, and the whole project without them", () => {
    writeFile("src/main/java/shop/Cart.java", "// TODO empty it\n")

    expect(run({ edited: ["src/main/java/shop/Order.java"] }).status).toBe(0)
    expect(run({ edited: ["src/main/java/shop/Order.java", "src/main/java/shop/Cart.java"] }).status).toBe(1)
    expect(run().status).toBe(1)
  })

  it("leaves out edited files that were deleted or that the rule does not cover", () => {
    writeFile("src/main/resources/notes.txt", "TODO translate\n")
    writeFile("other/Cart.java", "// TODO empty it\n")

    expect(run({ edited: ["src/main/java/shop/Gone.java", "src/main/resources/notes.txt", "other/Cart.java"] }).status).toBe(0)
  })

  it("lists every violation without line numbers, and then fails only on new ones", () => {
    writeFile("src/main/java/shop/Cart.java", "// TODO empty it\n// TODO empty it\n")
    const { status, stdout } = run({ args: ["--list"] })
    expect(status).toBe(0)
    expect(stdout).toBe("src/main/java/shop/Cart.java: // TODO empty it\n".repeat(2))

    writeFile("scripts/interlint/todo-has-ticket.known.txt", stdout)
    expect(run().status).toBe(0)

    // Moved code is not a new violation; one more like the accepted ones is.
    writeFile("src/main/java/shop/Cart.java", "class Cart {}\n// TODO empty it\n// TODO empty it\n")
    expect(run().status).toBe(0)
    writeFile("src/main/java/shop/Cart.java", "// TODO empty it\n".repeat(3))
    expect(run()).toMatchObject({ status: 1, stderr: expect.stringContaining("1 violation of the rule") })
  })

  it("covers the main code of every module, and no other, as references/modules.md says", () => {
    const modules = readFileSync(join(SKILL_DIR, "references", "modules.md"), "utf8").replaceAll("\r\n", "\n")
    const [, roots, covers] = /```js\n(const ROOTS = .+)\n(const covers = .+)\n```/.exec(modules)!
    const template = readFileSync(join(projectDir, SCRIPT), "utf8")
    writeFile(SCRIPT, template.replace(/^const ROOTS = .+$/m, () => roots!).replace(/^const covers = .+$/m, () => covers!))
    const covered = ["orders/domain/src/main/java/shop/Order.java", "src/main/java/shop/Cart.java"]
    const others = ["orders/domain/src/test/java/shop/OrderTest.java", "orders/domain/target/src/main/java/shop/Order.java"]
    for (const path of [...covered, ...others]) writeFile(path, "// TODO empty it\n")

    expect(run({ args: ["--list"] }).stdout).toBe(covered.map((path) => `${path}: // TODO empty it\n`).join(""))
    expect(run({ edited: covered.slice(0, 1) }).status).toBe(1)
    expect(run({ edited: others.slice(0, 1) }).status).toBe(0)
  })

  it("checks one project of a workspace from its `dir`, with paths relative to it, as references/scripts.md says", () => {
    writeFile("web/src/Cart.java", "// TODO empty it\n")

    expect(run({ dir: "web", args: ["--list"] }).stdout).toBe("src/Cart.java: // TODO empty it\n")
    expect(run({ dir: "web", edited: ["src/Cart.java"] }).status).toBe(1)
    writeFile("scripts/interlint/todo-has-ticket.known.txt", "src/Cart.java: // TODO empty it\n")
    expect(run({ dir: "web" }).status).toBe(0)
  })

  it("never writes its list of known violations", () => {
    writeFile("src/main/java/shop/Cart.java", "// TODO empty it\n")
    run()
    run({ args: ["--list"] })
    expect(readdirSync(join(projectDir, "scripts", "interlint"))).toEqual(["todo-has-ticket.mjs"])
  })
})
