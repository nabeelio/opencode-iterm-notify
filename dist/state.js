function normalizeID(value) {
    if (typeof value !== "string")
        return undefined;
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
}
export function createSessionState() {
    const pendingBySession = new Map();
    const requestIndex = {
        permissions: new Map(),
        questions: new Map(),
    };
    const titlesBySession = new Map();
    const ensureBuckets = (sessionID) => {
        let buckets = pendingBySession.get(sessionID);
        if (!buckets) {
            buckets = {
                anonymous: false,
                permissions: new Set(),
                questions: new Set(),
            };
            pendingBySession.set(sessionID, buckets);
        }
        return buckets;
    };
    const clearEmptySession = (sessionID) => {
        const buckets = pendingBySession.get(sessionID);
        if (!buckets)
            return;
        if (buckets.anonymous || buckets.permissions.size > 0 || buckets.questions.size > 0) {
            return;
        }
        pendingBySession.delete(sessionID);
    };
    const addRequestIndex = (sessionID, requestID, key) => {
        let sessions = requestIndex[key].get(requestID);
        if (!sessions) {
            sessions = new Set();
            requestIndex[key].set(requestID, sessions);
        }
        sessions.add(sessionID);
    };
    const removeRequestIndex = (sessionID, requestID, key) => {
        const sessions = requestIndex[key].get(requestID);
        if (!sessions)
            return;
        sessions.delete(sessionID);
        if (sessions.size === 0) {
            requestIndex[key].delete(requestID);
        }
    };
    const uniqueOwningSession = (requestID, key) => {
        const sessions = requestIndex[key].get(requestID);
        if (!sessions || sessions.size !== 1)
            return undefined;
        return sessions.values().next().value;
    };
    const markPending = (sessionID, requestID, key) => {
        const normalizedSessionID = normalizeID(sessionID);
        const normalizedRequestID = normalizeID(requestID);
        if (!normalizedSessionID || !normalizedRequestID) {
            return { tracked: false, duplicate: false };
        }
        const bucket = ensureBuckets(normalizedSessionID)[key];
        const duplicate = bucket.has(normalizedRequestID);
        bucket.add(normalizedRequestID);
        addRequestIndex(normalizedSessionID, normalizedRequestID, key);
        return { tracked: true, duplicate };
    };
    const clearPending = (sessionID, requestID, key) => {
        const normalizedSessionID = normalizeID(sessionID);
        const normalizedRequestID = normalizeID(requestID);
        if (!normalizedRequestID)
            return;
        const requestedBuckets = normalizedSessionID
            ? pendingBySession.get(normalizedSessionID)
            : undefined;
        const owningSessionID = requestedBuckets?.[key].has(normalizedRequestID)
            ? normalizedSessionID
            : uniqueOwningSession(normalizedRequestID, key);
        if (!owningSessionID)
            return;
        const buckets = pendingBySession.get(owningSessionID);
        if (!buckets || !buckets[key].has(normalizedRequestID))
            return;
        buckets[key].delete(normalizedRequestID);
        removeRequestIndex(owningSessionID, normalizedRequestID, key);
        clearEmptySession(owningSessionID);
    };
    const clearPendingStrict = (sessionID, requestID, key) => {
        const normalizedSessionID = normalizeID(sessionID);
        const normalizedRequestID = normalizeID(requestID);
        if (!normalizedSessionID || !normalizedRequestID)
            return;
        const buckets = pendingBySession.get(normalizedSessionID);
        if (!buckets || !buckets[key].has(normalizedRequestID))
            return;
        buckets[key].delete(normalizedRequestID);
        removeRequestIndex(normalizedSessionID, normalizedRequestID, key);
        clearEmptySession(normalizedSessionID);
    };
    const clearSinglePending = (sessionID, key) => {
        const normalizedSessionID = normalizeID(sessionID);
        if (!normalizedSessionID)
            return;
        const buckets = pendingBySession.get(normalizedSessionID);
        const bucket = buckets?.[key];
        if (!bucket || bucket.size !== 1)
            return;
        const requestID = bucket.values().next().value;
        if (!requestID)
            return;
        bucket.delete(requestID);
        removeRequestIndex(normalizedSessionID, requestID, key);
        clearEmptySession(normalizedSessionID);
    };
    const markAnonymousPending = (sessionID) => {
        const normalizedSessionID = normalizeID(sessionID);
        if (!normalizedSessionID)
            return;
        ensureBuckets(normalizedSessionID).anonymous = true;
    };
    const clearAnonymousPending = (sessionID) => {
        const normalizedSessionID = normalizeID(sessionID);
        if (!normalizedSessionID)
            return;
        const buckets = pendingBySession.get(normalizedSessionID);
        if (!buckets)
            return;
        buckets.anonymous = false;
        clearEmptySession(normalizedSessionID);
    };
    return {
        markPermissionPending(sessionID, requestID) {
            return markPending(sessionID, requestID, "permissions");
        },
        clearPermissionPending(sessionID, requestID) {
            clearPending(sessionID, requestID, "permissions");
        },
        clearPermissionPendingStrict(sessionID, requestID) {
            clearPendingStrict(sessionID, requestID, "permissions");
        },
        clearSinglePendingPermission(sessionID) {
            clearSinglePending(sessionID, "permissions");
        },
        markQuestionPending(sessionID, requestID) {
            return markPending(sessionID, requestID, "questions");
        },
        clearQuestionPending(sessionID, requestID) {
            clearPending(sessionID, requestID, "questions");
        },
        clearQuestionPendingStrict(sessionID, requestID) {
            clearPendingStrict(sessionID, requestID, "questions");
        },
        clearSinglePendingQuestion(sessionID) {
            clearSinglePending(sessionID, "questions");
        },
        markAnonymousPending(sessionID) {
            markAnonymousPending(sessionID);
        },
        clearAnonymousPending(sessionID) {
            clearAnonymousPending(sessionID);
        },
        clearAll() {
            pendingBySession.clear();
            requestIndex.permissions.clear();
            requestIndex.questions.clear();
            titlesBySession.clear();
        },
        clearSession(sessionID) {
            const normalizedSessionID = normalizeID(sessionID);
            if (!normalizedSessionID)
                return;
            const buckets = pendingBySession.get(normalizedSessionID);
            if (buckets) {
                for (const requestID of buckets.permissions) {
                    removeRequestIndex(normalizedSessionID, requestID, "permissions");
                }
                for (const requestID of buckets.questions) {
                    removeRequestIndex(normalizedSessionID, requestID, "questions");
                }
            }
            pendingBySession.delete(normalizedSessionID);
            titlesBySession.delete(normalizedSessionID);
        },
        isSessionWaiting(sessionID) {
            const normalizedSessionID = normalizeID(sessionID);
            if (!normalizedSessionID)
                return false;
            const buckets = pendingBySession.get(normalizedSessionID);
            if (!buckets)
                return false;
            return (buckets.anonymous ||
                buckets.permissions.size > 0 ||
                buckets.questions.size > 0);
        },
        rememberTitle(sessionID, title) {
            const normalizedSessionID = normalizeID(sessionID);
            if (!normalizedSessionID || typeof title !== "string")
                return;
            titlesBySession.set(normalizedSessionID, title);
        },
        titleFor(sessionID) {
            const normalizedSessionID = normalizeID(sessionID);
            if (!normalizedSessionID)
                return undefined;
            return titlesBySession.get(normalizedSessionID);
        },
    };
}
