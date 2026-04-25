import type { OpencodeEvent, PermissionAskInput, PluginContext } from "./types.js";
declare const plugin: ({ client }: PluginContext) => Promise<{
    event: ({ event }: {
        event: OpencodeEvent;
    }) => Promise<void>;
    "permission.ask": (input: PermissionAskInput) => Promise<void>;
}>;
export default plugin;
