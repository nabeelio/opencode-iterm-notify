interface SessionData {
    title?: string;
    parentID?: string | null;
}
interface SessionResponse {
    data?: SessionData | null;
}
interface OpencodeClient {
    session: {
        get: (args: {
            path: {
                id: string;
            };
        }) => Promise<SessionResponse>;
    };
}
interface PluginContext {
    client: OpencodeClient;
}
interface SessionStatusEvent {
    type: "session.status";
    properties: {
        sessionID: string;
        status: {
            type: "busy" | "idle";
        };
    };
}
interface SessionErrorEvent {
    type: "session.error";
    properties: {
        sessionID?: string;
        message?: string;
        error?: string;
    };
}
interface PermissionEvent {
    type: "permission.asked" | "permission.updated" | "permission.replied";
    properties: {
        id?: string;
        requestID?: string;
        permissionID?: string;
        sessionID?: string;
        title?: string;
        permission?: string;
    };
}
interface QuestionEvent {
    type: "question.asked" | "question.replied" | "question.rejected";
    properties: {
        id?: string;
        requestID?: string;
        sessionID?: string;
        questions?: Array<{
            header?: string;
        }>;
    };
}
type OpencodeEvent = SessionStatusEvent | SessionErrorEvent | PermissionEvent | QuestionEvent | {
    type: string;
    properties: Record<string, unknown>;
};
interface PermissionAskInput {
    id?: string;
    requestID?: string;
    permissionID?: string;
    sessionID?: string;
    title?: string;
    permission?: string;
}
declare const plugin: ({ client }: PluginContext) => Promise<{
    event: () => Promise<void>;
    "permission.ask"?: undefined;
} | {
    event: ({ event }: {
        event: OpencodeEvent;
    }) => Promise<void>;
    "permission.ask": (input: PermissionAskInput) => Promise<void>;
}>;
export default plugin;
