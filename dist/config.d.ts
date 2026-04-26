import { parse } from "jsonc-parser";
import type { RawNotificationConfig, ResolvedNotificationProfiles } from "./types.js";
type JsoncParser = {
    parse: typeof parse;
};
interface LoadNotificationProfilesOptions {
    homeDirectory?: string;
    configPath?: string;
    readFile?: (path: string) => Promise<string>;
    loadParser?: () => JsoncParser;
}
export declare function resolveConfigPath(homeDirectory?: string): string;
export declare function getDefaultNotificationProfiles(): ResolvedNotificationProfiles;
export declare function parseNotificationConfig(text: string, options?: Pick<LoadNotificationProfilesOptions, "loadParser">): RawNotificationConfig | undefined;
export declare function resolveNotificationProfiles(config?: RawNotificationConfig): ResolvedNotificationProfiles;
export declare function loadNotificationProfiles(options?: LoadNotificationProfilesOptions): Promise<ResolvedNotificationProfiles>;
export {};
