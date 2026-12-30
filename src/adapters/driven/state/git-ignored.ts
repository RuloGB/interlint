import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

const TIMEOUT_MS = 10_000
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

/**
 * The files and directories below `dir` that git ignores, as absolute paths. A tracked file is never one, even when
 * an ignore rule matches it. None without git, out of a repository, or when `dir` itself is ignored: the project is
 * there to be checked, whatever the repository around it says. It does not look inside nested repositories, such as
 * submodules, which have ignore rules of their own.
 */
export function gitIgnored(dir: string): ReadonlySet<string> {
  if (!inRepository(dir)) return new Set()
  let output: string
  try {
    output = execFileSync("git", ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"], {
      cwd: dir,
      encoding: "utf8",
      // A git hook sets these to its own repository, which may not be the one `dir` is in.
      env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined },
      maxBuffer: MAX_OUTPUT_BYTES,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: TIMEOUT_MS,
      windowsHide: true,
    })
  } catch {
    return new Set()
  }
  const paths = output.split("\0").filter(Boolean)
  // How git names `dir` when an ignore rule matches it or a directory above it.
  if (paths.includes("./")) return new Set()
  return new Set(paths.map((path) => join(dir, path.replace(/\/$/, ""))))
}

/** Whether `dir` or a directory above it holds a repository. Asking git would start a process, slow on Windows. */
function inRepository(dir: string): boolean {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return true
    if (dirname(at) === at) return false
  }
}
