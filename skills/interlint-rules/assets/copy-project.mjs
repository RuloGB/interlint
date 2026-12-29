// Copies the project of the current directory to a new temporary one and prints its path. Rules are proven there:
// a linter's configuration is protected, and the real one changes only once, after the user approves it.
import { cpSync, existsSync, mkdtempSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

const from = process.cwd()
const to = realpathSync(mkdtempSync(join(tmpdir(), "interlint-rules-")))

/** Leaves out what the build writes again and what it must not read: history, dependencies and secrets. */
function isCopied(path) {
  const name = basename(path)
  if (name === ".git" || name === "node_modules" || /^\.env(\.|$)/.test(name)) return false
  return name !== "target" || !existsSync(join(dirname(path), "pom.xml"))
}

cpSync(from, to, { recursive: true, verbatimSymlinks: true, filter: (path) => path === from || isCopied(path) })
console.log(to)
