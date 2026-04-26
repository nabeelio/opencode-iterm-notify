import assert from "node:assert/strict"
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

const rootDir = process.cwd()
const distDir = join(rootDir, "dist")
const packageJson = JSON.parse(
  readFileSync(join(rootDir, "package.json"), "utf8"),
) as {
  name: string
  os?: string[]
  dependencies?: Record<string, string>
}

function listRuntimeFiles(dir: string): string[] {
  const runtimeFiles: string[] = []

  function visit(currentDir: string, currentPath: string): void {
    for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
      const entryPath = currentPath ? `${currentPath}/${entry.name}` : entry.name

      if (entry.isDirectory()) {
        visit(join(currentDir, entry.name), entryPath)
        continue
      }

      if (entry.isFile() && entry.name.endsWith(".js")) {
        runtimeFiles.push(entryPath)
      }
    }
  }

  visit(dir, "")
  return runtimeFiles.sort()
}

test("package exports a default plugin factory", async () => {
  const { default: plugin } = (await import(packageJson.name)) as {
    default: unknown
  }

  assert.equal(typeof plugin, "function")
})

test("runtime file listing includes nested JavaScript files", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "opencode-iterm-notify-"))

  try {
    mkdirSync(join(tempDir, "chunks"))
    writeFileSync(join(tempDir, "index.js"), "")
    writeFileSync(join(tempDir, "chunks", "foo.js"), "")

    assert.deepEqual(listRuntimeFiles(tempDir), ["chunks/foo.js", "index.js"])
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test("dist ships a single runtime JavaScript entrypoint", () => {
  assert.deepEqual(listRuntimeFiles(distDir), ["index.js"])
})

test("dist bundle does not keep a runtime jsonc-parser dependency", () => {
  const bundle = readFileSync(join(distDir, "index.js"), "utf8")

  assert.doesNotMatch(bundle, /createRequire\(import\.meta\.url\)/)
  assert.doesNotMatch(bundle, /require\w*\("jsonc-parser"\)/)
})

test("package metadata does not declare runtime jsonc-parser dependency", () => {
  assert.equal(packageJson.dependencies?.["jsonc-parser"], undefined)
})

test("package does not block installs by platform metadata", () => {
  assert.equal(packageJson.os, undefined)
})
