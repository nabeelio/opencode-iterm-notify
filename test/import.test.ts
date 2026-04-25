import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"

const rootDir = process.cwd()
const packageJson = JSON.parse(
  readFileSync(join(rootDir, "package.json"), "utf8"),
) as { name: string; os?: string[] }

test("package exports a default plugin factory", async () => {
  const { default: plugin } = (await import(packageJson.name)) as {
    default: unknown
  }

  assert.equal(typeof plugin, "function")
})

test("package does not block installs by platform metadata", () => {
  assert.equal(packageJson.os, undefined)
})
