// src/notify.ts
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
var ITERM_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var NOTIFIER_TEMP_DIRS = /* @__PURE__ */ new Set();
var cleanupRegistered = false;
function hasCommand(command) {
  try {
    const result = spawnSync("which", [command], {
      stdio: "ignore",
      timeout: 1e3
    });
    return result.status === 0;
  } catch {
    return false;
  }
}
function shellQuote(value) {
  return `'${String(value ?? "").replace(/'/g, "'\\''")}'`;
}
function escapeAppleScript(value) {
  return String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ");
}
function buildDoShellScriptCommand(wrapperPath) {
  return `do shell script quoted form of "${escapeAppleScript(wrapperPath)}"`;
}
function shouldFallbackFromAlerterClose({
  code,
  signal,
  terminatedByWatchdog,
  notificationClicked
}) {
  if (notificationClicked || terminatedByWatchdog) return false;
  return code !== 0 || signal !== null;
}
function createNotifierTempDir(isMacOS) {
  if (!isMacOS) return void 0;
  try {
    const directory = mkdtempSync(join(tmpdir(), "opencode-notify-"));
    try {
      chmodSync(directory, 448);
    } catch {
    }
    return directory;
  } catch {
    return void 0;
  }
}
function cleanupNotifierTempDirs() {
  for (const directory of NOTIFIER_TEMP_DIRS) {
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch {
    }
  }
  NOTIFIER_TEMP_DIRS.clear();
}
function registerNotifierCleanup(directory) {
  if (!directory) return;
  NOTIFIER_TEMP_DIRS.add(directory);
  if (cleanupRegistered) return;
  cleanupRegistered = true;
  process.once("exit", cleanupNotifierTempDirs);
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      cleanupNotifierTempDirs();
      process.kill(process.pid, signal);
    });
  }
}
function createNotifier() {
  const isMacOS = process.platform === "darwin";
  const notifierTempDir = createNotifierTempDir(isMacOS);
  registerNotifierCleanup(notifierTempDir);
  const itermSessionID = process.env.ITERM_SESSION_ID;
  const derivedItermUUID = itermSessionID?.includes(":") ? itermSessionID.split(":")[1] : itermSessionID;
  const itermUUID = typeof derivedItermUUID === "string" && ITERM_UUID_PATTERN.test(derivedItermUUID) ? derivedItermUUID : void 0;
  const focusScriptPath = notifierTempDir ? join(notifierTempDir, "focus-iterm.scpt") : void 0;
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
      writeFileSync(focusScriptPath, script, { flag: "wx", mode: 384 });
    } catch {
    }
  }
  const focusItermSession = () => {
    if (!itermUUID || !focusScriptPath || !existsSync(focusScriptPath)) return;
    try {
      spawnSync("osascript", [focusScriptPath], {
        stdio: "ignore",
        timeout: 5e3
      });
    } catch {
    }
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
        timeout: 2e3
      });
    } catch {
    }
  };
  const notifyAlerter = (opts) => {
    const message = opts.message && opts.message.trim() || "(no message)";
    const args = [
      "--title",
      opts.title || "opencode",
      "--message",
      message,
      "--group",
      opts.group || "opencode-default"
    ];
    if (opts.subtitle) args.push("--subtitle", opts.subtitle);
    if (opts.sound) args.push("--sound", opts.sound);
    const requestedTimeout = opts.timeout && opts.timeout > 0 ? opts.timeout : 600;
    args.push("--timeout", String(requestedTimeout));
    if (!notifierTempDir) {
      notifyOsascript(opts);
      return;
    }
    const wrapperPath = join(
      notifierTempDir,
      `alerter-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.sh`
    );
    const wrapperBody = `#!/bin/bash
exec alerter ${args.map(shellQuote).join(" ")}
`;
    try {
      writeFileSync(wrapperPath, wrapperBody, { flag: "wx", mode: 448 });
    } catch {
      notifyOsascript(opts);
      return;
    }
    const cleanup = () => {
      try {
        unlinkSync(wrapperPath);
      } catch {
      }
    };
    let fellBack = false;
    let terminatedByWatchdog = false;
    const fallbackToOsascript = () => {
      if (fellBack) return;
      fellBack = true;
      notifyOsascript(opts);
    };
    let processHandle;
    try {
      processHandle = spawn("osascript", ["-e", buildDoShellScriptCommand(wrapperPath)], {
        stdio: ["ignore", "pipe", "pipe"]
      });
    } catch {
      cleanup();
      fallbackToOsascript();
      return;
    }
    const watchdog = setTimeout(() => {
      if (processHandle && !processHandle.killed) {
        terminatedByWatchdog = true;
        try {
          processHandle.kill("SIGTERM");
        } catch {
        }
      }
    }, (requestedTimeout + 60) * 1e3);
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
        notificationClicked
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
      if (!isMacOS) return;
      if (hasAlerter) {
        notifyAlerter(opts);
        return;
      }
      notifyOsascript(opts);
    },
    bounceIterm() {
      if (!isMacOS) return;
      if (process.env.TERM_PROGRAM !== "iTerm.app") return;
      try {
        spawnSync(
          "sh",
          ["-c", `printf '\\e]1337;RequestAttention=once\\a' > /dev/tty`],
          { stdio: "ignore", timeout: 1e3 }
        );
      } catch {
      }
    }
  };
}

// src/config.ts
import { readFile as readFileFromDisk } from "node:fs/promises";
import { homedir } from "node:os";
import { join as join2 } from "node:path";

