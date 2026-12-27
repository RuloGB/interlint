import { isAbsolute, relative, resolve, sep } from "node:path"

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
