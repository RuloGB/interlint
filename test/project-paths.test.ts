import { describe, expect, it } from "vitest"
import { plainPath } from "../src/adapters/driving/cli/project-paths.js"

describe("plainPath", () => {
  it.each([
    ["\\\\?\\C:\\shop", "C:\\shop"],
    ["\\\\?\\UNC\\server\\share\\shop", "\\\\server\\share\\shop"],
    ["C:\\shop", "C:\\shop"],
    ["\\\\server\\share\\shop", "\\\\server\\share\\shop"],
    ["/home/me/shop", "/home/me/shop"],
    ["src/main/java/shop/Order.java", "src/main/java/shop/Order.java"],
  ])("gives %s as %s", (path, plain) => {
    expect(plainPath(path)).toBe(plain)
  })
})