// node_modules/jsonc-parser/lib/esm/impl/scanner.js
function createScanner(text, ignoreTrivia = false) {
  const len = text.length;
  let pos = 0, value = "", tokenOffset = 0, token = 16, lineNumber = 0, lineStartOffset = 0, tokenLineStartOffset = 0, prevTokenLineStartOffset = 0, scanError = 0;
  function scanHexDigits(count, exact) {
    let digits = 0;
    let value2 = 0;
    while (digits < count || !exact) {
      let ch = text.charCodeAt(pos);
      if (ch >= 48 && ch <= 57) {
        value2 = value2 * 16 + ch - 48;
      } else if (ch >= 65 && ch <= 70) {
        value2 = value2 * 16 + ch - 65 + 10;
      } else if (ch >= 97 && ch <= 102) {
        value2 = value2 * 16 + ch - 97 + 10;
      } else {
        break;
      }
      pos++;
      digits++;
    }
    if (digits < count) {
      value2 = -1;
    }
    return value2;
  }
  function setPosition(newPosition) {
    pos = newPosition;
    value = "";
    tokenOffset = 0;
    token = 16;
    scanError = 0;
  }
  function scanNumber() {
    let start = pos;
    if (text.charCodeAt(pos) === 48) {
      pos++;
    } else {
      pos++;
      while (pos < text.length && isDigit(text.charCodeAt(pos))) {
        pos++;
      }
    }
    if (pos < text.length && text.charCodeAt(pos) === 46) {
      pos++;
      if (pos < text.length && isDigit(text.charCodeAt(pos))) {
        pos++;
        while (pos < text.length && isDigit(text.charCodeAt(pos))) {
          pos++;
        }
      } else {
        scanError = 3;
        return text.substring(start, pos);
      }
    }
    let end = pos;
    if (pos < text.length && (text.charCodeAt(pos) === 69 || text.charCodeAt(pos) === 101)) {
      pos++;
      if (pos < text.length && text.charCodeAt(pos) === 43 || text.charCodeAt(pos) === 45) {
        pos++;
      }
      if (pos < text.length && isDigit(text.charCodeAt(pos))) {
        pos++;
        while (pos < text.length && isDigit(text.charCodeAt(pos))) {
          pos++;
        }
        end = pos;
      } else {
        scanError = 3;
      }
    }
    return text.substring(start, end);
  }
  function scanString() {
    let result = "", start = pos;
    while (true) {
      if (pos >= len) {
        result += text.substring(start, pos);
        scanError = 2;
        break;
      }
      const ch = text.charCodeAt(pos);
      if (ch === 34) {
        result += text.substring(start, pos);
        pos++;
        break;
      }
      if (ch === 92) {
        result += text.substring(start, pos);
        pos++;
        if (pos >= len) {
          scanError = 2;
          break;
        }
        const ch2 = text.charCodeAt(pos++);
        switch (ch2) {
          case 34:
            result += '"';
            break;
          case 92:
            result += "\\";
            break;
          case 47:
            result += "/";
            break;
          case 98:
            result += "\b";
            break;
          case 102:
            result += "\f";
            break;
          case 110:
            result += "\n";
            break;
          case 114:
            result += "\r";
            break;
          case 116:
            result += "	";
            break;
          case 117:
            const ch3 = scanHexDigits(4, true);
            if (ch3 >= 0) {
              result += String.fromCharCode(ch3);
            } else {
              scanError = 4;
            }
            break;
          default:
            scanError = 5;
        }
        start = pos;
        continue;
      }
      if (ch >= 0 && ch <= 31) {
        if (isLineBreak(ch)) {
          result += text.substring(start, pos);
          scanError = 2;
          break;
        } else {
          scanError = 6;
        }
      }
      pos++;
    }
    return result;
  }
  function scanNext() {
    value = "";
    scanError = 0;
    tokenOffset = pos;
    lineStartOffset = lineNumber;
    prevTokenLineStartOffset = tokenLineStartOffset;
    if (pos >= len) {
      tokenOffset = len;
      return token = 17;
    }
    let code = text.charCodeAt(pos);
    if (isWhiteSpace(code)) {
      do {
        pos++;
        value += String.fromCharCode(code);
        code = text.charCodeAt(pos);
      } while (isWhiteSpace(code));
      return token = 15;
    }
    if (isLineBreak(code)) {
      pos++;
      value += String.fromCharCode(code);
      if (code === 13 && text.charCodeAt(pos) === 10) {
        pos++;
        value += "\n";
      }
      lineNumber++;
      tokenLineStartOffset = pos;
      return token = 14;
    }
    switch (code) {
      // tokens: []{}:,
      case 123:
        pos++;
        return token = 1;
      case 125:
        pos++;
        return token = 2;
      case 91:
        pos++;
        return token = 3;
      case 93:
        pos++;
        return token = 4;
      case 58:
        pos++;
        return token = 6;
      case 44:
        pos++;
        return token = 5;
      // strings
      case 34:
        pos++;
        value = scanString();
        return token = 10;
      // comments
      case 47:
        const start = pos - 1;
        if (text.charCodeAt(pos + 1) === 47) {
          pos += 2;
          while (pos < len) {
            if (isLineBreak(text.charCodeAt(pos))) {
              break;
            }
            pos++;
          }
          value = text.substring(start, pos);
          return token = 12;
        }
        if (text.charCodeAt(pos + 1) === 42) {
          pos += 2;
          const safeLength = len - 1;
          let commentClosed = false;
          while (pos < safeLength) {
            const ch = text.charCodeAt(pos);
            if (ch === 42 && text.charCodeAt(pos + 1) === 47) {
              pos += 2;
              commentClosed = true;
              break;
            }
            pos++;
            if (isLineBreak(ch)) {
              if (ch === 13 && text.charCodeAt(pos) === 10) {
                pos++;
              }
              lineNumber++;
              tokenLineStartOffset = pos;
            }
          }
          if (!commentClosed) {
            pos++;
            scanError = 1;
          }
          value = text.substring(start, pos);
          return token = 13;
        }
        value += String.fromCharCode(code);
        pos++;
        return token = 16;
      // numbers
      case 45:
        value += String.fromCharCode(code);
        pos++;
        if (pos === len || !isDigit(text.charCodeAt(pos))) {
          return token = 16;
        }
      // found a minus, followed by a number so
      // we fall through to proceed with scanning
      // numbers
      case 48:
      case 49:
      case 50:
      case 51:
      case 52:
      case 53:
      case 54:
      case 55:
      case 56:
      case 57:
        value += scanNumber();
        return token = 11;
      // literals and unknown symbols
      default:
        while (pos < len && isUnknownContentCharacter(code)) {
          pos++;
          code = text.charCodeAt(pos);
        }
        if (tokenOffset !== pos) {
          value = text.substring(tokenOffset, pos);
          switch (value) {
            case "true":
              return token = 8;
            case "false":
              return token = 9;
            case "null":
              return token = 7;
          }
          return token = 16;
        }
        value += String.fromCharCode(code);
        pos++;
        return token = 16;
    }
  }
  function isUnknownContentCharacter(code) {
    if (isWhiteSpace(code) || isLineBreak(code)) {
      return false;
    }
    switch (code) {
      case 125:
      case 93:
      case 123:
      case 91:
      case 34:
      case 58:
      case 44:
      case 47:
        return false;
    }
    return true;
  }
  function scanNextNonTrivia() {
    let result;
    do {
      result = scanNext();
    } while (result >= 12 && result <= 15);
    return result;
  }
  return {
    setPosition,
    getPosition: () => pos,
    scan: ignoreTrivia ? scanNextNonTrivia : scanNext,
    getToken: () => token,
    getTokenValue: () => value,
    getTokenOffset: () => tokenOffset,
    getTokenLength: () => pos - tokenOffset,
    getTokenStartLine: () => lineStartOffset,
    getTokenStartCharacter: () => tokenOffset - prevTokenLineStartOffset,
    getTokenError: () => scanError
  };
}
function isWhiteSpace(ch) {
  return ch === 32 || ch === 9;
}
function isLineBreak(ch) {
  return ch === 10 || ch === 13;
}
function isDigit(ch) {
  return ch >= 48 && ch <= 57;
}
var CharacterCodes;
(function(CharacterCodes2) {
  CharacterCodes2[CharacterCodes2["lineFeed"] = 10] = "lineFeed";
  CharacterCodes2[CharacterCodes2["carriageReturn"] = 13] = "carriageReturn";
  CharacterCodes2[CharacterCodes2["space"] = 32] = "space";
  CharacterCodes2[CharacterCodes2["_0"] = 48] = "_0";
  CharacterCodes2[CharacterCodes2["_1"] = 49] = "_1";
  CharacterCodes2[CharacterCodes2["_2"] = 50] = "_2";
  CharacterCodes2[CharacterCodes2["_3"] = 51] = "_3";
  CharacterCodes2[CharacterCodes2["_4"] = 52] = "_4";
  CharacterCodes2[CharacterCodes2["_5"] = 53] = "_5";
  CharacterCodes2[CharacterCodes2["_6"] = 54] = "_6";
  CharacterCodes2[CharacterCodes2["_7"] = 55] = "_7";
  CharacterCodes2[CharacterCodes2["_8"] = 56] = "_8";
  CharacterCodes2[CharacterCodes2["_9"] = 57] = "_9";
  CharacterCodes2[CharacterCodes2["a"] = 97] = "a";
  CharacterCodes2[CharacterCodes2["b"] = 98] = "b";
  CharacterCodes2[CharacterCodes2["c"] = 99] = "c";
  CharacterCodes2[CharacterCodes2["d"] = 100] = "d";
  CharacterCodes2[CharacterCodes2["e"] = 101] = "e";
  CharacterCodes2[CharacterCodes2["f"] = 102] = "f";
  CharacterCodes2[CharacterCodes2["g"] = 103] = "g";
  CharacterCodes2[CharacterCodes2["h"] = 104] = "h";
  CharacterCodes2[CharacterCodes2["i"] = 105] = "i";
  CharacterCodes2[CharacterCodes2["j"] = 106] = "j";
  CharacterCodes2[CharacterCodes2["k"] = 107] = "k";
  CharacterCodes2[CharacterCodes2["l"] = 108] = "l";
  CharacterCodes2[CharacterCodes2["m"] = 109] = "m";
  CharacterCodes2[CharacterCodes2["n"] = 110] = "n";
  CharacterCodes2[CharacterCodes2["o"] = 111] = "o";
  CharacterCodes2[CharacterCodes2["p"] = 112] = "p";
  CharacterCodes2[CharacterCodes2["q"] = 113] = "q";
  CharacterCodes2[CharacterCodes2["r"] = 114] = "r";
  CharacterCodes2[CharacterCodes2["s"] = 115] = "s";
  CharacterCodes2[CharacterCodes2["t"] = 116] = "t";
  CharacterCodes2[CharacterCodes2["u"] = 117] = "u";
  CharacterCodes2[CharacterCodes2["v"] = 118] = "v";
  CharacterCodes2[CharacterCodes2["w"] = 119] = "w";
  CharacterCodes2[CharacterCodes2["x"] = 120] = "x";
  CharacterCodes2[CharacterCodes2["y"] = 121] = "y";
  CharacterCodes2[CharacterCodes2["z"] = 122] = "z";
  CharacterCodes2[CharacterCodes2["A"] = 65] = "A";
  CharacterCodes2[CharacterCodes2["B"] = 66] = "B";
  CharacterCodes2[CharacterCodes2["C"] = 67] = "C";
  CharacterCodes2[CharacterCodes2["D"] = 68] = "D";
  CharacterCodes2[CharacterCodes2["E"] = 69] = "E";
  CharacterCodes2[CharacterCodes2["F"] = 70] = "F";
  CharacterCodes2[CharacterCodes2["G"] = 71] = "G";
  CharacterCodes2[CharacterCodes2["H"] = 72] = "H";
  CharacterCodes2[CharacterCodes2["I"] = 73] = "I";
  CharacterCodes2[CharacterCodes2["J"] = 74] = "J";
  CharacterCodes2[CharacterCodes2["K"] = 75] = "K";
  CharacterCodes2[CharacterCodes2["L"] = 76] = "L";
  CharacterCodes2[CharacterCodes2["M"] = 77] = "M";
  CharacterCodes2[CharacterCodes2["N"] = 78] = "N";
  CharacterCodes2[CharacterCodes2["O"] = 79] = "O";
  CharacterCodes2[CharacterCodes2["P"] = 80] = "P";
  CharacterCodes2[CharacterCodes2["Q"] = 81] = "Q";
  CharacterCodes2[CharacterCodes2["R"] = 82] = "R";
  CharacterCodes2[CharacterCodes2["S"] = 83] = "S";
  CharacterCodes2[CharacterCodes2["T"] = 84] = "T";
  CharacterCodes2[CharacterCodes2["U"] = 85] = "U";
  CharacterCodes2[CharacterCodes2["V"] = 86] = "V";
  CharacterCodes2[CharacterCodes2["W"] = 87] = "W";
  CharacterCodes2[CharacterCodes2["X"] = 88] = "X";
  CharacterCodes2[CharacterCodes2["Y"] = 89] = "Y";
  CharacterCodes2[CharacterCodes2["Z"] = 90] = "Z";
  CharacterCodes2[CharacterCodes2["asterisk"] = 42] = "asterisk";
  CharacterCodes2[CharacterCodes2["backslash"] = 92] = "backslash";
  CharacterCodes2[CharacterCodes2["closeBrace"] = 125] = "closeBrace";
  CharacterCodes2[CharacterCodes2["closeBracket"] = 93] = "closeBracket";
  CharacterCodes2[CharacterCodes2["colon"] = 58] = "colon";
  CharacterCodes2[CharacterCodes2["comma"] = 44] = "comma";
  CharacterCodes2[CharacterCodes2["dot"] = 46] = "dot";
  CharacterCodes2[CharacterCodes2["doubleQuote"] = 34] = "doubleQuote";
  CharacterCodes2[CharacterCodes2["minus"] = 45] = "minus";
  CharacterCodes2[CharacterCodes2["openBrace"] = 123] = "openBrace";
  CharacterCodes2[CharacterCodes2["openBracket"] = 91] = "openBracket";
  CharacterCodes2[CharacterCodes2["plus"] = 43] = "plus";
  CharacterCodes2[CharacterCodes2["slash"] = 47] = "slash";
  CharacterCodes2[CharacterCodes2["formFeed"] = 12] = "formFeed";
  CharacterCodes2[CharacterCodes2["tab"] = 9] = "tab";
})(CharacterCodes || (CharacterCodes = {}));

