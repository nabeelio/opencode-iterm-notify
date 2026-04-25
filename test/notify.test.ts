import assert from "node:assert/strict"
import { existsSync, readdirSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import {
  buildDoShellScriptCommand,
  createNotifier,
  shouldFallbackFromAlerterClose,
} from "../src/notify.js"

const legacyFocusScriptPath = join(
  tmpdir(),
  `opencode-focus-iterm-${process.pid}.scpt`,
)

function listNotifierTempDirs(): string[] {
  return readdirSync(tmpdir(), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("opencode-notify-"))
    .map((entry) => join(tmpdir(), entry.name))
}

test("ignores unsafe iTerm session ids when generating focus script", () => {
  if (process.platform !== "darwin") return

  const previousSessionID = process.env.ITERM_SESSION_ID
  rmSync(legacyFocusScriptPath, { force: true })

  try {
    process.env.ITERM_SESSION_ID = 'bad"session-id'
    createNotifier()

    assert.equal(existsSync(legacyFocusScriptPath), false)
  } finally {
    rmSync(legacyFocusScriptPath, { force: true })
    if (previousSessionID === undefined) {
      delete process.env.ITERM_SESSION_ID
    } else {
      process.env.ITERM_SESSION_ID = previousSessionID
    }
  }
})

test("writes focus scripts inside a private notifier temp dir", () => {
  if (process.platform !== "darwin") return

  const previousSessionID = process.env.ITERM_SESSION_ID
  const beforeDirs = new Set(listNotifierTempDirs())
  rmSync(legacyFocusScriptPath, { force: true })

  try {
    process.env.ITERM_SESSION_ID =
      "iterm2:12345678-1234-1234-1234-123456789abc"
    createNotifier()

    assert.equal(existsSync(legacyFocusScriptPath), false)

    const createdDirs = listNotifierTempDirs().filter((path) => !beforeDirs.has(path))
    assert.equal(createdDirs.length, 1)

    const focusScriptPath = join(createdDirs[0], "focus-iterm.scpt")
    assert.equal(existsSync(focusScriptPath), true)
    assert.equal(statSync(focusScriptPath).mode & 0o777, 0o600)

    rmSync(createdDirs[0], { recursive: true, force: true })
  } finally {
    rmSync(legacyFocusScriptPath, { force: true })
    if (previousSessionID === undefined) {
      delete process.env.ITERM_SESSION_ID
    } else {
      process.env.ITERM_SESSION_ID = previousSessionID
    }
  }
})

test("builds a safely quoted AppleScript shell command for the wrapper path", () => {
  assert.equal(
    buildDoShellScriptCommand('/tmp/path with spaces/and"quotes"/wrapper.sh'),
    'do shell script quoted form of "/tmp/path with spaces/and\\"quotes\\"/wrapper.sh"',
  )
})

test("watchdog termination does not trigger fallback", () => {
  assert.equal(
    shouldFallbackFromAlerterClose({
      code: null,
      signal: "SIGTERM",
      terminatedByWatchdog: true,
      notificationClicked: false,
    }),
    false,
  )
})

test("genuine child failure triggers fallback", () => {
  assert.equal(
    shouldFallbackFromAlerterClose({
      code: 1,
      signal: null,
      terminatedByWatchdog: false,
      notificationClicked: false,
    }),
    true,
  )
})

test("clicked notifications do not trigger fallback", () => {
  assert.equal(
    shouldFallbackFromAlerterClose({
      code: 1,
      signal: null,
      terminatedByWatchdog: false,
      notificationClicked: true,
    }),
    false,
  )
})
