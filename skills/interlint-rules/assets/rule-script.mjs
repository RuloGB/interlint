#!/usr/bin/env node
// Checks one rule of AGENTS.md. Interlint runs it: exit code 0 when the rule holds, 1 when it does not.
// With --list it prints every violation, without line numbers, in the format of the .known.txt file beside it.
import { existsSync, readdirSync, readFileSync } from "node:fs"

/** The rule as AGENTS.md says it, and what to do instead. */
const RULE = "Every TODO names its ticket, as in `TODO SHOP-123`."
const FIX = "Add the ticket to the TODO, or do what it says and delete it."

/** The directories to look in, relative to the project. "." is all of it. */
const ROOTS = ["src"]

/** Whether the rule covers a file, by its `/`-separated path relative to the project. */
const covers = (file) => file.endsWith(".java")

/** The violations of one file: the offending text and its line. Leave `line` out when the file itself is the violation. */
function violationsOf(file) {
  return readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((text, index) => ({ text: text.trim(), line: index + 1 }))
    // Only in a comment: after `//` or `/*`, or on a line of a block comment that starts with `*`.
    .filter(({ text }) => /(?:\/\/|\/\*|^\*).*\bTODO\b(?! [A-Z]+-\d+)/.test(text))
}

// From here on, every rule script is the same.

const IGNORED = new Set([".git", "node_modules", "target"])

function filesIn(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = dir === "." ? entry.name : `${dir}/${entry.name}`
    if (entry.isDirectory()) return IGNORED.has(entry.name) ? [] : filesIn(path)
    return entry.isFile() ? [path] : []
  })
}

const inRoots = (file) => ROOTS.some((root) => root === "." || file.startsWith(`${root}/`))
const list = process.argv.includes("--list")
// After an edit, Interlint names the edited files. At task end it names none: check the whole project.
const edited = list ? undefined : process.env.INTERLINT_FILES?.split("\n").filter((file) => inRoots(file) && existsSync(file))
const files = (edited ?? ROOTS.filter((root) => existsSync(root)).flatMap(filesIn)).filter(covers).sort()
const found = files.flatMap((file) => violationsOf(file).map((violation) => ({ file, ...violation })))
const entryOf = ({ file, text }) => (text === undefined ? file : `${file}: ${text}`)

/** How many times each violation the team accepted may still appear. */
const known = new Map()
const knownFile = import.meta.filename.replace(/\.mjs$/, ".known.txt")
if (existsSync(knownFile)) {
  for (const entry of readFileSync(knownFile, "utf8").split(/\r?\n/).filter(Boolean)) {
    known.set(entry, (known.get(entry) ?? 0) + 1)
  }
}
const fresh = found.filter((violation) => {
  const left = known.get(entryOf(violation)) ?? 0
  known.set(entryOf(violation), left - 1)
  return left <= 0
})

if (list) {
  for (const violation of found) console.log(entryOf(violation))
} else if (fresh.length > 0) {
  for (const { file, line, text } of fresh) {
    console.error(`${line === undefined ? file : `${file}:${line}`}${text === undefined ? "" : `  ${text}`}`)
  }
  console.error(`\n${fresh.length} violation${fresh.length === 1 ? "" : "s"} of the rule: ${RULE}\n${FIX}`)
  process.exitCode = 1
}