// node_modules/jsonc-parser/lib/esm/impl/string-intern.js
var cachedSpaces = new Array(20).fill(0).map((_, index) => {
  return " ".repeat(index);
});
var maxCachedValues = 200;
var cachedBreakLinesWithSpaces = {
  " ": {
    "\n": new Array(maxCachedValues).fill(0).map((_, index) => {
      return "\n" + " ".repeat(index);
    }),
    "\r": new Array(maxCachedValues).fill(0).map((_, index) => {
      return "\r" + " ".repeat(index);
    }),
    "\r\n": new Array(maxCachedValues).fill(0).map((_, index) => {
      return "\r\n" + " ".repeat(index);
    })
  },
  "	": {
    "\n": new Array(maxCachedValues).fill(0).map((_, index) => {
      return "\n" + "	".repeat(index);
    }),
    "\r": new Array(maxCachedValues).fill(0).map((_, index) => {
      return "\r" + "	".repeat(index);
    }),
    "\r\n": new Array(maxCachedValues).fill(0).map((_, index) => {
      return "\r\n" + "	".repeat(index);
    })
  }
};

// node_modules/jsonc-parser/lib/esm/impl/parser.js
var ParseOptions;
(function(ParseOptions2) {
  ParseOptions2.DEFAULT = {
    allowTrailingComma: false
  };
})(ParseOptions || (ParseOptions = {}));
function parse(text, errors = [], options = ParseOptions.DEFAULT) {
  let currentProperty = null;
  let currentParent = [];
  const previousParents = [];
  function onValue(value) {
    if (Array.isArray(currentParent)) {
      currentParent.push(value);
    } else if (currentProperty !== null) {
      currentParent[currentProperty] = value;
    }
  }
  const visitor = {
    onObjectBegin: () => {
      const object = {};
      onValue(object);
      previousParents.push(currentParent);
      currentParent = object;
      currentProperty = null;
    },
    onObjectProperty: (name) => {
      currentProperty = name;
    },
    onObjectEnd: () => {
      currentParent = previousParents.pop();
    },
    onArrayBegin: () => {
      const array = [];
      onValue(array);
      previousParents.push(currentParent);
      currentParent = array;
      currentProperty = null;
    },
    onArrayEnd: () => {
      currentParent = previousParents.pop();
    },
    onLiteralValue: onValue,
    onError: (error, offset, length) => {
      errors.push({ error, offset, length });
    }
  };
  visit(text, visitor, options);
  return currentParent[0];
}
function visit(text, visitor, options = ParseOptions.DEFAULT) {
  const _scanner = createScanner(text, false);
  const _jsonPath = [];
  let suppressedCallbacks = 0;
  function toNoArgVisit(visitFunction) {
    return visitFunction ? () => suppressedCallbacks === 0 && visitFunction(_scanner.getTokenOffset(), _scanner.getTokenLength(), _scanner.getTokenStartLine(), _scanner.getTokenStartCharacter()) : () => true;
  }
  function toOneArgVisit(visitFunction) {
    return visitFunction ? (arg) => suppressedCallbacks === 0 && visitFunction(arg, _scanner.getTokenOffset(), _scanner.getTokenLength(), _scanner.getTokenStartLine(), _scanner.getTokenStartCharacter()) : () => true;
  }
  function toOneArgVisitWithPath(visitFunction) {
    return visitFunction ? (arg) => suppressedCallbacks === 0 && visitFunction(arg, _scanner.getTokenOffset(), _scanner.getTokenLength(), _scanner.getTokenStartLine(), _scanner.getTokenStartCharacter(), () => _jsonPath.slice()) : () => true;
  }
  function toBeginVisit(visitFunction) {
    return visitFunction ? () => {
      if (suppressedCallbacks > 0) {
        suppressedCallbacks++;
      } else {
        let cbReturn = visitFunction(_scanner.getTokenOffset(), _scanner.getTokenLength(), _scanner.getTokenStartLine(), _scanner.getTokenStartCharacter(), () => _jsonPath.slice());
        if (cbReturn === false) {
          suppressedCallbacks = 1;
        }
      }
    } : () => true;
  }
  function toEndVisit(visitFunction) {
    return visitFunction ? () => {
      if (suppressedCallbacks > 0) {
        suppressedCallbacks--;
      }
      if (suppressedCallbacks === 0) {
        visitFunction(_scanner.getTokenOffset(), _scanner.getTokenLength(), _scanner.getTokenStartLine(), _scanner.getTokenStartCharacter());
      }
    } : () => true;
  }
  const onObjectBegin = toBeginVisit(visitor.onObjectBegin), onObjectProperty = toOneArgVisitWithPath(visitor.onObjectProperty), onObjectEnd = toEndVisit(visitor.onObjectEnd), onArrayBegin = toBeginVisit(visitor.onArrayBegin), onArrayEnd = toEndVisit(visitor.onArrayEnd), onLiteralValue = toOneArgVisitWithPath(visitor.onLiteralValue), onSeparator = toOneArgVisit(visitor.onSeparator), onComment = toNoArgVisit(visitor.onComment), onError = toOneArgVisit(visitor.onError);
  const disallowComments = options && options.disallowComments;
  const allowTrailingComma = options && options.allowTrailingComma;
  function scanNext() {
    while (true) {
      const token = _scanner.scan();
      switch (_scanner.getTokenError()) {
        case 4:
          handleError(
            14
            /* ParseErrorCode.InvalidUnicode */
          );
          break;
        case 5:
          handleError(
            15
            /* ParseErrorCode.InvalidEscapeCharacter */
          );
          break;
        case 3:
          handleError(
            13
            /* ParseErrorCode.UnexpectedEndOfNumber */
          );
          break;
        case 1:
          if (!disallowComments) {
            handleError(
              11
              /* ParseErrorCode.UnexpectedEndOfComment */
            );
          }
          break;
        case 2:
          handleError(
            12
            /* ParseErrorCode.UnexpectedEndOfString */
          );
          break;
        case 6:
          handleError(
            16
            /* ParseErrorCode.InvalidCharacter */
          );
          break;
      }
      switch (token) {
        case 12:
        case 13:
          if (disallowComments) {
            handleError(
              10
              /* ParseErrorCode.InvalidCommentToken */
            );
          } else {
            onComment();
          }
          break;
        case 16:
          handleError(
            1
            /* ParseErrorCode.InvalidSymbol */
          );
          break;
        case 15:
        case 14:
          break;
        default:
          return token;
      }
    }
  }
  function handleError(error, skipUntilAfter = [], skipUntil = []) {
    onError(error);
    if (skipUntilAfter.length + skipUntil.length > 0) {
      let token = _scanner.getToken();
      while (token !== 17) {
        if (skipUntilAfter.indexOf(token) !== -1) {
          scanNext();
          break;
        } else if (skipUntil.indexOf(token) !== -1) {
          break;
        }
        token = scanNext();
      }
    }
  }
  function parseString(isValue) {
    const value = _scanner.getTokenValue();
    if (isValue) {
      onLiteralValue(value);
    } else {
      onObjectProperty(value);
      _jsonPath.push(value);
    }
    scanNext();
    return true;
  }
  function parseLiteral() {
    switch (_scanner.getToken()) {
      case 11:
        const tokenValue = _scanner.getTokenValue();
        let value = Number(tokenValue);
        if (isNaN(value)) {
          handleError(
            2
            /* ParseErrorCode.InvalidNumberFormat */
          );
          value = 0;
        }
        onLiteralValue(value);
        break;
      case 7:
        onLiteralValue(null);
        break;
      case 8:
        onLiteralValue(true);
        break;
      case 9:
        onLiteralValue(false);
        break;
      default:
        return false;
    }
    scanNext();
    return true;
  }
  function parseProperty() {
    if (_scanner.getToken() !== 10) {
      handleError(3, [], [
        2,
        5
        /* SyntaxKind.CommaToken */
      ]);
      return false;
    }
    parseString(false);
    if (_scanner.getToken() === 6) {
      onSeparator(":");
      scanNext();
      if (!parseValue()) {
        handleError(4, [], [
          2,
          5
          /* SyntaxKind.CommaToken */
        ]);
      }
    } else {
      handleError(5, [], [
        2,
        5
        /* SyntaxKind.CommaToken */
      ]);
    }
    _jsonPath.pop();
    return true;
  }
  function parseObject() {
    onObjectBegin();
    scanNext();
    let needsComma = false;
    while (_scanner.getToken() !== 2 && _scanner.getToken() !== 17) {
      if (_scanner.getToken() === 5) {
        if (!needsComma) {
          handleError(4, [], []);
        }
        onSeparator(",");
        scanNext();
        if (_scanner.getToken() === 2 && allowTrailingComma) {
          break;
        }
      } else if (needsComma) {
        handleError(6, [], []);
      }
      if (!parseProperty()) {
        handleError(4, [], [
          2,
          5
          /* SyntaxKind.CommaToken */
        ]);
      }
      needsComma = true;
    }
    onObjectEnd();
    if (_scanner.getToken() !== 2) {
      handleError(7, [
        2
        /* SyntaxKind.CloseBraceToken */
      ], []);
    } else {
      scanNext();
    }
    return true;
  }
  function parseArray() {
    onArrayBegin();
    scanNext();
    let isFirstElement = true;
    let needsComma = false;
    while (_scanner.getToken() !== 4 && _scanner.getToken() !== 17) {
      if (_scanner.getToken() === 5) {
        if (!needsComma) {
          handleError(4, [], []);
        }
        onSeparator(",");
        scanNext();
        if (_scanner.getToken() === 4 && allowTrailingComma) {
          break;
        }
      } else if (needsComma) {
        handleError(6, [], []);
      }
      if (isFirstElement) {
        _jsonPath.push(0);
        isFirstElement = false;
      } else {
        _jsonPath[_jsonPath.length - 1]++;
      }
      if (!parseValue()) {
        handleError(4, [], [
          4,
          5
          /* SyntaxKind.CommaToken */
        ]);
      }
      needsComma = true;
    }
    onArrayEnd();
    if (!isFirstElement) {
      _jsonPath.pop();
    }
    if (_scanner.getToken() !== 4) {
      handleError(8, [
        4
        /* SyntaxKind.CloseBracketToken */
      ], []);
    } else {
      scanNext();
    }
    return true;
  }
  function parseValue() {
    switch (_scanner.getToken()) {
      case 3:
        return parseArray();
      case 1:
        return parseObject();
      case 10:
        return parseString(true);
      default:
        return parseLiteral();
    }
  }
  scanNext();
  if (_scanner.getToken() === 17) {
    if (options.allowEmptyContent) {
      return true;
    }
    handleError(4, [], []);
    return false;
  }
  if (!parseValue()) {
    handleError(4, [], []);
    return false;
  }
  if (_scanner.getToken() !== 17) {
    handleError(9, [], []);
  }
  return true;
}

