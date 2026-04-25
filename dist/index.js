import { createNotifier } from "./notify.js";
import { createPluginRuntime } from "./plugin.js";
import { fetchSessionRecord } from "./session.js";
const plugin = async ({ client }) => {
    if (process.platform !== "darwin") {
        return {
            event: async () => { },
            "permission.ask": async () => { },
        };
    }
    const runtime = createPluginRuntime({
        notifier: createNotifier(),
        fetchSession: (sessionID) => fetchSessionRecord(client, sessionID),
    });
    return {
        event: async ({ event }) => {
            await runtime.handleEvent(event);
        },
        "permission.ask": async (input) => {
            await runtime.handlePermissionAsk(input);
        },
    };
};
export default plugin;
