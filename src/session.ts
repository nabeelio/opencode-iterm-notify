import type { OpencodeClient, SessionRecord } from "./types.js"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function normalizeString(value: string): string | undefined {
  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

export async function fetchSessionRecord(
  client: OpencodeClient,
  sessionID: string,
): Promise<SessionRecord | null> {
  try {
    const response = await client.session.get({ path: { id: sessionID } })
    const data = response.data

    if (!isRecord(data)) return null

    const hasTitle = Object.prototype.hasOwnProperty.call(data, "title")
    const hasParentID = Object.prototype.hasOwnProperty.call(data, "parentID")

    if (!hasTitle && !hasParentID) return null

    if (hasTitle && typeof data.title !== "string") return null
    if (
      hasParentID &&
      data.parentID !== null &&
      typeof data.parentID !== "string"
    ) {
      return null
    }

    const title = hasTitle ? normalizeString(data.title as string) : undefined
    const record: SessionRecord = {}

    if (title !== undefined) {
      record.title = title
    }

    if (hasParentID) {
      const normalizedParentID =
        data.parentID === null
          ? null
          : normalizeString(data.parentID as string)

      if (normalizedParentID !== undefined) {
        record.parentID = normalizedParentID
      }
    }

    return record
  } catch {
    return null
  }
}