// node_modules/jsonc-parser/lib/esm/main.js
var ScanError;
(function(ScanError2) {
  ScanError2[ScanError2["None"] = 0] = "None";
  ScanError2[ScanError2["UnexpectedEndOfComment"] = 1] = "UnexpectedEndOfComment";
  ScanError2[ScanError2["UnexpectedEndOfString"] = 2] = "UnexpectedEndOfString";
  ScanError2[ScanError2["UnexpectedEndOfNumber"] = 3] = "UnexpectedEndOfNumber";
  ScanError2[ScanError2["InvalidUnicode"] = 4] = "InvalidUnicode";
  ScanError2[ScanError2["InvalidEscapeCharacter"] = 5] = "InvalidEscapeCharacter";
  ScanError2[ScanError2["InvalidCharacter"] = 6] = "InvalidCharacter";
})(ScanError || (ScanError = {}));
var SyntaxKind;
(function(SyntaxKind2) {
  SyntaxKind2[SyntaxKind2["OpenBraceToken"] = 1] = "OpenBraceToken";
  SyntaxKind2[SyntaxKind2["CloseBraceToken"] = 2] = "CloseBraceToken";
  SyntaxKind2[SyntaxKind2["OpenBracketToken"] = 3] = "OpenBracketToken";
  SyntaxKind2[SyntaxKind2["CloseBracketToken"] = 4] = "CloseBracketToken";
  SyntaxKind2[SyntaxKind2["CommaToken"] = 5] = "CommaToken";
  SyntaxKind2[SyntaxKind2["ColonToken"] = 6] = "ColonToken";
  SyntaxKind2[SyntaxKind2["NullKeyword"] = 7] = "NullKeyword";
  SyntaxKind2[SyntaxKind2["TrueKeyword"] = 8] = "TrueKeyword";
  SyntaxKind2[SyntaxKind2["FalseKeyword"] = 9] = "FalseKeyword";
  SyntaxKind2[SyntaxKind2["StringLiteral"] = 10] = "StringLiteral";
  SyntaxKind2[SyntaxKind2["NumericLiteral"] = 11] = "NumericLiteral";
  SyntaxKind2[SyntaxKind2["LineCommentTrivia"] = 12] = "LineCommentTrivia";
  SyntaxKind2[SyntaxKind2["BlockCommentTrivia"] = 13] = "BlockCommentTrivia";
  SyntaxKind2[SyntaxKind2["LineBreakTrivia"] = 14] = "LineBreakTrivia";
  SyntaxKind2[SyntaxKind2["Trivia"] = 15] = "Trivia";
  SyntaxKind2[SyntaxKind2["Unknown"] = 16] = "Unknown";
  SyntaxKind2[SyntaxKind2["EOF"] = 17] = "EOF";
})(SyntaxKind || (SyntaxKind = {}));
var parse2 = parse;
var ParseErrorCode;
(function(ParseErrorCode2) {
  ParseErrorCode2[ParseErrorCode2["InvalidSymbol"] = 1] = "InvalidSymbol";
  ParseErrorCode2[ParseErrorCode2["InvalidNumberFormat"] = 2] = "InvalidNumberFormat";
  ParseErrorCode2[ParseErrorCode2["PropertyNameExpected"] = 3] = "PropertyNameExpected";
  ParseErrorCode2[ParseErrorCode2["ValueExpected"] = 4] = "ValueExpected";
  ParseErrorCode2[ParseErrorCode2["ColonExpected"] = 5] = "ColonExpected";
  ParseErrorCode2[ParseErrorCode2["CommaExpected"] = 6] = "CommaExpected";
  ParseErrorCode2[ParseErrorCode2["CloseBraceExpected"] = 7] = "CloseBraceExpected";
  ParseErrorCode2[ParseErrorCode2["CloseBracketExpected"] = 8] = "CloseBracketExpected";
  ParseErrorCode2[ParseErrorCode2["EndOfFileExpected"] = 9] = "EndOfFileExpected";
  ParseErrorCode2[ParseErrorCode2["InvalidCommentToken"] = 10] = "InvalidCommentToken";
  ParseErrorCode2[ParseErrorCode2["UnexpectedEndOfComment"] = 11] = "UnexpectedEndOfComment";
  ParseErrorCode2[ParseErrorCode2["UnexpectedEndOfString"] = 12] = "UnexpectedEndOfString";
  ParseErrorCode2[ParseErrorCode2["UnexpectedEndOfNumber"] = 13] = "UnexpectedEndOfNumber";
  ParseErrorCode2[ParseErrorCode2["InvalidUnicode"] = 14] = "InvalidUnicode";
  ParseErrorCode2[ParseErrorCode2["InvalidEscapeCharacter"] = 15] = "InvalidEscapeCharacter";
  ParseErrorCode2[ParseErrorCode2["InvalidCharacter"] = 16] = "InvalidCharacter";
})(ParseErrorCode || (ParseErrorCode = {}));

