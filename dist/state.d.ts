export interface TrackResult {
    tracked: boolean;
    duplicate: boolean;
}
export declare function createSessionState(): {
    markPermissionPending(sessionID?: string, requestID?: string): TrackResult;
    clearPermissionPending(sessionID?: string, requestID?: string): void;
    clearPermissionPendingStrict(sessionID?: string, requestID?: string): void;
    clearSinglePendingPermission(sessionID?: string): void;
    markQuestionPending(sessionID?: string, requestID?: string): TrackResult;
    clearQuestionPending(sessionID?: string, requestID?: string): void;
    clearQuestionPendingStrict(sessionID?: string, requestID?: string): void;
    clearSinglePendingQuestion(sessionID?: string): void;
    markAnonymousPending(sessionID?: string): void;
    clearAnonymousPending(sessionID?: string): void;
    clearAll(): void;
    clearSession(sessionID?: string): void;
    isSessionWaiting(sessionID?: string): boolean;
    rememberTitle(sessionID?: string, title?: string): void;
    titleFor(sessionID?: string): string | undefined;
};
