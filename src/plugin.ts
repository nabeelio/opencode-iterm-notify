import { getDefaultNotificationProfiles } from "./config.js"
import { createSessionState } from "./state.js"
import {
  getPermissionRequestID,
  getQuestionRequestID,
  truncateTitle,
  type NotifyOpts,
  type PermissionAskInput,
  type PluginRuntimeDeps,
  type ResolvedNotificationProfile,
  type SessionRecord,
} from "./types.js"

const DEFAULT_TITLE = "opencode"

interface NormalizedSessionStatusEvent {
  sessionID: string
  statusType: "busy" | "idle"
}

interface NormalizedSessionErrorEvent {
  sessionID?: string
  message?: string
  error?: string
}

interface NormalizedQuestionEvent {
  id?: string
  requestID?: string
  sessionID?: string
  questions?: Array<{ header?: string }>
}

interface IdleSessionState {
  phase: "pending" | "notified" | "child"
  token: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function readNormalizedString(value: unknown): string | undefined {
  const raw = readString(value)
  if (raw === undefined) return undefined

  const trimmed = raw.trim()
  return trimmed === "" ? undefined : trimmed
}

function getEventType(event: unknown): string | undefined {
  return isRecord(event) ? readNormalizedString(event.type) : undefined
}

function getProperties(event: unknown): Record<string, unknown> | undefined {
  if (!isRecord(event)) return undefined

  return isRecord(event.properties) ? event.properties : undefined
}

function hasOwnField(properties: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(properties, key)
}

function hasPermissionLifecycleField(properties: Record<string, unknown>): boolean {
  return (
    hasOwnField(properties, "id") ||
    hasOwnField(properties, "requestID") ||
    hasOwnField(properties, "permissionID")
  )
}

function hasQuestionLifecycleField(properties: Record<string, unknown>): boolean {
  return hasOwnField(properties, "id") || hasOwnField(properties, "requestID")
}

function normalizeSessionStatusEvent(
  event: unknown,
): NormalizedSessionStatusEvent | null {
  const properties = getProperties(event)
  if (!properties) return null

  const sessionID = readNormalizedString(properties.sessionID)
  const status = isRecord(properties.status)
    ? readNormalizedString(properties.status.type)
    : undefined

  if (!sessionID) return null
  if (status !== "busy" && status !== "idle") return null

  return { sessionID, statusType: status }
}

function normalizeSessionErrorEvent(
  event: unknown,
): NormalizedSessionErrorEvent | null {
  const properties = getProperties(event)
  if (!properties) return null

  const normalized = {
    sessionID: readNormalizedString(properties.sessionID),
    message: readNormalizedString(properties.message),
    error: readNormalizedString(properties.error),
  }

  if (
    normalized.sessionID === undefined &&
    normalized.message === undefined &&
    normalized.error === undefined
  ) {
    return null
  }

  return normalized
}

function normalizePermissionInput(
  input: unknown,
): PermissionAskInput | null {
  if (!isRecord(input)) return null

  const normalized = {
    id: readNormalizedString(input.id),
    requestID: readNormalizedString(input.requestID),
    permissionID: readNormalizedString(input.permissionID),
    sessionID: readNormalizedString(input.sessionID),
    title: readNormalizedString(input.title),
    permission: readNormalizedString(input.permission),
  }

  if (
    normalized.id === undefined &&
    normalized.requestID === undefined &&
    normalized.permissionID === undefined &&
    normalized.sessionID === undefined &&
    normalized.title === undefined &&
    normalized.permission === undefined
  ) {
    return null
  }

  return normalized
}

function normalizeQuestionEvent(event: unknown): NormalizedQuestionEvent | null {
  const properties = getProperties(event)
  if (!properties) return null

  let header: string | undefined
  if (Array.isArray(properties.questions)) {
    for (const question of properties.questions) {
      if (!isRecord(question)) continue

      header = readNormalizedString(question.header)
      if (header !== undefined) break
    }
  }

  const normalized = {
    id: readNormalizedString(properties.id),
    requestID: readNormalizedString(properties.requestID),
    sessionID: readNormalizedString(properties.sessionID),
    questions: header === undefined ? undefined : [{ header }],
  }

  if (
    normalized.id === undefined &&
    normalized.requestID === undefined &&
    normalized.sessionID === undefined &&
    normalized.questions === undefined
  ) {
    return null
  }

  return normalized
}

function formatTitle(title?: string): string {
  return truncateTitle(title) ?? DEFAULT_TITLE
}

function hasPermissionMessage(input: PermissionAskInput): boolean {
  return input.title !== undefined || input.permission !== undefined
}

function hasQuestionHeader(event: NormalizedQuestionEvent): boolean {
  return event.questions?.[0]?.header !== undefined
}

function withNotificationProfile(
  profile: ResolvedNotificationProfile,
  notification: Omit<NotifyOpts, "sound" | "timeout">,
): NotifyOpts {
  return !profile.soundEnabled || profile.sound === undefined
    ? { ...notification, timeout: profile.timeoutSeconds }
    : {
        ...notification,
        sound: profile.sound,
        timeout: profile.timeoutSeconds,
      }
}

export function createPluginRuntime({
  fetchSession,
  notifier,
  notificationProfiles,
}: PluginRuntimeDeps) {
  const profiles = notificationProfiles ?? getDefaultNotificationProfiles()
  const state = createSessionState()
  const idleStateBySession = new Map<string, IdleSessionState>()
  let nextIdleToken = 0

  const rememberSession = (sessionID: string | undefined, session: SessionRecord): void => {
    state.rememberTitle(sessionID, session.title)
  }

  const clearIdleState = (sessionID?: string): void => {
    if (!sessionID) return

    idleStateBySession.delete(sessionID)
  }

  const clearAllIdleState = (): void => {
    idleStateBySession.clear()
  }

  const markWaiting = (
    sessionID: string | undefined,
    requestID: string | undefined,
    markTracked: (sessionID?: string, requestID?: string) => { duplicate: boolean },
  ): { duplicate: boolean } => {
    if (!sessionID) return { duplicate: false }

    markSessionActive(sessionID)

    if (requestID === undefined) {
      state.markAnonymousPending(sessionID)
      return { duplicate: false }
    }

    return markTracked(sessionID, requestID)
  }

  const markSessionActive = (sessionID?: string): void => {
    clearIdleState(sessionID)
  }

  const loadSession = async (
    sessionID?: string,
  ): Promise<SessionRecord | null> => {
    if (!sessionID) return null

    const session = await fetchSession(sessionID)
    if (session) {
      rememberSession(sessionID, session)
    }

    return session
  }

  const titleFor = async (sessionID?: string): Promise<string> => {
    if (!sessionID) {
      return formatTitle(undefined)
    }

    const session = await loadSession(sessionID)
    const freshTitle = truncateTitle(session?.title)
    if (freshTitle !== undefined) {
      return freshTitle
    }

    return formatTitle(state.titleFor(sessionID))
  }

  const notifyPermission = async (
    input: PermissionAskInput,
    duplicate: boolean,
  ): Promise<void> => {
    if (duplicate) return

    notifier.notify(
      withNotificationProfile(profiles.permission, {
        title: await titleFor(input.sessionID),
        subtitle: "Needs permission",
        message: input.title ?? input.permission ?? "command",
        group: "opencode-permission",
      }),
    )
    notifier.bounceIterm()
  }

  const notifyQuestion = async (
    event: NormalizedQuestionEvent,
    duplicate: boolean,
  ): Promise<void> => {
    if (duplicate) return

    notifier.notify(
      withNotificationProfile(profiles.question, {
        title: await titleFor(event.sessionID),
        subtitle: "Has a question",
        message: event.questions?.[0]?.header ?? "Question",
        group: "opencode-question",
      }),
    )
    notifier.bounceIterm()
  }

  return {
    async handleEvent(event: unknown): Promise<void> {
      const eventType = getEventType(event)

      if (eventType === "session.status") {
        const sessionEvent = normalizeSessionStatusEvent(event)
        if (!sessionEvent) return

        if (sessionEvent.statusType === "busy") {
          clearIdleState(sessionEvent.sessionID)
          state.clearAnonymousPending(sessionEvent.sessionID)
          return
        }

        const existingIdleState = idleStateBySession.get(sessionEvent.sessionID)
        if (existingIdleState) return

        if (state.isSessionWaiting(sessionEvent.sessionID)) return

        const token = ++nextIdleToken
        idleStateBySession.set(sessionEvent.sessionID, {
          phase: "pending",
          token,
        })

        const session = await loadSession(sessionEvent.sessionID)
        const currentIdleState = idleStateBySession.get(sessionEvent.sessionID)
        if (
          !currentIdleState ||
          currentIdleState.phase !== "pending" ||
          currentIdleState.token !== token
        ) {
          return
        }

        if (
          !session ||
          state.isSessionWaiting(sessionEvent.sessionID)
        ) {
          idleStateBySession.delete(sessionEvent.sessionID)
          return
        }

        if (session.parentID !== null) {
          if (session.parentID === undefined) {
            idleStateBySession.delete(sessionEvent.sessionID)
            return
          }

          idleStateBySession.set(sessionEvent.sessionID, {
            phase: "child",
            token,
          })
          return
        }

        notifier.notify(
          withNotificationProfile(profiles.done, {
            title: formatTitle(session.title ?? state.titleFor(sessionEvent.sessionID)),
            subtitle: "Done",
            message: "Task complete",
            group: "opencode-done",
          }),
        )
        notifier.bounceIterm()
        idleStateBySession.set(sessionEvent.sessionID, {
          phase: "notified",
          token,
        })
        return
      }

      if (eventType === "session.error") {
        const sessionEvent = normalizeSessionErrorEvent(event)
        if (!sessionEvent) return

        const title = await titleFor(sessionEvent.sessionID)

        if (sessionEvent.sessionID === undefined) {
          clearAllIdleState()
          state.clearAll()
        } else {
          clearIdleState(sessionEvent.sessionID)
          state.clearSession(sessionEvent.sessionID)
        }

        notifier.notify(
          withNotificationProfile(profiles.error, {
            title,
            subtitle: "Error",
            message: sessionEvent.message ?? sessionEvent.error ?? "Session error",
            group: "opencode-error",
          }),
        )
        notifier.bounceIterm()
        return
      }

      if (eventType === "permission.asked" || eventType === "permission.updated") {
        const permissionEvent = normalizePermissionInput(getProperties(event))
        if (!permissionEvent) return

        const requestID = getPermissionRequestID(permissionEvent)
        const tracking = markWaiting(
          permissionEvent.sessionID,
          requestID,
          state.markPermissionPending,
        )

        if (!hasPermissionMessage(permissionEvent)) return

        await notifyPermission(permissionEvent, tracking.duplicate)
        return
      }

      if (eventType === "permission.replied") {
        const properties = getProperties(event)
        if (!properties) return

        const permissionEvent = normalizePermissionInput(properties)
        const requestID = permissionEvent
          ? getPermissionRequestID(permissionEvent)
          : undefined
        const sessionID = permissionEvent?.sessionID
        const sessionIDProvided = hasOwnField(properties, "sessionID")
        const lifecycleIDProvided = hasPermissionLifecycleField(properties)

        if (sessionIDProvided && sessionID !== undefined) {
          state.clearAnonymousPending(sessionID)
        }

        if (requestID !== undefined) {
          if (!sessionIDProvided) {
            state.clearPermissionPending(undefined, requestID)
            return
          }
          if (sessionID === undefined) return

          state.clearPermissionPendingStrict(sessionID, requestID)
          return
        }

        if (!lifecycleIDProvided && sessionIDProvided && sessionID !== undefined) {
          state.clearSinglePendingPermission(sessionID)
        }

        return
      }

      if (eventType === "question.asked") {
        const questionEvent = normalizeQuestionEvent(event)
        if (!questionEvent) return

        const tracking = markWaiting(
          questionEvent.sessionID,
          getQuestionRequestID(questionEvent),
          state.markQuestionPending,
        )

        if (!hasQuestionHeader(questionEvent)) return

        await notifyQuestion(questionEvent, tracking.duplicate)
        return
      }

      if (eventType === "question.replied" || eventType === "question.rejected") {
        const properties = getProperties(event)
        if (!properties) return

        const questionEvent = normalizeQuestionEvent(event)
        const requestID = questionEvent
          ? getQuestionRequestID(questionEvent)
          : undefined
        const sessionID = questionEvent?.sessionID
        const sessionIDProvided = hasOwnField(properties, "sessionID")
        const lifecycleIDProvided = hasQuestionLifecycleField(properties)

        if (sessionIDProvided && sessionID !== undefined) {
          state.clearAnonymousPending(sessionID)
        }

        if (requestID !== undefined) {
          if (!sessionIDProvided) {
            state.clearQuestionPending(undefined, requestID)
            return
          }
          if (sessionID === undefined) return

          state.clearQuestionPendingStrict(sessionID, requestID)
          return
        }

        if (!lifecycleIDProvided && sessionIDProvided && sessionID !== undefined) {
          state.clearSinglePendingQuestion(sessionID)
        }

        return
      }
    },

    async handlePermissionAsk(input: unknown): Promise<void> {
      const permissionInput = normalizePermissionInput(input)
      if (!permissionInput) return

      const tracking = markWaiting(
        permissionInput.sessionID,
        getPermissionRequestID(permissionInput),
        state.markPermissionPending,
      )

      if (!hasPermissionMessage(permissionInput)) return

      await notifyPermission(permissionInput, tracking.duplicate)
    },
  }
}