// src/config.ts
var BUILTIN_NOTIFICATION_PROFILES = {
  done: { timeoutSeconds: 8, soundEnabled: true, sound: "Glass" },
  error: { timeoutSeconds: 30, soundEnabled: true, sound: "Basso" },
  permission: { timeoutSeconds: 600, soundEnabled: true, sound: "Funk" },
  question: { timeoutSeconds: 600, soundEnabled: true, sound: "Hero" }
};
function isRecord(value) {
  return typeof value === "object" && value !== null;
}
function readBoolean(value) {
  return typeof value === "boolean" ? value : void 0;
}
function readPositiveFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
}
function readTrimmedString(value) {
  if (typeof value !== "string") return void 0;
  const trimmed = value.trim();
  return trimmed === "" ? void 0 : trimmed;
}
function readRawNotificationDefaultsConfig(value) {
  if (!isRecord(value)) return void 0;
  const soundEnabled = readBoolean(value.soundEnabled);
  return soundEnabled === void 0 ? void 0 : { soundEnabled };
}
function readRawNotificationProfileConfig(value) {
  if (!isRecord(value)) return void 0;
  const config = {
    soundEnabled: readBoolean(value.soundEnabled),
    sound: readTrimmedString(value.sound),
    timeoutSeconds: readPositiveFiniteNumber(value.timeoutSeconds)
  };
  if (config.soundEnabled === void 0 && config.sound === void 0 && config.timeoutSeconds === void 0) {
    return void 0;
  }
  return config;
}
function cloneProfile(profile) {
  return profile.sound === void 0 ? {
    timeoutSeconds: profile.timeoutSeconds,
    soundEnabled: profile.soundEnabled
  } : { ...profile };
}
function resolveProfile(defaults, baselineSoundEnabled, override) {
  const soundEnabled = readBoolean(override?.soundEnabled) ?? baselineSoundEnabled ?? defaults.soundEnabled;
  const timeoutSeconds = readPositiveFiniteNumber(override?.timeoutSeconds) ?? defaults.timeoutSeconds;
  const sound = readTrimmedString(override?.sound) ?? defaults.sound;
  return soundEnabled ? { timeoutSeconds, soundEnabled, sound } : { timeoutSeconds, soundEnabled };
}
function isMissingFileError(error) {
  return isRecord(error) && error.code === "ENOENT";
}
async function readTextFile(path) {
  return readFileFromDisk(path, "utf8");
}
function resolveConfigPath(homeDirectory = homedir()) {
  return join2(homeDirectory, ".config", "opencode", "opencode-iterm-notify.jsonc");
}
function getDefaultNotificationProfiles() {
  return {
    done: cloneProfile(BUILTIN_NOTIFICATION_PROFILES.done),
    error: cloneProfile(BUILTIN_NOTIFICATION_PROFILES.error),
    permission: cloneProfile(BUILTIN_NOTIFICATION_PROFILES.permission),
    question: cloneProfile(BUILTIN_NOTIFICATION_PROFILES.question)
  };
}
function parseNotificationConfig(text, options = {}) {
  const errors = [];
  const parseJsonc = options.loadParser?.().parse ?? parse2;
  const parsed = parseJsonc(text, errors, {
    allowTrailingComma: true,
    disallowComments: false
  });
  if (errors.length > 0 || !isRecord(parsed)) return void 0;
  return {
    defaults: readRawNotificationDefaultsConfig(parsed.defaults),
    done: readRawNotificationProfileConfig(parsed.done),
    error: readRawNotificationProfileConfig(parsed.error),
    permission: readRawNotificationProfileConfig(parsed.permission),
    question: readRawNotificationProfileConfig(parsed.question)
  };
}
function resolveNotificationProfiles(config) {
  const defaults = getDefaultNotificationProfiles();
  const baselineSoundEnabled = readBoolean(config?.defaults?.soundEnabled);
  return {
    done: resolveProfile(defaults.done, baselineSoundEnabled, config?.done),
    error: resolveProfile(defaults.error, baselineSoundEnabled, config?.error),
    permission: resolveProfile(
      defaults.permission,
      baselineSoundEnabled,
      config?.permission
    ),
    question: resolveProfile(
      defaults.question,
      baselineSoundEnabled,
      config?.question
    )
  };
}
async function loadNotificationProfiles(options = {}) {
  const configPath = options.configPath ?? resolveConfigPath(options.homeDirectory);
  const readFile = options.readFile ?? readTextFile;
  try {
    const rawConfig = parseNotificationConfig(await readFile(configPath), options);
    return resolveNotificationProfiles(rawConfig);
  } catch (error) {
    if (isMissingFileError(error)) return getDefaultNotificationProfiles();
    throw error;
  }
}

