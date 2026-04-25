import { createSessionState } from "./state.js";
import { getPermissionRequestID, getQuestionRequestID, truncateTitle, } from "./types.js";
const DEFAULT_TITLE = "opencode";
function isRecord(value) {
    return typeof value === "object" && value !== null;
}
function readString(value) {
    return typeof value === "string" ? value : undefined;
}
function readNormalizedString(value) {
    const raw = readString(value);
    if (raw === undefined)
        return undefined;
    const trimmed = raw.trim();
    return trimmed === "" ? undefined : trimmed;
}
function getEventType(event) {
    return isRecord(event) ? readNormalizedString(event.type) : undefined;
}
function getProperties(event) {
    if (!isRecord(event))
        return undefined;
    return isRecord(event.properties) ? event.properties : undefined;
}
function hasOwnField(properties, key) {
    return Object.prototype.hasOwnProperty.call(properties, key);
}
function hasPermissionLifecycleField(properties) {
    return (hasOwnField(properties, "id") ||
        hasOwnField(properties, "requestID") ||
        hasOwnField(properties, "permissionID"));
}
function hasQuestionLifecycleField(properties) {
    return hasOwnField(properties, "id") || hasOwnField(properties, "requestID");
}
function normalizeSessionStatusEvent(event) {
    const properties = getProperties(event);
    if (!properties)
        return null;
    const sessionID = readNormalizedString(properties.sessionID);
    const status = isRecord(properties.status)
        ? readNormalizedString(properties.status.type)
        : undefined;
    if (!sessionID)
        return null;
    if (status !== "busy" && status !== "idle")
        return null;
    return { sessionID, statusType: status };
}
function normalizeSessionErrorEvent(event) {
    const properties = getProperties(event);
    if (!properties)
        return null;
    const normalized = {
        sessionID: readNormalizedString(properties.sessionID),
        message: readNormalizedString(properties.message),
        error: readNormalizedString(properties.error),
    };
    if (normalized.sessionID === undefined &&
        normalized.message === undefined &&
        normalized.error === undefined) {
        return null;
    }
    return normalized;
}
function normalizePermissionInput(input) {
    if (!isRecord(input))
        return null;
    const normalized = {
        id: readNormalizedString(input.id),
        requestID: readNormalizedString(input.requestID),
        permissionID: readNormalizedString(input.permissionID),
        sessionID: readNormalizedString(input.sessionID),
        title: readNormalizedString(input.title),
        permission: readNormalizedString(input.permission),
    };
    if (normalized.id === undefined &&
        normalized.requestID === undefined &&
        normalized.permissionID === undefined &&
        normalized.sessionID === undefined &&
        normalized.title === undefined &&
        normalized.permission === undefined) {
        return null;
    }
    return normalized;
}
function normalizeQuestionEvent(event) {
    const properties = getProperties(event);
    if (!properties)
        return null;
    let header;
    if (Array.isArray(properties.questions)) {
        for (const question of properties.questions) {
            if (!isRecord(question))
                continue;
            header = readNormalizedString(question.header);
            if (header !== undefined)
                break;
        }
    }
    const normalized = {
        id: readNormalizedString(properties.id),
        requestID: readNormalizedString(properties.requestID),
        sessionID: readNormalizedString(properties.sessionID),
        questions: header === undefined ? undefined : [{ header }],
    };
    if (normalized.id === undefined &&
        normalized.requestID === undefined &&
        normalized.sessionID === undefined &&
        normalized.questions === undefined) {
        return null;
    }
    return normalized;
}
function formatTitle(title) {
    return truncateTitle(title) ?? DEFAULT_TITLE;
}
function hasPermissionMessage(input) {
    return input.title !== undefined || input.permission !== undefined;
}
function hasQuestionHeader(event) {
    return event.questions?.[0]?.header !== undefined;
}
export function createPluginRuntime({ fetchSession, notifier, }) {
    const state = createSessionState();
    const idleStateBySession = new Map();
    let nextIdleToken = 0;
    const rememberSession = (sessionID, session) => {
        state.rememberTitle(sessionID, session.title);
    };
    const clearIdleState = (sessionID) => {
        if (!sessionID)
            return;
        idleStateBySession.delete(sessionID);
    };
    const clearAllIdleState = () => {
        idleStateBySession.clear();
    };
    const markWaiting = (sessionID, requestID, markTracked) => {
        if (!sessionID)
            return { duplicate: false };
        markSessionActive(sessionID);
        if (requestID === undefined) {
            state.markAnonymousPending(sessionID);
            return { duplicate: false };
        }
        return markTracked(sessionID, requestID);
    };
    const markSessionActive = (sessionID) => {
        clearIdleState(sessionID);
    };
    const loadSession = async (sessionID) => {
        if (!sessionID)
            return null;
        const session = await fetchSession(sessionID);
        if (session) {
            rememberSession(sessionID, session);
        }
        return session;
    };
    const titleFor = async (sessionID) => {
        if (!sessionID) {
            return formatTitle(undefined);
        }
        const session = await loadSession(sessionID);
        const freshTitle = truncateTitle(session?.title);
        if (freshTitle !== undefined) {
            return freshTitle;
        }
        return formatTitle(state.titleFor(sessionID));
    };
    const notifyPermission = async (input, duplicate) => {
        if (duplicate)
            return;
        notifier.notify({
            title: await titleFor(input.sessionID),
            subtitle: "Needs permission",
            message: input.title ?? input.permission ?? "command",
            sound: "Funk",
            group: "opencode-permission",
            timeout: 0,
        });
        notifier.bounceIterm();
    };
    const notifyQuestion = async (event, duplicate) => {
        if (duplicate)
            return;
        notifier.notify({
            title: await titleFor(event.sessionID),
            subtitle: "Has a question",
            message: event.questions?.[0]?.header ?? "Question",
            sound: "Hero",
            group: "opencode-question",
            timeout: 0,
        });
        notifier.bounceIterm();
    };
    return {
        async handleEvent(event) {
            const eventType = getEventType(event);
            if (eventType === "session.status") {
                const sessionEvent = normalizeSessionStatusEvent(event);
                if (!sessionEvent)
                    return;
                if (sessionEvent.statusType === "busy") {
                    clearIdleState(sessionEvent.sessionID);
                    state.clearAnonymousPending(sessionEvent.sessionID);
                    return;
                }
                const existingIdleState = idleStateBySession.get(sessionEvent.sessionID);
                if (existingIdleState)
                    return;
                if (state.isSessionWaiting(sessionEvent.sessionID))
                    return;
                const token = ++nextIdleToken;
                idleStateBySession.set(sessionEvent.sessionID, {
                    phase: "pending",
                    token,
                });
                const session = await loadSession(sessionEvent.sessionID);
                const currentIdleState = idleStateBySession.get(sessionEvent.sessionID);
                if (!currentIdleState ||
                    currentIdleState.phase !== "pending" ||
                    currentIdleState.token !== token) {
                    return;
                }
                if (!session ||
                    state.isSessionWaiting(sessionEvent.sessionID)) {
                    idleStateBySession.delete(sessionEvent.sessionID);
                    return;
                }
                if (session.parentID !== null) {
                    if (session.parentID === undefined) {
                        idleStateBySession.delete(sessionEvent.sessionID);
                        return;
                    }
                    idleStateBySession.set(sessionEvent.sessionID, {
                        phase: "child",
                        token,
                    });
                    return;
                }
                notifier.notify({
                    title: formatTitle(session.title ?? state.titleFor(sessionEvent.sessionID)),
                    subtitle: "Done",
                    message: "Task complete",
                    sound: "Glass",
                    group: "opencode-done",
                    timeout: 8,
                });
                notifier.bounceIterm();
                idleStateBySession.set(sessionEvent.sessionID, {
                    phase: "notified",
                    token,
                });
                return;
            }
            if (eventType === "session.error") {
                const sessionEvent = normalizeSessionErrorEvent(event);
                if (!sessionEvent)
                    return;
                const title = await titleFor(sessionEvent.sessionID);
                if (sessionEvent.sessionID === undefined) {
                    clearAllIdleState();
                    state.clearAll();
                }
                else {
                    clearIdleState(sessionEvent.sessionID);
                    state.clearSession(sessionEvent.sessionID);
                }
                notifier.notify({
                    title,
                    subtitle: "Error",
                    message: sessionEvent.message ?? sessionEvent.error ?? "Session error",
                    sound: "Basso",
                    group: "opencode-error",
                    timeout: 30,
                });
                notifier.bounceIterm();
                return;
            }
            if (eventType === "permission.asked" || eventType === "permission.updated") {
                const permissionEvent = normalizePermissionInput(getProperties(event));
                if (!permissionEvent)
                    return;
                const requestID = getPermissionRequestID(permissionEvent);
                const tracking = markWaiting(permissionEvent.sessionID, requestID, state.markPermissionPending);
                if (!hasPermissionMessage(permissionEvent))
                    return;
                await notifyPermission(permissionEvent, tracking.duplicate);
                return;
            }
            if (eventType === "permission.replied") {
                const properties = getProperties(event);
                if (!properties)
                    return;
                const permissionEvent = normalizePermissionInput(properties);
                const requestID = permissionEvent
                    ? getPermissionRequestID(permissionEvent)
                    : undefined;
                const sessionID = permissionEvent?.sessionID;
                const sessionIDProvided = hasOwnField(properties, "sessionID");
                const lifecycleIDProvided = hasPermissionLifecycleField(properties);
                if (sessionIDProvided && sessionID !== undefined) {
                    state.clearAnonymousPending(sessionID);
                }
                if (requestID !== undefined) {
                    if (!sessionIDProvided) {
                        state.clearPermissionPending(undefined, requestID);
                        return;
                    }
                    if (sessionID === undefined)
                        return;
                    state.clearPermissionPendingStrict(sessionID, requestID);
                    return;
                }
                if (!lifecycleIDProvided && sessionIDProvided && sessionID !== undefined) {
                    state.clearSinglePendingPermission(sessionID);
                }
                return;
            }
            if (eventType === "question.asked") {
                const questionEvent = normalizeQuestionEvent(event);
                if (!questionEvent)
                    return;
                const tracking = markWaiting(questionEvent.sessionID, getQuestionRequestID(questionEvent), state.markQuestionPending);
                if (!hasQuestionHeader(questionEvent))
                    return;
                await notifyQuestion(questionEvent, tracking.duplicate);
                return;
            }
            if (eventType === "question.replied" || eventType === "question.rejected") {
                const properties = getProperties(event);
                if (!properties)
                    return;
                const questionEvent = normalizeQuestionEvent(event);
                const requestID = questionEvent
                    ? getQuestionRequestID(questionEvent)
                    : undefined;
                const sessionID = questionEvent?.sessionID;
                const sessionIDProvided = hasOwnField(properties, "sessionID");
                const lifecycleIDProvided = hasQuestionLifecycleField(properties);
                if (sessionIDProvided && sessionID !== undefined) {
                    state.clearAnonymousPending(sessionID);
                }
                if (requestID !== undefined) {
                    if (!sessionIDProvided) {
                        state.clearQuestionPending(undefined, requestID);
                        return;
                    }
                    if (sessionID === undefined)
                        return;
                    state.clearQuestionPendingStrict(sessionID, requestID);
                    return;
                }
                if (!lifecycleIDProvided && sessionIDProvided && sessionID !== undefined) {
                    state.clearSinglePendingQuestion(sessionID);
                }
                return;
            }
        },
        async handlePermissionAsk(input) {
            const permissionInput = normalizePermissionInput(input);
            if (!permissionInput)
                return;
            const tracking = markWaiting(permissionInput.sessionID, getPermissionRequestID(permissionInput), state.markPermissionPending);
            if (!hasPermissionMessage(permissionInput))
                return;
            await notifyPermission(permissionInput, tracking.duplicate);
        },
    };
}
