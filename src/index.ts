// macOS native notifications for opencode lifecycle events
// Click → focus the iTerm2 tab/session where opencode is running
//
// How it works:
// - alerter is invoked indirectly via `osascript -e 'do shell script ...'`.
//   Spawning alerter directly from opencode's plugin worker silently fails
//   to display because the worker has no GUI/WindowServer connection.
//   Routing through osascript runs alerter in user GUI context.
// - On click, alerter writes "@CONTENTCLICKED" to stdout. We catch that and
//   run a pre-baked AppleScript that brings the right iTerm2 window+tab forward.
// - $ITERM_SESSION_ID gives us a UUID that matches `id of theSession` in
//   iTerm2's AppleScript dictionary, so we can find the exact session.
import { spawn, spawnSync } from "node:child_process"
import { writeFileSync, existsSync, unlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// ---- types ----
// Loose typing for the opencode plugin context. The actual opencode SDK types
// live in opencode core; using inline minimal types here keeps this package
// dependency-free.
interface SessionData {
  title?: string
  parentID?: string | null
}
interface SessionResponse {
  data?: SessionData | null
}
interface OpencodeClient {
  session: {
    get: (args: { path: { id: string } }) => Promise<SessionResponse>
  }
}
interface PluginContext {
  client: OpencodeClient
  // bun's $ shell utility is also passed but unused here
}

interface NotifyOpts {
  title?: string
  subtitle?: string
  message?: string
  sound?: string
  group?: string
  /** seconds; 0 or undefined → use the persistent-cap default (600s) */
  timeout?: number
}

// Event property shapes (subset of what opencode publishes)
interface SessionStatusEvent {
  type: "session.status"
  properties: { sessionID: string; status: { type: "busy" | "idle" } }
}
interface SessionErrorEvent {
  type: "session.error"
  properties: { sessionID?: string; message?: string; error?: string }
}
interface PermissionEvent {
  type: "permission.asked" | "permission.updated" | "permission.replied"
  properties: {
    id?: string
    requestID?: string
    permissionID?: string
    sessionID?: string
    title?: string
    permission?: string
  }
}
interface QuestionEvent {
  type: "question.asked" | "question.replied" | "question.rejected"
  properties: {
    id?: string
    requestID?: string
    sessionID?: string
    questions?: Array<{ header?: string }>
  }
}
type OpencodeEvent =
  | SessionStatusEvent
  | SessionErrorEvent
  | PermissionEvent
  | QuestionEvent
  | { type: string; properties: Record<string, unknown> }

interface PermissionAskInput {
  id?: string
  requestID?: string
  permissionID?: string
  sessionID?: string
  title?: string
  permission?: string
}

// ---- platform check ----
const IS_MACOS = process.platform === "darwin"

// ---- iTerm session capture (at plugin load) ----
const ITERM_SESSION_ID = process.env.ITERM_SESSION_ID
const ITERM_UUID = ITERM_SESSION_ID?.includes(":")
  ? ITERM_SESSION_ID.split(":")[1]
  : ITERM_SESSION_ID

const FOCUS_SCRIPT = join(tmpdir(), `opencode-focus-iterm-${process.pid}.scpt`)

if (IS_MACOS && ITERM_UUID) {
  // Use a flag + exit repeat to break out of nested loops, then return outside
  // the tell block. Returning directly from nested repeat-in-tell triggers a
  // -1719 "invalid index" error from iTerm2 because AppleScript keeps
  // evaluating loop bounds after the apparent return.
  const script = `
on run
  set targetUUID to "${ITERM_UUID}"
  set focusResult to "not found"
  tell application "iTerm2"
    activate
    repeat with theWindow in windows
      repeat with theTab in tabs of theWindow
        repeat with theSession in sessions of theTab
          if id of theSession is targetUUID then
            tell theTab to select
            set index of theWindow to 1
            set focusResult to "focused"
            exit repeat
          end if
        end repeat
        if focusResult is "focused" then exit repeat
      end repeat
      if focusResult is "focused" then exit repeat
    end repeat
  end tell
  return focusResult
end run
`
  try {
    writeFileSync(FOCUS_SCRIPT, script)
  } catch {
    // best-effort; click-to-focus just won't work if this fails
  }
}

// ---- backend detection ----
function hasCommand(cmd: string): boolean {
  try {
    const r = spawnSync("which", [cmd], { stdio: "ignore", timeout: 1000 })
    return r.status === 0
  } catch {
    return false
  }
}
const HAS_ALERTER = IS_MACOS && hasCommand("alerter")

// ---- focus the iTerm session (called on notification click) ----
function focusItermSession(): void {
  if (!ITERM_UUID || !existsSync(FOCUS_SCRIPT)) return
  try {
    spawnSync("osascript", [FOCUS_SCRIPT], { stdio: "ignore", timeout: 5000 })
  } catch {}
}

// ---- shell-quote helper for embedding strings safely in /bin/bash ----
function shQuote(s: unknown): string {
  return `'${String(s ?? "").replace(/'/g, "'\\''")}'`
}

// ---- alerter notification (run via osascript for GUI session context) ----
function notifyAlerter(opts: NotifyOpts): void {
  const message = (opts.message && opts.message.trim()) || "(no message)"
  const args: string[] = [
    "--title",
    opts.title || "opencode",
    "--message",
    message,
    "--group",
    opts.group || "opencode-default",
    // NOTE: --sender is intentionally NOT set. With --sender, clicking
    // launches the impersonated app instead of returning @CONTENTCLICKED,
    // breaking our focus hook.
  ]
  if (opts.subtitle) args.push("--subtitle", opts.subtitle)
  if (opts.sound) args.push("--sound", opts.sound)

  // Cap any persistent alert at 10min so processes don't accumulate
  const requestedTimeout =
    opts.timeout && opts.timeout > 0 ? opts.timeout : 600
  args.push("--timeout", String(requestedTimeout))

  // Write a tmp shell script — avoids escape headaches across AppleScript+shell
  const wrapperPath = join(
    tmpdir(),
    `opencode-alerter-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.sh`,
  )
  const wrapperBody = `#!/bin/bash\nexec alerter ${args.map(shQuote).join(" ")}\n`

  try {
    writeFileSync(wrapperPath, wrapperBody, { mode: 0o755 })
  } catch {
    notifyOsascript(opts)
    return
  }

  const cleanup = (): void => {
    try {
      unlinkSync(wrapperPath)
    } catch {}
  }

  let proc
  try {
    proc = spawn("osascript", ["-e", `do shell script "${wrapperPath}"`], {
      stdio: ["ignore", "pipe", "pipe"],
    })
  } catch {
    cleanup()
    notifyOsascript(opts)
    return
  }

  // Watchdog: kill the spawn if it hasn't returned by alerter timeout + 60s
  const watchdog = setTimeout(
    () => {
      if (proc && !proc.killed) {
        try {
          proc.kill("SIGTERM")
        } catch {}
      }
    },
    (requestedTimeout + 60) * 1000,
  )
  watchdog.unref?.()

  let stdout = ""
  proc.stdout?.on("data", (c: Buffer) => {
    stdout += c.toString()
  })
  proc.on("close", () => {
    clearTimeout(watchdog)
    cleanup()
    if (stdout.trim().includes("@CONTENTCLICKED")) {
      focusItermSession()
    }
  })
  proc.on("error", () => {
    clearTimeout(watchdog)
    cleanup()
    notifyOsascript(opts)
  })
}

// ---- osascript fallback (banner-style, no click handler) ----
function escapeAS(s: unknown): string {
  return String(s ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, " ")
}
function notifyOsascript(opts: NotifyOpts): void {
  const t = escapeAS(opts.message || opts.title || "")
  const s = escapeAS(opts.subtitle)
  const subClause = s ? `subtitle "${s}"` : ""
  const sndClause = opts.sound ? `sound name "${opts.sound}"` : ""
  const script = `display notification "${t}" with title "${escapeAS(opts.title || "opencode")}" ${subClause} ${sndClause}`
  try {
    spawnSync("osascript", ["-e", script], { stdio: "ignore", timeout: 2000 })
  } catch {}
}

function notify(opts: NotifyOpts): void {
  if (!IS_MACOS) return
  if (HAS_ALERTER) notifyAlerter(opts)
  else notifyOsascript(opts)
}

// ---- iTerm2 dock icon bounce ----
function bounceIterm(): void {
  if (!IS_MACOS) return
  if (process.env.TERM_PROGRAM === "iTerm.app") {
    try {
      spawnSync(
        "sh",
        ["-c", `printf '\\e]1337;RequestAttention=once\\a' > /dev/tty`],
        { stdio: "ignore", timeout: 1000 },
      )
    } catch {}
  }
}

// ---- opencode plugin entrypoint ----
const plugin = async ({ client }: PluginContext) => {
  // No-op on non-macOS
  if (!IS_MACOS) {
    return { event: async () => {} }
  }

  const pendingPermissions = new Set<string>()
  const pendingQuestions = new Set<string>()
  // Cache of most-recently-seen session title — used as a fallback when
  // permission/question events don't carry sessionID we can resolve.
  let lastSessionTitle = "opencode"

  const isWaiting = (): boolean =>
    pendingPermissions.size + pendingQuestions.size > 0

  const getRequestID = (
    source: PermissionEvent["properties"] | PermissionAskInput | undefined,
  ): string | undefined => {
    if (!source) return undefined
    const id = source.id ?? source.requestID ?? source.permissionID
    return typeof id === "string" && id.trim() !== "" ? id.trim() : undefined
  }

  const truncate = (s: string | null | undefined, max = 60): string => {
    if (!s) return ""
    return s.length > max ? s.slice(0, max - 1) + "…" : s
  }

  const fetchSession = async (
    sessionID: string,
  ): Promise<{ title?: string; parentID?: string | null } | null> => {
    try {
      const r = await client.session.get({ path: { id: sessionID } })
      return r.data
        ? { title: r.data.title, parentID: r.data.parentID }
        : null
    } catch {
      return null
    }
  }

  // Resolve a session title from either an explicit sessionID or the cache
  const titleFor = async (sessionID?: string): Promise<string> => {
    if (sessionID) {
      const s = await fetchSession(sessionID)
      if (s?.title) {
        lastSessionTitle = s.title
        return s.title
      }
    }
    return lastSessionTitle
  }

  return {
    event: async ({ event }: { event: OpencodeEvent }) => {
      const e = event

      if (e.type === "session.status") {
        const ev = e as SessionStatusEvent
        const { sessionID, status } = ev.properties
        if (status.type === "idle" && !isWaiting()) {
          const s = await fetchSession(sessionID)
          if (s?.title) lastSessionTitle = s.title
          if (!s?.parentID) {
            notify({
              title: truncate(s?.title) || "opencode",
              subtitle: "Done",
              message: "Task complete",
              sound: "Glass",
              group: "opencode-done",
              timeout: 8,
            })
            bounceIterm()
          }
        }
        return
      }

      if (e.type === "session.error") {
        const ev = e as SessionErrorEvent
        pendingPermissions.clear()
        pendingQuestions.clear()
        const sessionTitle = await titleFor(ev.properties.sessionID)
        notify({
          title: truncate(sessionTitle),
          subtitle: "Error",
          message:
            ev.properties.message ?? ev.properties.error ?? "Session error",
          sound: "Basso",
          group: "opencode-error",
          timeout: 30,
        })
        bounceIterm()
        return
      }

      if (e.type === "permission.asked" || e.type === "permission.updated") {
        const ev = e as PermissionEvent
        const id = getRequestID(ev.properties)
        if (id && !pendingPermissions.has(id)) {
          pendingPermissions.add(id)
          const sessionTitle = await titleFor(ev.properties.sessionID)
          notify({
            title: truncate(sessionTitle),
            subtitle: "Needs permission",
            message:
              ev.properties.title ?? ev.properties.permission ?? "command",
            sound: "Funk",
            group: "opencode-permission",
            timeout: 0,
          })
          bounceIterm()
        }
        return
      }
      if (e.type === "permission.replied") {
        const ev = e as PermissionEvent
        const id = getRequestID(ev.properties)
        if (id) pendingPermissions.delete(id)
        return
      }

      if (e.type === "question.asked") {
        const ev = e as QuestionEvent
        const qid = ev.properties.id ?? ev.properties.requestID
        if (typeof qid === "string") pendingQuestions.add(qid)
        const sessionTitle = await titleFor(ev.properties.sessionID)
        notify({
          title: truncate(sessionTitle),
          subtitle: "Has a question",
          message: ev.properties.questions?.[0]?.header ?? "Question",
          sound: "Hero",
          group: "opencode-question",
          timeout: 0,
        })
        bounceIterm()
        return
      }
      if (e.type === "question.replied" || e.type === "question.rejected") {
        const ev = e as QuestionEvent
        const qid = ev.properties.id ?? ev.properties.requestID
        if (typeof qid === "string") pendingQuestions.delete(qid)
        return
      }
    },

    "permission.ask": async (input: PermissionAskInput) => {
      const id = getRequestID(input)
      if (id) pendingPermissions.add(id)
      // input may not carry sessionID; falls back to lastSessionTitle
      const sessionTitle = await titleFor(input.sessionID)
      notify({
        title: truncate(sessionTitle),
        subtitle: "Needs permission",
        message: input.title ?? input.permission ?? "command",
        sound: "Funk",
        group: "opencode-permission",
        timeout: 0,
      })
      bounceIterm()
    },
  }
}

export default plugin
