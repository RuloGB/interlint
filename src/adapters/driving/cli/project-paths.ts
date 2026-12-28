import { existsSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import type { CheckProjectDeps } from "../../../application/checking/check-project.js"
import { isSetUp } from "../../../application/feedback/agent-events.js"

/**
 * The project of an agent that runs in `dir`: the nearest folder that is set up, from `dir` up to the root of its Git
 * repository, since an agent finds the hooks of a repository from any folder in it. `dir` itself when there is none.
 */
export function agentProjectDir(dir: string, deps: CheckProjectDeps): string {
  return foldersInRepository(dir).find((folder) => isSetUp(folder, deps)) ?? dir
}

/** `dir` and the folders above it up to the root of its Git repository. Only `dir` outside one. */
function foldersInRepository(dir: string): string[] {
  const folders = [dir]
  // `.git` is a file in a worktree and in a submodule.
  for (let folder = dir; !existsSync(join(folder, ".git")); ) {
    const parent = dirname(folder)
    if (parent === folder) return [dir]
    folders.push(parent)
    folder = parent
  }
  return folders
}

/**
 * A path without Windows' extended-length prefix. The GitHub Copilot app gives the same folder with it and without it,
 * and `relative` takes them for two different places.
 */
export function plainPath(path: string): string {
  return path.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\(?=[a-z]:\\)/i, "")
}

/** The changed files as `/`-separated paths relative to the project. Files outside it are left out. */
export function projectFiles(cwd: string, projectDir: string, files: string[]): string[] {
  return files
    .map((file) => relative(plainPath(projectDir), resolve(plainPath(cwd), plainPath(file))))
    .filter((path) => path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path))
    .map((path) => path.split(sep).join("/"))
}
