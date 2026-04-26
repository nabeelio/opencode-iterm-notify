import assert from "node:assert/strict"
import test from "node:test"

import { createPluginRuntime } from "../src/plugin.js"
import { loadRuntimeNotificationProfiles } from "../src/runtime-notification-profiles.js"
import type { NotifyOpts, ResolvedNotificationProfiles, SessionRecord } from "../src/types.js"

function createNotifierSpy() {
  const notifications: NotifyOpts[] = []
  let bounceCount = 0

  return {
    notifications,
    get bounceCount() {
      return bounceCount
    },
    notifier: {
      notify(opts: NotifyOpts) {
        notifications.push(opts)
      },
      bounceIterm() {
        bounceCount += 1
      },
    },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

test("permission notifications use injected profile settings", async () => {
  const spy = createNotifierSpy()
  const notificationProfiles: ResolvedNotificationProfiles = {
    done: { timeoutSeconds: 8, soundEnabled: true, sound: "Glass" },
    error: { timeoutSeconds: 30, soundEnabled: true, sound: "Basso" },
    permission: { timeoutSeconds: 42, soundEnabled: false, sound: "Funk" },
    question: { timeoutSeconds: 600, soundEnabled: true, sound: "Hero" },
  }
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: null }),
    notificationProfiles,
  })

  await runtime.handleEvent({
    type: "permission.asked",
    properties: { sessionID: "session-a", requestID: "perm-1", title: "Run tool" },
  })

  assert.deepEqual(spy.notifications.at(0), {
    title: "Alpha",
    subtitle: "Needs permission",
    message: "Run tool",
    group: "opencode-permission",
    timeout: 42,
  })
})

test("runtime profile loading falls back to defaults when config load throws", async () => {
  const defaults: ResolvedNotificationProfiles = {
    done: { timeoutSeconds: 8, soundEnabled: true, sound: "Glass" },
    error: { timeoutSeconds: 30, soundEnabled: true, sound: "Basso" },
    permission: { timeoutSeconds: 600, soundEnabled: true, sound: "Funk" },
    question: { timeoutSeconds: 600, soundEnabled: true, sound: "Hero" },
  }
  const error = new Error("parser load failed")

  const profiles = await loadRuntimeNotificationProfiles({
    getDefaultNotificationProfiles: () => defaults,
    loadNotificationProfiles: async () => {
      throw error
    },
  })

  assert.deepEqual(profiles, defaults)
})

test("does not emit Done when session lookup fails", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => null,
  })

  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.equal(spy.notifications.length, 0)
  assert.equal(spy.bounceCount, 0)
})

test("does not emit Done when session parentage is unknown", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha" }),
  })

  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.equal(spy.notifications.length, 0)
  assert.equal(spy.bounceCount, 0)
})

test("does not emit Done when session parent id is blank", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: "   " }),
  })

  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.equal(spy.notifications.length, 0)
  assert.equal(spy.bounceCount, 0)
})

test("re-checks waiting state after async idle lookup", async () => {
  const spy = createNotifierSpy()
  const lookup = deferred<SessionRecord | null>()
  let fetchCount = 0
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => {
      fetchCount += 1
      if (fetchCount === 1) {
        return lookup.promise
      }

      return { title: "Alpha", parentID: null }
    },
  })

  const idle = runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  await runtime.handleEvent({
    type: "permission.asked",
    properties: {
      sessionID: "session-a",
      requestID: "perm-1",
      title: "Run tool",
    },
  })

  lookup.resolve({ title: "Alpha", parentID: null })
  await idle

  assert.equal(
    spy.notifications.some((notification) => notification.subtitle === "Done"),
    false,
  )
  assert.equal(spy.notifications.at(0)?.subtitle, "Needs permission")
})

test("session errors only clear the matching session", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async (sessionID) => ({
      title: sessionID === "session-a" ? "Alpha" : "Beta",
      parentID: null,
    }),
  })

  await runtime.handleEvent({
    type: "permission.asked",
    properties: { sessionID: "session-a", requestID: "perm-1", title: "Alpha command" },
  })
  await runtime.handleEvent({
    type: "permission.asked",
    properties: { sessionID: "session-b", requestID: "perm-2", title: "Beta command" },
  })
  await runtime.handleEvent({
    type: "session.error",
    properties: { sessionID: "session-a", message: "boom" },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-b", status: { type: "idle" } },
  })

  assert.equal(
    spy.notifications.some((notification) => notification.subtitle === "Done"),
    false,
  )
})

test("session errors keep the cached title when lookup fails", async () => {
  const spy = createNotifierSpy()
  let fetchCount = 0
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => {
      fetchCount += 1
      if (fetchCount === 1) {
        return { title: "Alpha", parentID: null }
      }

      return null
    },
  })

  await runtime.handleEvent({
    type: "permission.asked",
    properties: { sessionID: "session-a", requestID: "perm-1", title: "Run tool" },
  })
  await runtime.handleEvent({
    type: "session.error",
    properties: { sessionID: "session-a", message: "boom" },
  })

  assert.equal(spy.notifications.at(1)?.subtitle, "Error")
  assert.equal(spy.notifications.at(1)?.title, "Alpha")
})

