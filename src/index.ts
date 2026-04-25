import { createNotifier } from "./notify.js"
import { createPluginRuntime } from "./plugin.js"
import { fetchSessionRecord } from "./session.js"
import type { OpencodeEvent, PermissionAskInput, PluginContext } from "./types.js"

const plugin = async ({ client }: PluginContext) => {
  if (process.platform !== "darwin") {
    return {
      event: async () => {},
      "permission.ask": async () => {},
    }
  }

  const runtime = createPluginRuntime({
    notifier: createNotifier(),
    fetchSession: (sessionID) => fetchSessionRecord(client, sessionID),
  })

  return {
    event: async ({ event }: { event: OpencodeEvent }) => {
      await runtime.handleEvent(event)
    },

    "permission.ask": async (input: PermissionAskInput) => {
      await runtime.handlePermissionAsk(input)
    },
  }
}

export default plugin
