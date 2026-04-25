export interface SessionData {
  title?: string
  parentID?: string | null
}

export interface SessionResponse {
  data?: SessionData | null
}

export interface SessionRecord {
  title?: string
  parentID?: string | null
}

export interface OpencodeClient {
  session: {
    get: (args: { path: { id: string } }) => Promise<SessionResponse>
  }
}

export interface PluginContext {
  client: OpencodeClient
}

export interface NotifyOpts {
  title?: string
  subtitle?: string
  message?: string
  sound?: string
  group?: string
  timeout?: number
}

export interface SessionStatusEvent {
  type: "session.status"
  properties: { sessionID: string; status: { type: "busy" | "idle" } }
}

export interface SessionErrorEvent {
  type: "session.error"
  properties: { sessionID?: string; message?: string; error?: string }
}

export interface PermissionEvent {
  type: "permission.asked" | "permission.updated" | "permission.replied"
  properties: {
    id?: string
    requestID?: string
    permissionID?: string
    sessionID?: string
    title?: string
    permission?: string
  }
}

export interface QuestionEvent {
  type: "question.asked" | "question.replied" | "question.rejected"
  properties: {
    id?: string
    requestID?: string
    sessionID?: string
    questions?: Array<{ header?: string }>
  }
}

export type OpencodeEvent =
  | SessionStatusEvent
  | SessionErrorEvent
  | PermissionEvent
  | QuestionEvent
  | { type: string; properties: Record<string, unknown> }

export interface PermissionAskInput {
  id?: string
  requestID?: string
  permissionID?: string
  sessionID?: string
  title?: string
  permission?: string
}

export interface Notifier {
  notify(opts: NotifyOpts): void
  bounceIterm(): void
}

export interface PluginRuntimeDeps {
  fetchSession(sessionID: string): Promise<SessionRecord | null>
  notifier: Notifier
}

function normalizeRequestID(value?: string): string | undefined {
  if (typeof value !== "string") return undefined

  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

export function getPermissionRequestID(
  source?: PermissionEvent["properties"] | PermissionAskInput,
): string | undefined {
  if (!source) return undefined

  return normalizeRequestID(source.id ?? source.requestID ?? source.permissionID)
}

export function getQuestionRequestID(
  source?: QuestionEvent["properties"],
): string | undefined {
  if (!source) return undefined

  return normalizeRequestID(source.id ?? source.requestID)
}

export function truncateTitle(
  value: string | null | undefined,
  max = 60,
): string | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined
  if (value.length <= max) return value

  return value.slice(0, max - 1) + "…"
}