// src/state.ts
function normalizeID(value) {
  if (typeof value !== "string") return void 0;
  const trimmed = value.trim();
  return trimmed === "" ? void 0 : trimmed;
}
function createSessionState() {
  const pendingBySession = /* @__PURE__ */ new Map();
  const requestIndex = {
    permissions: /* @__PURE__ */ new Map(),
    questions: /* @__PURE__ */ new Map()
  };
  const titlesBySession = /* @__PURE__ */ new Map();
  const ensureBuckets = (sessionID) => {
    let buckets = pendingBySession.get(sessionID);
    if (!buckets) {
      buckets = {
        anonymous: false,
        permissions: /* @__PURE__ */ new Set(),
        questions: /* @__PURE__ */ new Set()
      };
      pendingBySession.set(sessionID, buckets);
    }
    return buckets;
  };
  const clearEmptySession = (sessionID) => {
    const buckets = pendingBySession.get(sessionID);
    if (!buckets) return;
    if (buckets.anonymous || buckets.permissions.size > 0 || buckets.questions.size > 0) {
      return;
    }
    pendingBySession.delete(sessionID);
  };
  const addRequestIndex = (sessionID, requestID, key) => {
    let sessions = requestIndex[key].get(requestID);
    if (!sessions) {
      sessions = /* @__PURE__ */ new Set();
      requestIndex[key].set(requestID, sessions);
    }
    sessions.add(sessionID);
  };
  const removeRequestIndex = (sessionID, requestID, key) => {
    const sessions = requestIndex[key].get(requestID);
    if (!sessions) return;
    sessions.delete(sessionID);
    if (sessions.size === 0) {
      requestIndex[key].delete(requestID);
    }
  };
  const uniqueOwningSession = (requestID, key) => {
    const sessions = requestIndex[key].get(requestID);
    if (!sessions || sessions.size !== 1) return void 0;
    return sessions.values().next().value;
  };
  const markPending = (sessionID, requestID, key) => {
    const normalizedSessionID = normalizeID(sessionID);
    const normalizedRequestID = normalizeID(requestID);
    if (!normalizedSessionID || !normalizedRequestID) {
      return { tracked: false, duplicate: false };
    }
    const bucket = ensureBuckets(normalizedSessionID)[key];
    const duplicate = bucket.has(normalizedRequestID);
    bucket.add(normalizedRequestID);
    addRequestIndex(normalizedSessionID, normalizedRequestID, key);
    return { tracked: true, duplicate };
  };
  const clearPending = (sessionID, requestID, key) => {
    const normalizedSessionID = normalizeID(sessionID);
    const normalizedRequestID = normalizeID(requestID);
    if (!normalizedRequestID) return;
    const requestedBuckets = normalizedSessionID ? pendingBySession.get(normalizedSessionID) : void 0;
    const owningSessionID = requestedBuckets?.[key].has(normalizedRequestID) ? normalizedSessionID : uniqueOwningSession(normalizedRequestID, key);
    if (!owningSessionID) return;
    const buckets = pendingBySession.get(owningSessionID);
    if (!buckets || !buckets[key].has(normalizedRequestID)) return;
    buckets[key].delete(normalizedRequestID);
    removeRequestIndex(owningSessionID, normalizedRequestID, key);
    clearEmptySession(owningSessionID);
  };
  const clearPendingStrict = (sessionID, requestID, key) => {
    const normalizedSessionID = normalizeID(sessionID);
    const normalizedRequestID = normalizeID(requestID);
    if (!normalizedSessionID || !normalizedRequestID) return;
    const buckets = pendingBySession.get(normalizedSessionID);
    if (!buckets || !buckets[key].has(normalizedRequestID)) return;
    buckets[key].delete(normalizedRequestID);
    removeRequestIndex(normalizedSessionID, normalizedRequestID, key);
    clearEmptySession(normalizedSessionID);
  };
  const clearSinglePending = (sessionID, key) => {
    const normalizedSessionID = normalizeID(sessionID);
    if (!normalizedSessionID) return;
    const buckets = pendingBySession.get(normalizedSessionID);
    const bucket = buckets?.[key];
    if (!bucket || bucket.size !== 1) return;
    const requestID = bucket.values().next().value;
    if (!requestID) return;
    bucket.delete(requestID);
    removeRequestIndex(normalizedSessionID, requestID, key);
    clearEmptySession(normalizedSessionID);
  };
  const markAnonymousPending = (sessionID) => {
    const normalizedSessionID = normalizeID(sessionID);
    if (!normalizedSessionID) return;
    ensureBuckets(normalizedSessionID).anonymous = true;
  };
  const clearAnonymousPending = (sessionID) => {
    const normalizedSessionID = normalizeID(sessionID);
    if (!normalizedSessionID) return;
    const buckets = pendingBySession.get(normalizedSessionID);
    if (!buckets) return;
    buckets.anonymous = false;
    clearEmptySession(normalizedSessionID);
  };
  return {
    markPermissionPending(sessionID, requestID) {
      return markPending(sessionID, requestID, "permissions");
    },
    clearPermissionPending(sessionID, requestID) {
      clearPending(sessionID, requestID, "permissions");
    },
    clearPermissionPendingStrict(sessionID, requestID) {
      clearPendingStrict(sessionID, requestID, "permissions");
    },
    clearSinglePendingPermission(sessionID) {
      clearSinglePending(sessionID, "permissions");
    },
    markQuestionPending(sessionID, requestID) {
      return markPending(sessionID, requestID, "questions");
    },
    clearQuestionPending(sessionID, requestID) {
      clearPending(sessionID, requestID, "questions");
    },
    clearQuestionPendingStrict(sessionID, requestID) {
      clearPendingStrict(sessionID, requestID, "questions");
    },
    clearSinglePendingQuestion(sessionID) {
      clearSinglePending(sessionID, "questions");
    },
    markAnonymousPending(sessionID) {
      markAnonymousPending(sessionID);
    },
    clearAnonymousPending(sessionID) {
      clearAnonymousPending(sessionID);
    },
    clearAll() {
      pendingBySession.clear();
      requestIndex.permissions.clear();
      requestIndex.questions.clear();
      titlesBySession.clear();
    },
    clearSession(sessionID) {
      const normalizedSessionID = normalizeID(sessionID);
      if (!normalizedSessionID) return;
      const buckets = pendingBySession.get(normalizedSessionID);
      if (buckets) {
        for (const requestID of buckets.permissions) {
          removeRequestIndex(normalizedSessionID, requestID, "permissions");
        }
        for (const requestID of buckets.questions) {
          removeRequestIndex(normalizedSessionID, requestID, "questions");
        }
      }
      pendingBySession.delete(normalizedSessionID);
      titlesBySession.delete(normalizedSessionID);
    },
    isSessionWaiting(sessionID) {
      const normalizedSessionID = normalizeID(sessionID);
      if (!normalizedSessionID) return false;
      const buckets = pendingBySession.get(normalizedSessionID);
      if (!buckets) return false;
      return buckets.anonymous || buckets.permissions.size > 0 || buckets.questions.size > 0;
    },
    rememberTitle(sessionID, title) {
      const normalizedSessionID = normalizeID(sessionID);
      if (!normalizedSessionID || typeof title !== "string") return;
      titlesBySession.set(normalizedSessionID, title);
    },
    titleFor(sessionID) {
      const normalizedSessionID = normalizeID(sessionID);
      if (!normalizedSessionID) return void 0;
      return titlesBySession.get(normalizedSessionID);
    }
  };
}

