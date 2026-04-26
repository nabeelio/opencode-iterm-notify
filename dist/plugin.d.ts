import { type PluginRuntimeDeps } from "./types.js";
export declare function createPluginRuntime({ fetchSession, notifier, notificationProfiles, }: PluginRuntimeDeps): {
    handleEvent(event: unknown): Promise<void>;
    handlePermissionAsk(input: unknown): Promise<void>;
};
