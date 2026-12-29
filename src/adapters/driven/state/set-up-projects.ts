import { existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import type { SetUpProjects } from "../../../application/checking/ports.js"
import { projectKey, userStateDir, writeWhole } from "./user-state.js"

/** One empty record per project, under the user's state directory. It never expires: a project may rest for months. */
export function fileSetUpProjects(stateDir: () => string = userStateDir): SetUpProjects {
  const fileOf = (projectDir: string) => join(stateDir(), "interlint", "set-up", `${projectKey(projectDir)}.json`)
  return {
    has: (projectDir) => existsSync(fileOf(projectDir)),
    add: (projectDir) => void writeWhole(fileOf(projectDir), "{}"),
    remove(projectDir) {
      try {
        rmSync(fileOf(projectDir), { force: true })
      } catch {
        // The hooks then still report the missing interlint.yaml, which is the safe side.
      }
    },
  }
}