// src/types.ts
function normalizeRequestID(value) {
  if (typeof value !== "string") return void 0;
  const trimmed = value.trim();
  return trimmed === "" ? void 0 : trimmed;
}
function getPermissionRequestID(source) {
  if (!source) return void 0;
  return normalizeRequestID(source.id ?? source.requestID ?? source.permissionID);
}
function getQuestionRequestID(source) {
  if (!source) return void 0;
  return normalizeRequestID(source.id ?? source.requestID);
}
function truncateTitle(value, max = 60) {
  if (typeof value !== "string" || value.length === 0) return void 0;
  if (value.length <= max) return value;
  return value.slice(0, max - 1) + "\u2026";
}

// src/plugin.ts
var DEFAULT_TITLE = "opencode";
function isRecord2(value) {
  return typeof value === "object" && value !== null;
}
function readString(value) {
  return typeof value === "string" ? value : void 0;
}
function readNormalizedString(value) {
  const raw = readString(value);
  if (raw === void 0) return void 0;
  const trimmed = raw.trim();
  return trimmed === "" ? void 0 : trimmed;
}
function getEventType(event) {
  return isRecord2(event) ? readNormalizedString(event.type) : void 0;
}
function getProperties(event) {
  if (!isRecord2(event)) return void 0;
  return isRecord2(event.properties) ? event.properties : void 0;
}
function hasOwnField(properties, key) {
  return Object.prototype.hasOwnProperty.call(properties, key);
}
function hasPermissionLifecycleField(properties) {
  return hasOwnField(properties, "id") || hasOwnField(properties, "requestID") || hasOwnField(properties, "permissionID");
}
function hasQuestionLifecycleField(properties) {
  return hasOwnField(properties, "id") || hasOwnField(properties, "requestID");
}
function normalizeSessionStatusEvent(event) {
  const properties = getProperties(event);
  if (!properties) return null;
  const sessionID = readNormalizedString(properties.sessionID);
  const status = isRecord2(properties.status) ? readNormalizedString(properties.status.type) : void 0;
  if (!sessionID) return null;
  if (status !== "busy" && status !== "idle") return null;
  return { sessionID, statusType: status };
}
function normalizeSessionErrorEvent(event) {
  const properties = getProperties(event);
  if (!properties) return null;
  const normalized = {
    sessionID: readNormalizedString(properties.sessionID),
    message: readNormalizedString(properties.message),
    error: readNormalizedString(properties.error)
  };
  if (normalized.sessionID === void 0 && normalized.message === void 0 && normalized.error === void 0) {
    return null;
  }
  return normalized;
}
function normalizePermissionInput(input) {
  if (!isRecord2(input)) return null;
  const normalized = {
    id: readNormalizedString(input.id),
    requestID: readNormalizedString(input.requestID),
    permissionID: readNormalizedString(input.permissionID),
    sessionID: readNormalizedString(input.sessionID),
    title: readNormalizedString(input.title),
    permission: readNormalizedString(input.permission)
  };
  if (normalized.id === void 0 && normalized.requestID === void 0 && normalized.permissionID === void 0 && normalized.sessionID === void 0 && normalized.title === void 0 && normalized.permission === void 0) {
    return null;
  }
  return normalized;
}
function normalizeQuestionEvent(event) {
  const properties = getProperties(event);
  if (!properties) return null;
  let header;
  if (Array.isArray(properties.questions)) {
    for (const question of properties.questions) {
      if (!isRecord2(question)) continue;
      header = readNormalizedString(question.header);
      if (header !== void 0) break;
    }
  }
  const normalized = {
    id: readNormalizedString(properties.id),
    requestID: readNormalizedString(properties.requestID),
    sessionID: readNormalizedString(properties.sessionID),
    questions: header === void 0 ? void 0 : [{ header }]
  };
  if (normalized.id === void 0 && normalized.requestID === void 0 && normalized.sessionID === void 0 && normalized.questions === void 0) {
    return null;
  }
  return normalized;
}
function formatTitle(title) {
  return truncateTitle(title) ?? DEFAULT_TITLE;
}
function hasPermissionMessage(input) {
  return input.title !== void 0 || input.permission !== void 0;
}
function hasQuestionHeader(event) {
  return event.questions?.[0]?.header !== void 0;
}
function withNotificationProfile(profile, notification) {
  return !profile.soundEnabled || profile.sound === void 0 ? { ...notification, timeout: profile.timeoutSeconds } : {
    ...notification,
    sound: profile.sound,
    timeout: profile.timeoutSeconds
  };
}
function createPluginRuntime({
  fetchSession,
  notifier,
  notificationProfiles
}) {
  const profiles = notificationProfiles ?? getDefaultNotificationProfiles();
  const state = createSessionState();
  const idleStateBySession = /* @__PURE__ */ new Map();
  let nextIdleToken = 0;
  const rememberSession = (sessionID, session) => {
    state.rememberTitle(sessionID, session.title);
  };
  const clearIdleState = (sessionID) => {
    if (!sessionID) return;
    idleStateBySession.delete(sessionID);
  };
  const clearAllIdleState = () => {
    idleStateBySession.clear();
  };
  const markWaiting = (sessionID, requestID, markTracked) => {
    if (!sessionID) return { duplicate: false };
    markSessionActive(sessionID);
    if (requestID === void 0) {
      state.markAnonymousPending(sessionID);
      return { duplicate: false };
    }
    return markTracked(sessionID, requestID);
  };
  const markSessionActive = (sessionID) => {
    clearIdleState(sessionID);
  };
  const loadSession = async (sessionID) => {
    if (!sessionID) return null;
    const session = await fetchSession(sessionID);
    if (session) {
      rememberSession(sessionID, session);
    }
    return session;
  };
  const titleFor = async (sessionID) => {
    if (!sessionID) {
      return formatTitle(void 0);
    }
    const session = await loadSession(sessionID);
    const freshTitle = truncateTitle(session?.title);
    if (freshTitle !== void 0) {
      return freshTitle;
    }
    return formatTitle(state.titleFor(sessionID));
  };
  const notifyPermission = async (input, duplicate) => {
    if (duplicate) return;
    notifier.notify(
      withNotificationProfile(profiles.permission, {
        title: await titleFor(input.sessionID),
        subtitle: "Needs permission",
        message: input.title ?? input.permission ?? "command",
        group: "opencode-permission"
      })
    );
    notifier.bounceIterm();
  };
  const notifyQuestion = async (event, duplicate) => {
    if (duplicate) return;
    notifier.notify(
      withNotificationProfile(profiles.question, {
        title: await titleFor(event.sessionID),
        subtitle: "Has a question",
        message: event.questions?.[0]?.header ?? "Question",
        group: "opencode-question"
      })
    );
    notifier.bounceIterm();
  };
  return {
    async handleEvent(event) {
      const eventType = getEventType(event);
      if (eventType === "session.status") {
        const sessionEvent = normalizeSessionStatusEvent(event);
        if (!sessionEvent) return;
        if (sessionEvent.statusType === "busy") {
          clearIdleState(sessionEvent.sessionID);
          state.clearAnonymousPending(sessionEvent.sessionID);
          return;
        }
        const existingIdleState = idleStateBySession.get(sessionEvent.sessionID);
        if (existingIdleState) return;
        if (state.isSessionWaiting(sessionEvent.sessionID)) return;
        const token = ++nextIdleToken;
        idleStateBySession.set(sessionEvent.sessionID, {
          phase: "pending",
          token
        });
        const session = await loadSession(sessionEvent.sessionID);
        const currentIdleState = idleStateBySession.get(sessionEvent.sessionID);
        if (!currentIdleState || currentIdleState.phase !== "pending" || currentIdleState.token !== token) {
          return;
        }
        if (!session || state.isSessionWaiting(sessionEvent.sessionID)) {
          idleStateBySession.delete(sessionEvent.sessionID);
          return;
        }
        if (session.parentID !== null) {
          if (session.parentID === void 0) {
            idleStateBySession.delete(sessionEvent.sessionID);
            return;
          }
          idleStateBySession.set(sessionEvent.sessionID, {
            phase: "child",
            token
          });
          return;
        }
        notifier.notify(
          withNotificationProfile(profiles.done, {
            title: formatTitle(session.title ?? state.titleFor(sessionEvent.sessionID)),
            subtitle: "Done",
            message: "Task complete",
            group: "opencode-done"
          })
        );
        notifier.bounceIterm();
        idleStateBySession.set(sessionEvent.sessionID, {
          phase: "notified",
          token
        });
        return;
      }
      if (eventType === "session.error") {
        const sessionEvent = normalizeSessionErrorEvent(event);
        if (!sessionEvent) return;
        const title = await titleFor(sessionEvent.sessionID);
        if (sessionEvent.sessionID === void 0) {
          clearAllIdleState();
          state.clearAll();
        } else {
          clearIdleState(sessionEvent.sessionID);
          state.clearSession(sessionEvent.sessionID);
        }
        notifier.notify(
          withNotificationProfile(profiles.error, {
            title,
            subtitle: "Error",
            message: sessionEvent.message ?? sessionEvent.error ?? "Session error",
            group: "opencode-error"
          })
        );
        notifier.bounceIterm();
        return;
      }
      if (eventType === "permission.asked" || eventType === "permission.updated") {
        const permissionEvent = normalizePermissionInput(getProperties(event));
        if (!permissionEvent) return;
        const requestID = getPermissionRequestID(permissionEvent);
        const tracking = markWaiting(
          permissionEvent.sessionID,
          requestID,
          state.markPermissionPending
        );
        if (!hasPermissionMessage(permissionEvent)) return;
        await notifyPermission(permissionEvent, tracking.duplicate);
        return;
      }
      if (eventType === "permission.replied") {
        const properties = getProperties(event);
        if (!properties) return;
        const permissionEvent = normalizePermissionInput(properties);
        const requestID = permissionEvent ? getPermissionRequestID(permissionEvent) : void 0;
        const sessionID = permissionEvent?.sessionID;
        const sessionIDProvided = hasOwnField(properties, "sessionID");
        const lifecycleIDProvided = hasPermissionLifecycleField(properties);
        if (sessionIDProvided && sessionID !== void 0) {
          state.clearAnonymousPending(sessionID);
        }
        if (requestID !== void 0) {
          if (!sessionIDProvided) {
            state.clearPermissionPending(void 0, requestID);
            return;
          }
          if (sessionID === void 0) return;
          state.clearPermissionPendingStrict(sessionID, requestID);
          return;
        }
        if (!lifecycleIDProvided && sessionIDProvided && sessionID !== void 0) {
          state.clearSinglePendingPermission(sessionID);
        }
        return;
      }
      if (eventType === "question.asked") {
        const questionEvent = normalizeQuestionEvent(event);
        if (!questionEvent) return;
        const tracking = markWaiting(
          questionEvent.sessionID,
          getQuestionRequestID(questionEvent),
          state.markQuestionPending
        );
        if (!hasQuestionHeader(questionEvent)) return;
        await notifyQuestion(questionEvent, tracking.duplicate);
        return;
      }
      if (eventType === "question.replied" || eventType === "question.rejected") {
        const properties = getProperties(event);
        if (!properties) return;
        const questionEvent = normalizeQuestionEvent(event);
        const requestID = questionEvent ? getQuestionRequestID(questionEvent) : void 0;
        const sessionID = questionEvent?.sessionID;
        const sessionIDProvided = hasOwnField(properties, "sessionID");
        const lifecycleIDProvided = hasQuestionLifecycleField(properties);
        if (sessionIDProvided && sessionID !== void 0) {
          state.clearAnonymousPending(sessionID);
        }
        if (requestID !== void 0) {
          if (!sessionIDProvided) {
            state.clearQuestionPending(void 0, requestID);
            return;
          }
          if (sessionID === void 0) return;
          state.clearQuestionPendingStrict(sessionID, requestID);
          return;
        }
        if (!lifecycleIDProvided && sessionIDProvided && sessionID !== void 0) {
          state.clearSinglePendingQuestion(sessionID);
        }
        return;
      }
    },
    async handlePermissionAsk(input) {
      const permissionInput = normalizePermissionInput(input);
      if (!permissionInput) return;
      const tracking = markWaiting(
        permissionInput.sessionID,
        getPermissionRequestID(permissionInput),
        state.markPermissionPending
      );
      if (!hasPermissionMessage(permissionInput)) return;
      await notifyPermission(permissionInput, tracking.duplicate);
    }
  };
}

