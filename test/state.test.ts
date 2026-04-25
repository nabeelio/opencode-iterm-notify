import assert from "node:assert/strict"
import test from "node:test"

import { createSessionState } from "../src/state.js"

test("tracks pending state per session and lifecycle id", () => {
  const state = createSessionState()

  const first = state.markPermissionPending("session-a", "perm-1")
  const duplicate = state.markPermissionPending("session-a", "perm-1")
  const secondSession = state.markQuestionPending("session-b", "question-1")

  assert.deepEqual(first, { tracked: true, duplicate: false })
  assert.deepEqual(duplicate, { tracked: true, duplicate: true })
  assert.deepEqual(secondSession, { tracked: true, duplicate: false })
  assert.equal(state.isSessionWaiting("session-a"), true)
  assert.equal(state.isSessionWaiting("session-b"), true)
})

test("clearing one session does not affect another", () => {
  const state = createSessionState()

  state.markPermissionPending("session-a", "perm-1")
  state.markQuestionPending("session-b", "question-1")
  state.clearSession("session-a")

  assert.equal(state.isSessionWaiting("session-a"), false)
  assert.equal(state.isSessionWaiting("session-b"), true)
})

test("returns a session-scoped title fallback", () => {
  const state = createSessionState()

  state.rememberTitle("session-a", "  Alpha  ")
  state.rememberTitle("session-b", "")

  assert.equal(state.titleFor("session-a"), "  Alpha  ")
  assert.equal(state.titleFor("session-b"), "")
  assert.equal(state.titleFor(undefined), undefined)
})

test("ignores non-string runtime title values", () => {
  const state = createSessionState()
  const rememberTitle = state.rememberTitle as (
    sessionID?: string,
    title?: unknown,
  ) => void

  rememberTitle("session-a", 123)

  assert.equal(state.titleFor("session-a"), undefined)

  rememberTitle("session-a", "")

  assert.equal(state.titleFor("session-a"), "")
})

test("anonymous waiting keeps a session blocked until it is cleared", () => {
  const state = createSessionState()

  state.markAnonymousPending("session-a")

  assert.equal(state.isSessionWaiting("session-a"), true)

  state.clearAnonymousPending("session-a")

  assert.equal(state.isSessionWaiting("session-a"), false)
})

test("anonymous waiting is independent from tracked lifecycle ids", () => {
  const state = createSessionState()

  state.markPermissionPending("session-a", "perm-1")
  state.markAnonymousPending("session-a")

  state.clearPermissionPending("session-a", "perm-1")

  assert.equal(state.isSessionWaiting("session-a"), true)

  state.clearAnonymousPending("session-a")

  assert.equal(state.isSessionWaiting("session-a"), false)
})

test("session resets clear anonymous waiting", () => {
  const state = createSessionState()

  state.markAnonymousPending("session-a")
  state.markAnonymousPending("session-b")

  state.clearSession("session-a")

  assert.equal(state.isSessionWaiting("session-a"), false)
  assert.equal(state.isSessionWaiting("session-b"), true)

  state.clearAll()

  assert.equal(state.isSessionWaiting("session-b"), false)
})

test("clears pending state by request id when session id is missing", () => {
  const state = createSessionState()

  state.markPermissionPending("session-a", "perm-1")
  state.markQuestionPending("session-b", "question-1")

  state.clearPermissionPending(undefined, "perm-1")
  state.clearQuestionPending(undefined, "question-1")

  assert.equal(state.isSessionWaiting("session-a"), false)
  assert.equal(state.isSessionWaiting("session-b"), false)
})

test("one session can wait on permission and question independently", () => {
  const state = createSessionState()

  state.markPermissionPending("session-a", "perm-1")
  state.markQuestionPending("session-a", "question-1")

  state.clearPermissionPending("session-a", "perm-1")

  assert.equal(state.isSessionWaiting("session-a"), true)

  state.clearQuestionPending("session-a", "question-1")

  assert.equal(state.isSessionWaiting("session-a"), false)
})

test("missing-session clear does nothing when request id is ambiguous", () => {
  const state = createSessionState()

  state.markPermissionPending("session-a", "shared-id")
  state.markPermissionPending("session-b", "shared-id")

  state.clearPermissionPending(undefined, "shared-id")

  assert.equal(state.isSessionWaiting("session-a"), true)
  assert.equal(state.isSessionWaiting("session-b"), true)
})

test("same request id can exist in both buckets independently", () => {
  const state = createSessionState()

  state.markPermissionPending("session-a", "shared-id")
  state.markQuestionPending("session-a", "shared-id")

  state.clearPermissionPending("session-a", "shared-id")

  assert.equal(state.isSessionWaiting("session-a"), true)

  state.clearQuestionPending("session-a", "shared-id")

  assert.equal(state.isSessionWaiting("session-a"), false)
})

test("clearSession updates reverse indexes for later missing-session clears", () => {
  const state = createSessionState()

  state.markPermissionPending("session-a", "shared-id")
  state.markPermissionPending("session-b", "shared-id")

  state.clearSession("session-a")
  state.clearPermissionPending(undefined, "shared-id")

  assert.equal(state.isSessionWaiting("session-a"), false)
  assert.equal(state.isSessionWaiting("session-b"), false)
})

test("clear falls back to the unique owner when given the wrong session id", () => {
  const state = createSessionState()

  state.markPermissionPending("session-a", "perm-1")

  state.clearPermissionPending("session-b", "perm-1")

  assert.equal(state.isSessionWaiting("session-a"), false)
  assert.equal(state.isSessionWaiting("session-b"), false)
})

test("wrong-session clear is a no-op when ownership is ambiguous", () => {
  const state = createSessionState()

  state.markPermissionPending("session-a", "shared-id")
  state.markPermissionPending("session-b", "shared-id")

  state.clearPermissionPending("session-stale", "shared-id")

  assert.equal(state.isSessionWaiting("session-a"), true)
  assert.equal(state.isSessionWaiting("session-b"), true)
})

test("clearSinglePendingPermission clears the only pending permission in a session", () => {
  const state = createSessionState()

  state.markPermissionPending("session-a", "perm-1")

  state.clearSinglePendingPermission("session-a")

  assert.equal(state.isSessionWaiting("session-a"), false)
})

test("clearSinglePendingQuestion is a no-op when multiple questions are pending", () => {
  const state = createSessionState()

  state.markQuestionPending("session-a", "question-1")
  state.markQuestionPending("session-a", "question-2")

  state.clearSinglePendingQuestion("session-a")

  assert.equal(state.isSessionWaiting("session-a"), true)
})

test("clearPermissionPendingStrict does not fall back to another session owner", () => {
  const state = createSessionState()

  state.markPermissionPending("session-a", "perm-1")

  state.clearPermissionPendingStrict("session-b", "perm-1")

  assert.equal(state.isSessionWaiting("session-a"), true)
  assert.equal(state.isSessionWaiting("session-b"), false)
})

test("clearAll removes pending state for every session", () => {
  const state = createSessionState()

  state.markPermissionPending("session-a", "perm-1")
  state.markQuestionPending("session-b", "question-1")

  state.clearAll()

  assert.equal(state.isSessionWaiting("session-a"), false)
  assert.equal(state.isSessionWaiting("session-b"), false)
})
