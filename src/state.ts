export interface TrackResult {
  tracked: boolean
  duplicate: boolean
}

interface SessionBuckets {
  anonymous: boolean
  permissions: Set<string>
  questions: Set<string>
}

type BucketKind = "permissions" | "questions"

function normalizeID(value?: string): string | undefined {
  if (typeof value !== "string") return undefined

  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

export function createSessionState() {
  const pendingBySession = new Map<string, SessionBuckets>()
  const requestIndex = {
    permissions: new Map<string, Set<string>>(),
    questions: new Map<string, Set<string>>(),
  }
  const titlesBySession = new Map<string, string>()

  const ensureBuckets = (sessionID: string): SessionBuckets => {
    let buckets = pendingBySession.get(sessionID)
    if (!buckets) {
      buckets = {
        anonymous: false,
        permissions: new Set<string>(),
        questions: new Set<string>(),
      }
      pendingBySession.set(sessionID, buckets)
    }

    return buckets
  }

  const clearEmptySession = (sessionID: string): void => {
    const buckets = pendingBySession.get(sessionID)
    if (!buckets) return
    if (buckets.anonymous || buckets.permissions.size > 0 || buckets.questions.size > 0) {
      return
    }
    pendingBySession.delete(sessionID)
  }

  const addRequestIndex = (
    sessionID: string,
    requestID: string,
    key: BucketKind,
  ): void => {
    let sessions = requestIndex[key].get(requestID)
    if (!sessions) {
      sessions = new Set<string>()
      requestIndex[key].set(requestID, sessions)
    }

    sessions.add(sessionID)
  }

  const removeRequestIndex = (
    sessionID: string,
    requestID: string,
    key: BucketKind,
  ): void => {
    const sessions = requestIndex[key].get(requestID)
    if (!sessions) return

    sessions.delete(sessionID)
    if (sessions.size === 0) {
      requestIndex[key].delete(requestID)
    }
  }

  const uniqueOwningSession = (
    requestID: string,
    key: BucketKind,
  ): string | undefined => {
    const sessions = requestIndex[key].get(requestID)
    if (!sessions || sessions.size !== 1) return undefined

    return sessions.values().next().value
  }

  const markPending = (
    sessionID: string | undefined,
    requestID: string | undefined,
    key: BucketKind,
  ): TrackResult => {
    const normalizedSessionID = normalizeID(sessionID)
    const normalizedRequestID = normalizeID(requestID)

    if (!normalizedSessionID || !normalizedRequestID) {
      return { tracked: false, duplicate: false }
    }

    const bucket = ensureBuckets(normalizedSessionID)[key]
    const duplicate = bucket.has(normalizedRequestID)
    bucket.add(normalizedRequestID)
    addRequestIndex(normalizedSessionID, normalizedRequestID, key)

    return { tracked: true, duplicate }
  }

  const clearPending = (
    sessionID: string | undefined,
    requestID: string | undefined,
    key: BucketKind,
  ): void => {
    const normalizedSessionID = normalizeID(sessionID)
    const normalizedRequestID = normalizeID(requestID)

    if (!normalizedRequestID) return

    const requestedBuckets = normalizedSessionID
      ? pendingBySession.get(normalizedSessionID)
      : undefined
    const owningSessionID = requestedBuckets?.[key].has(normalizedRequestID)
      ? normalizedSessionID
      : uniqueOwningSession(normalizedRequestID, key)

    if (!owningSessionID) return

    const buckets = pendingBySession.get(owningSessionID)
    if (!buckets || !buckets[key].has(normalizedRequestID)) return

    buckets[key].delete(normalizedRequestID)
    removeRequestIndex(owningSessionID, normalizedRequestID, key)
    clearEmptySession(owningSessionID)
  }

  const clearPendingStrict = (
    sessionID: string | undefined,
    requestID: string | undefined,
    key: BucketKind,
  ): void => {
    const normalizedSessionID = normalizeID(sessionID)
    const normalizedRequestID = normalizeID(requestID)

    if (!normalizedSessionID || !normalizedRequestID) return

    const buckets = pendingBySession.get(normalizedSessionID)
    if (!buckets || !buckets[key].has(normalizedRequestID)) return

    buckets[key].delete(normalizedRequestID)
    removeRequestIndex(normalizedSessionID, normalizedRequestID, key)
    clearEmptySession(normalizedSessionID)
  }

  const clearSinglePending = (
    sessionID: string | undefined,
    key: BucketKind,
  ): void => {
    const normalizedSessionID = normalizeID(sessionID)
    if (!normalizedSessionID) return

    const buckets = pendingBySession.get(normalizedSessionID)
    const bucket = buckets?.[key]
    if (!bucket || bucket.size !== 1) return

    const requestID = bucket.values().next().value
    if (!requestID) return

    bucket.delete(requestID)
    removeRequestIndex(normalizedSessionID, requestID, key)
    clearEmptySession(normalizedSessionID)
  }

  const markAnonymousPending = (sessionID: string | undefined): void => {
    const normalizedSessionID = normalizeID(sessionID)
    if (!normalizedSessionID) return

    ensureBuckets(normalizedSessionID).anonymous = true
  }

  const clearAnonymousPending = (sessionID: string | undefined): void => {
    const normalizedSessionID = normalizeID(sessionID)
    if (!normalizedSessionID) return

    const buckets = pendingBySession.get(normalizedSessionID)
    if (!buckets) return

    buckets.anonymous = false
    clearEmptySession(normalizedSessionID)
  }

  return {
    markPermissionPending(
      sessionID?: string,
      requestID?: string,
    ): TrackResult {
      return markPending(sessionID, requestID, "permissions")
    },

    clearPermissionPending(sessionID?: string, requestID?: string): void {
      clearPending(sessionID, requestID, "permissions")
    },

    clearPermissionPendingStrict(sessionID?: string, requestID?: string): void {
      clearPendingStrict(sessionID, requestID, "permissions")
    },

    clearSinglePendingPermission(sessionID?: string): void {
      clearSinglePending(sessionID, "permissions")
    },

    markQuestionPending(sessionID?: string, requestID?: string): TrackResult {
      return markPending(sessionID, requestID, "questions")
    },

    clearQuestionPending(sessionID?: string, requestID?: string): void {
      clearPending(sessionID, requestID, "questions")
    },

    clearQuestionPendingStrict(sessionID?: string, requestID?: string): void {
      clearPendingStrict(sessionID, requestID, "questions")
    },

    clearSinglePendingQuestion(sessionID?: string): void {
      clearSinglePending(sessionID, "questions")
    },

    markAnonymousPending(sessionID?: string): void {
      markAnonymousPending(sessionID)
    },

    clearAnonymousPending(sessionID?: string): void {
      clearAnonymousPending(sessionID)
    },

    clearAll(): void {
      pendingBySession.clear()
      requestIndex.permissions.clear()
      requestIndex.questions.clear()
      titlesBySession.clear()
    },

    clearSession(sessionID?: string): void {
      const normalizedSessionID = normalizeID(sessionID)
      if (!normalizedSessionID) return

      const buckets = pendingBySession.get(normalizedSessionID)
      if (buckets) {
        for (const requestID of buckets.permissions) {
          removeRequestIndex(normalizedSessionID, requestID, "permissions")
        }
        for (const requestID of buckets.questions) {
          removeRequestIndex(normalizedSessionID, requestID, "questions")
        }
      }

      pendingBySession.delete(normalizedSessionID)
      titlesBySession.delete(normalizedSessionID)
    },

    isSessionWaiting(sessionID?: string): boolean {
      const normalizedSessionID = normalizeID(sessionID)
      if (!normalizedSessionID) return false

      const buckets = pendingBySession.get(normalizedSessionID)
      if (!buckets) return false

      return (
        buckets.anonymous ||
        buckets.permissions.size > 0 ||
        buckets.questions.size > 0
      )
    },

    rememberTitle(sessionID?: string, title?: string): void {
      const normalizedSessionID = normalizeID(sessionID)

      if (!normalizedSessionID || typeof title !== "string") return

      titlesBySession.set(normalizedSessionID, title)
    },

    titleFor(sessionID?: string): string | undefined {
      const normalizedSessionID = normalizeID(sessionID)
      if (!normalizedSessionID) return undefined

      return titlesBySession.get(normalizedSessionID)
    },
  }
}