// src/runtime-notification-profiles.ts
function isResolvedNotificationProfile(value) {
  return typeof value === "object" && value !== null && typeof value.timeoutSeconds === "number" && typeof value.soundEnabled === "boolean" && (value.sound === void 0 || typeof value.sound === "string");
}
function isResolvedNotificationProfiles(value) {
  if (typeof value !== "object" || value === null) return false;
  const profiles = value;
  return isResolvedNotificationProfile(profiles.done) && isResolvedNotificationProfile(profiles.error) && isResolvedNotificationProfile(profiles.permission) && isResolvedNotificationProfile(profiles.question);
}
async function loadRuntimeNotificationProfiles(options = {}) {
  const defaults = options.getDefaultNotificationProfiles?.() ?? getDefaultNotificationProfiles();
  const readProfiles = options.loadNotificationProfiles ?? loadNotificationProfiles;
  try {
    const profiles = await readProfiles();
    return isResolvedNotificationProfiles(profiles) ? profiles : defaults;
  } catch {
    return defaults;
  }
}

// src/session.ts
function isRecord3(value) {
  return typeof value === "object" && value !== null;
}
function normalizeString(value) {
  const trimmed = value.trim();
  return trimmed === "" ? void 0 : trimmed;
}
async function fetchSessionRecord(client, sessionID) {
  try {
    const response = await client.session.get({ path: { id: sessionID } });
    const data = response.data;
    if (!isRecord3(data)) return null;
    const hasTitle = Object.prototype.hasOwnProperty.call(data, "title");
    const hasParentID = Object.prototype.hasOwnProperty.call(data, "parentID");
    if (!hasTitle && !hasParentID) return null;
    if (hasTitle && typeof data.title !== "string") return null;
    if (hasParentID && data.parentID !== null && typeof data.parentID !== "string") {
      return null;
    }
    const title = hasTitle ? normalizeString(data.title) : void 0;
    const record = {};
    if (title !== void 0) {
      record.title = title;
    }
    if (hasParentID) {
      const normalizedParentID = data.parentID === null ? null : normalizeString(data.parentID);
      if (normalizedParentID !== void 0) {
        record.parentID = normalizedParentID;
      }
    }
    return record;
  } catch {
    return null;
  }
}

// src/index.ts
var plugin = async ({ client }) => {
  if (process.platform !== "darwin") {
    return {
      event: async () => {
      },
      "permission.ask": async () => {
      }
    };
  }
  const notificationProfiles = await loadRuntimeNotificationProfiles();
  const runtime = createPluginRuntime({
    notifier: createNotifier(),
    fetchSession: (sessionID) => fetchSessionRecord(client, sessionID),
    notificationProfiles
  });
  return {
    event: async ({ event }) => {
      await runtime.handleEvent(event);
    },
    "permission.ask": async (input) => {
      await runtime.handlePermissionAsk(input);
    }
  };
};
var index_default = plugin;
export {
  index_default as default
};
