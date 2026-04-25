import type { Notifier } from "./types.js";
export declare function buildDoShellScriptCommand(wrapperPath: string): string;
export declare function shouldFallbackFromAlerterClose({ code, signal, terminatedByWatchdog, notificationClicked, }: {
    code: number | null;
    signal: NodeJS.Signals | null;
    terminatedByWatchdog: boolean;
    notificationClicked: boolean;
}): boolean;
export declare function createNotifier(): Notifier;
