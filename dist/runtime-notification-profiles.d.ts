import type { ResolvedNotificationProfiles } from "./types.js";
interface LoadRuntimeNotificationProfilesOptions {
    getDefaultNotificationProfiles?: () => ResolvedNotificationProfiles;
    loadNotificationProfiles?: () => Promise<unknown>;
}
export declare function loadRuntimeNotificationProfiles(options?: LoadRuntimeNotificationProfilesOptions): Promise<ResolvedNotificationProfiles>;
export {};