test("later notifications prefer a fresh session title over the cached one", async () => {
  const spy = createNotifierSpy()
  let fetchCount = 0
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => {
      fetchCount += 1

      if (fetchCount === 1) {
        return { title: "Old title", parentID: null }
      }

      return { title: "New title", parentID: null }
    },
  })

  await runtime.handleEvent({
    type: "permission.asked",
    properties: { sessionID: "session-a", requestID: "perm-1", title: "Run tool" },
  })
  await runtime.handleEvent({
    type: "question.asked",
    properties: {
      sessionID: "session-a",
      requestID: "question-1",
      questions: [{ header: "Need input" }],
    },
  })

  assert.equal(spy.notifications.at(0)?.title, "Old title")
  assert.equal(spy.notifications.at(1)?.title, "New title")
})

test("session errors without a session id clear stale waiting state and idle latches", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: null }),
  })

  await runtime.handleEvent({
    type: "permission.asked",
    properties: { sessionID: "session-a", requestID: "perm-1", title: "Run tool" },
  })
  await runtime.handleEvent({
    type: "session.error",
    properties: { message: "boom" },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Needs permission", "Error", "Done"],
  )
})

test("actionable permission asks without request ids suppress Done until the session replies", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: null }),
  })

  await runtime.handleEvent({
    type: "permission.asked",
    properties: { sessionID: "session-a", title: "Run tool" },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Needs permission"],
  )

  await runtime.handleEvent({
    type: "permission.replied",
    properties: { sessionID: "session-a" },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Needs permission", "Done"],
  )
})

test("permission ask paths without a human-facing payload stay silent and suppress Done", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: null }),
  })

  await runtime.handleEvent({
    type: "permission.asked",
    properties: { sessionID: "session-a", requestID: "perm-1" },
  })
  await runtime.handleEvent({
    type: "permission.updated",
    properties: { sessionID: "session-a", requestID: "perm-2" },
  })
  await runtime.handlePermissionAsk({
    sessionID: "session-a",
    requestID: "perm-3",
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    [],
  )
})

test("permission replied without request id clears the only pending permission", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: null }),
  })

  await runtime.handleEvent({
    type: "permission.asked",
    properties: { sessionID: "session-a", requestID: "perm-1", title: "Run tool" },
  })
  await runtime.handleEvent({
    type: "permission.replied",
    properties: { sessionID: "session-a" },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Needs permission", "Done"],
  )
})

test("permission replied with provided wrong session id does not clear another session", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async (sessionID) => ({
      title: sessionID === "session-a" ? "Alpha" : "Beta",
      parentID: null,
    }),
  })

  await runtime.handleEvent({
    type: "permission.asked",
    properties: { sessionID: "session-a", requestID: "perm-1", title: "Run tool" },
  })
  await runtime.handleEvent({
    type: "permission.replied",
    properties: { sessionID: "session-b", requestID: "perm-1" },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Needs permission"],
  )
})

test("permission replied with malformed request id does not clear the session fallback", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: null }),
  })

  await runtime.handleEvent({
    type: "permission.asked",
    properties: { sessionID: "session-a", requestID: "perm-1", title: "Run tool" },
  })
  await runtime.handleEvent({
    type: "permission.replied",
    properties: { sessionID: "session-a", requestID: "   " },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Needs permission"],
  )
})

test("permission replied with blank session id is ignored", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: null }),
  })

  await runtime.handleEvent({
    type: "permission.asked",
    properties: { sessionID: "session-a", requestID: "perm-1", title: "Run tool" },
  })
  await runtime.handleEvent({
    type: "permission.replied",
    properties: { sessionID: "   ", requestID: "perm-1" },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Needs permission"],
  )
})

test("missing question ids still notify and suppress Done until the session replies", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: null }),
  })

  await runtime.handleEvent({
    type: "question.asked",
    properties: {
      sessionID: "session-a",
      questions: [{ header: "Need input" }],
    },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Has a question"],
  )

  await runtime.handleEvent({
    type: "question.replied",
    properties: { sessionID: "session-a" },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Has a question", "Done"],
  )
})

test("headerless question asks suppress Done until the session rejects them", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: null }),
  })

  await runtime.handleEvent({
    type: "question.asked",
    properties: { sessionID: "session-a", questions: [{}] },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.equal(spy.notifications.length, 0)

  await runtime.handleEvent({
    type: "question.rejected",
    properties: { sessionID: "session-a" },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Done"],
  )
})

test("question replied without request id clears the only pending question", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: null }),
  })

  await runtime.handleEvent({
    type: "question.asked",
    properties: {
      sessionID: "session-a",
      requestID: "question-1",
      questions: [{ header: "Need input" }],
    },
  })
  await runtime.handleEvent({
    type: "question.replied",
    properties: { sessionID: "session-a" },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Has a question", "Done"],
  )
})

