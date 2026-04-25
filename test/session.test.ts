import assert from "node:assert/strict"
import test from "node:test"

import { fetchSessionRecord } from "../src/session.js"
import type { OpencodeClient } from "../src/types.js"

function createClient(data: unknown): OpencodeClient {
  return {
    session: {
      get: async () => ({ data }) as never,
    },
  }
}

test("returns null for malformed truthy session payloads", async () => {
  assert.equal(await fetchSessionRecord(createClient(true), "session-a"), null)
  assert.equal(await fetchSessionRecord(createClient({}), "session-a"), null)
  assert.equal(
    await fetchSessionRecord(
      createClient({ title: 123, parentID: { invalid: true } }),
      "session-a",
    ),
    null,
  )
})

test("treats blank parent ids as unknown", async () => {
  const record = await fetchSessionRecord(
    createClient({ title: "Alpha", parentID: "   " }),
    "session-a",
  )

  assert.deepEqual(record, { title: "Alpha" })
})

test("preserves omitted parent ids as unknown", async () => {
  const record = await fetchSessionRecord(
    createClient({ title: "Alpha" }),
    "session-a",
  )

  assert.deepEqual(record, { title: "Alpha" })
})
