import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync, } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const ITERM_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOTIFIER_TEMP_DIRS = new Set();
let cleanupRegistered = false;
function hasCommand(command) {
    try {
        const result = spawnSync("which", [command], {
            stdio: "ignore",
            timeout: 1000,
        });
        return result.status === 0;
    }
    catch {
        return false;
    }
}
function shellQuote(value) {
    return `'${String(value ?? "").replace(/'/g, "'\\''")}'`;
}
function escapeAppleScript(value) {
    return String(value ?? "")
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"')
        .replace(/\n/g, " ");
}
export function buildDoShellScriptCommand(wrapperPath) {
    return `do shell script quoted form of "${escapeAppleScript(wrapperPath)}"`;
}
export function shouldFallbackFromAlerterClose({ code, signal, terminatedByWatchdog, notificationClicked, }) {
    if (notificationClicked || terminatedByWatchdog)
        return false;
    return code !== 0 || signal !== null;
}
function createNotifierTempDir(isMacOS) {
    if (!isMacOS)
        return undefined;
    try {
        const directory = mkdtempSync(join(tmpdir(), "opencode-notify-"));
        try {
            chmodSync(directory, 0o700);
        }
        catch { }
        return directory;
    }
    catch {
        return undefined;
    }
}
function cleanupNotifierTempDirs() {
    for (const directory of NOTIFIER_TEMP_DIRS) {
        try {
            rmSync(directory, { recursive: true, force: true });
        }
        catch { }
    }
    NOTIFIER_TEMP_DIRS.clear();
}
function registerNotifierCleanup(directory) {
    if (!directory)
        return;
    NOTIFIER_TEMP_DIRS.add(directory);
    if (cleanupRegistered)
        return;
    cleanupRegistered = true;
    process.once("exit", cleanupNotifierTempDirs);
    for (const signal of ["SIGINT", "SIGTERM"]) {
        process.once(signal, () => {
            cleanupNotifierTempDirs();
            process.kill(process.pid, signal);
        });
    }
}
export function createNotifier() {
    const isMacOS = process.platform === "darwin";
    const notifierTempDir = createNotifierTempDir(isMacOS);
    registerNotifierCleanup(notifierTempDir);
    const itermSessionID = process.env.ITERM_SESSION_ID;
    const derivedItermUUID = itermSessionID?.includes(":")
        ? itermSessionID.split(":")[1]
        : itermSessionID;
    const itermUUID = typeof derivedItermUUID === "string" &&
        ITERM_UUID_PATTERN.test(derivedItermUUID)
        ? derivedItermUUID
        : undefined;
    const focusScriptPath = notifierTempDir
        ? join(notifierTempDir, "focus-iterm.scpt")
        : undefined;
    const hasAlerter = isMacOS && hasCommand("alerter");
    if (isMacOS && itermUUID && focusScriptPath) {
        const script = `
on run
  set targetUUID to "${itermUUID}"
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
`;
        try {
            writeFileSync(focusScriptPath, script, { flag: "wx", mode: 0o600 });
        }
        catch {
            // Click-to-focus is best effort only.
        }
    }
    const focusItermSession = () => {
        if (!itermUUID || !focusScriptPath || !existsSync(focusScriptPath))
            return;
        try {
            spawnSync("osascript", [focusScriptPath], {
                stdio: "ignore",
                timeout: 5000,
            });
        }
        catch { }
    };
    const notifyOsascript = (opts) => {
        const message = escapeAppleScript(opts.message || opts.title || "");
        const subtitle = escapeAppleScript(opts.subtitle);
        const subtitleClause = subtitle ? `subtitle "${subtitle}"` : "";
        const soundClause = opts.sound ? `sound name "${opts.sound}"` : "";
        const script = `display notification "${message}" with title "${escapeAppleScript(opts.title || "opencode")}" ${subtitleClause} ${soundClause}`;
        try {
            spawnSync("osascript", ["-e", script], {
                stdio: "ignore",
                timeout: 2000,
            });
        }
        catch { }
    };
    const notifyAlerter = (opts) => {
        const message = (opts.message && opts.message.trim()) || "(no message)";
        const args = [
            "--title",
            opts.title || "opencode",
            "--message",
            message,
            "--group",
            opts.group || "opencode-default",
        ];
        if (opts.subtitle)
            args.push("--subtitle", opts.subtitle);
        if (opts.sound)
            args.push("--sound", opts.sound);
        const requestedTimeout = opts.timeout && opts.timeout > 0 ? opts.timeout : 600;
        args.push("--timeout", String(requestedTimeout));
        if (!notifierTempDir) {
            notifyOsascript(opts);
            return;
        }
        const wrapperPath = join(notifierTempDir, `alerter-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.sh`);
        const wrapperBody = `#!/bin/bash\nexec alerter ${args.map(shellQuote).join(" ")}\n`;
        try {
            writeFileSync(wrapperPath, wrapperBody, { flag: "wx", mode: 0o700 });
        }
        catch {
            notifyOsascript(opts);
            return;
        }
        const cleanup = () => {
            try {
                unlinkSync(wrapperPath);
            }
            catch { }
        };
        let fellBack = false;
        let terminatedByWatchdog = false;
        const fallbackToOsascript = () => {
            if (fellBack)
                return;
            fellBack = true;
            notifyOsascript(opts);
        };
        let processHandle;
        try {
            processHandle = spawn("osascript", ["-e", buildDoShellScriptCommand(wrapperPath)], {
                stdio: ["ignore", "pipe", "pipe"],
            });
        }
        catch {
            cleanup();
            fallbackToOsascript();
            return;
        }
        // The watchdog intentionally caps long-lived alerter workers; if we kill the
        // child here, we do not fall back to osascript because that would duplicate
        // an alert that already had a full delivery window.
        const watchdog = setTimeout(() => {
            if (processHandle && !processHandle.killed) {
                terminatedByWatchdog = true;
                try {
                    processHandle.kill("SIGTERM");
                }
                catch { }
            }
        }, (requestedTimeout + 60) * 1000);
        watchdog.unref?.();
        let stdout = "";
        processHandle.stdout?.on("data", (chunk) => {
            stdout += chunk.toString();
        });
        processHandle.on("close", (code, signal) => {
            clearTimeout(watchdog);
            cleanup();
            const notificationClicked = stdout.trim().includes("@CONTENTCLICKED");
            if (notificationClicked) {
                focusItermSession();
                return;
            }
            if (shouldFallbackFromAlerterClose({
                code,
                signal,
                terminatedByWatchdog,
                notificationClicked,
            })) {
                fallbackToOsascript();
            }
        });
        processHandle.on("error", () => {
            clearTimeout(watchdog);
            cleanup();
            fallbackToOsascript();
        });
    };
    return {
        notify(opts) {
            if (!isMacOS)
                return;
            if (hasAlerter) {
                notifyAlerter(opts);
                return;
            }
            notifyOsascript(opts);
        },
        bounceIterm() {
            if (!isMacOS)
                return;
            if (process.env.TERM_PROGRAM !== "iTerm.app")
                return;
            try {
                spawnSync("sh", ["-c", `printf '\\e]1337;RequestAttention=once\\a' > /dev/tty`], { stdio: "ignore", timeout: 1000 });
            }
            catch { }
        },
    };
}