test("question replied with provided wrong session id does not clear another session", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async (sessionID) => ({
      title: sessionID === "session-a" ? "Alpha" : "Beta",
      parentID: null,
    }),
  })

  await runtime.handleEvent({
    type: "question.asked",
    properties: {
      sessionID: "session-a",
      requestID: "question-1",
      questions: [{ header: "Need input" }],
    },
  })
  await runtime.handleEvent({
    type: "question.replied",
    properties: { sessionID: "session-b", requestID: "question-1" },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Has a question"],
  )
})

test("question rejected with malformed request id does not clear the session fallback", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: null }),
  })

  await runtime.handleEvent({
    type: "question.asked",
    properties: {
      sessionID: "session-a",
      requestID: "question-1",
      questions: [{ header: "Need input" }],
    },
  })
  await runtime.handleEvent({
    type: "question.rejected",
    properties: { sessionID: "session-a", requestID: "   " },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Has a question"],
  )
})

test("question rejected without request id clears the only pending question", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: null }),
  })

  await runtime.handleEvent({
    type: "question.asked",
    properties: {
      sessionID: "session-a",
      requestID: "question-1",
      questions: [{ header: "Need input" }],
    },
  })
  await runtime.handleEvent({
    type: "question.rejected",
    properties: { sessionID: "session-a" },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Has a question", "Done"],
  )
})

test("question asks use the first non-empty header in the array", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: null }),
  })

  await runtime.handleEvent({
    type: "question.asked",
    properties: {
      sessionID: "session-a",
      requestID: "question-1",
      questions: [{}, { header: "   " }, null, { header: "Need input" }],
    },
  })

  assert.equal(spy.notifications.at(0)?.subtitle, "Has a question")
  assert.equal(spy.notifications.at(0)?.message, "Need input")
})

test("malformed events are ignored without crashing the runtime", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => {
      throw new Error("unexpected session lookup")
    },
  })

  const malformedEvents: unknown[] = [
    null,
    {},
    { type: "session.status" },
    { type: "session.status", properties: {} },
    { type: "session.status", properties: { sessionID: "session-a", status: {} } },
    { type: "session.status", properties: { sessionID: "   ", status: { type: "idle" } } },
    { type: "session.error", properties: null },
    { type: "session.error", properties: {} },
    { type: "session.error", properties: { sessionID: 123, message: true, error: [] } },
    { type: "session.error", properties: { sessionID: "   ", message: "   ", error: "   " } },
    { type: "permission.asked" },
    {
      type: "permission.asked",
      properties: {
        sessionID: "   ",
        requestID: "   ",
        title: "   ",
        permission: "   ",
      },
    },
    { type: "question.asked", properties: { questions: "bad-shape" } },
    {
      type: "question.asked",
      properties: {
        sessionID: "   ",
        requestID: "   ",
        questions: [{ header: "   " }],
      },
    },
  ]

  for (const event of malformedEvents) {
    await assert.doesNotReject(() => runtime.handleEvent(event as never))
  }

  assert.equal(spy.notifications.length, 0)
  assert.equal(spy.bounceCount, 0)
})

test("repeated idle delivery only notifies once per idle stretch", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: null }),
  })

  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "busy" } },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Done", "Done"],
  )
})

test("repeated idle for a known child session only fetches once until reset", async () => {
  const spy = createNotifierSpy()
  let fetchCount = 0
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => {
      fetchCount += 1
      return { title: "Child", parentID: "parent-1" }
    },
  })

  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.equal(fetchCount, 1)
  assert.equal(spy.notifications.length, 0)

  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "busy" } },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.equal(fetchCount, 2)
  assert.equal(spy.notifications.length, 0)
})

test("actionable new work resets the done latch for a later idle", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: null }),
  })

  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })
  await runtime.handleEvent({
    type: "permission.asked",
    properties: { sessionID: "session-a", requestID: "perm-1", title: "Run tool" },
  })
  await runtime.handleEvent({
    type: "permission.replied",
    properties: { sessionID: "session-a", requestID: "perm-1" },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Done", "Needs permission", "Done"],
  )
})

test("idle can notify later after an earlier lookup-failed idle was skipped", async () => {
  const spy = createNotifierSpy()
  let fetchCount = 0
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => {
      fetchCount += 1
      if (fetchCount === 1) {
        return null
      }

      return { title: "Alpha", parentID: null }
    },
  })

  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })
  await runtime.handleEvent({
    type: "session.status",
    properties: { sessionID: "session-a", status: { type: "idle" } },
  })

  assert.deepEqual(
    spy.notifications.map((notification) => notification.subtitle),
    ["Done"],
  )
})

test("events without session identity do not borrow another session title", async () => {
  const spy = createNotifierSpy()
  const runtime = createPluginRuntime({
    notifier: spy.notifier,
    fetchSession: async () => ({ title: "Alpha", parentID: null }),
  })

  await runtime.handleEvent({
    type: "permission.asked",
    properties: { sessionID: "session-a", requestID: "perm-1", title: "Alpha command" },
  })
  await runtime.handleEvent({
    type: "question.asked",
    properties: {
      requestID: "question-1",
      questions: [{ header: "Need input" }],
    },
  })

  assert.equal(spy.notifications.at(0)?.title, "Alpha")
  assert.equal(spy.notifications.at(1)?.title, "opencode")
})
