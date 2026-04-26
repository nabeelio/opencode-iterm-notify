# opencode-iterm-notify

macOS native notifications for [opencode](https://opencode.ai) lifecycle events.
When the click-aware `alerter` path is available from an iTerm2 session,
clicking a notification can jump back to the matching iTerm2 tab/window where
opencode is running.

## Features

| Event | Notification |
|---|---|
| Top-level session goes idle | Best effort after session lookup confirms the session is top-level; skipped while a tracked permission/question request for that session is pending; title = best available session title, message `Task complete`, subtitle `Done` |
| Permission requested for a tool | Only for requests with displayable `title` or `permission` text. With `alerter`: long-lived clickable alert using the configured timeout (default 600 seconds); otherwise falls back to a standard notification |
| AI asks the user a question | Only for asks with at least one non-empty question header. With `alerter`: long-lived clickable alert using the configured timeout (default 600 seconds); otherwise falls back to a standard notification |
| Session error | Alert uses the provided error/message when present, otherwise the generic `Session error` fallback |

The alert title shows the best available **opencode session title**. When a
`sessionID` is available, the plugin reuses a cached title for that session or
fetches it from opencode. When there is no `sessionID`, it falls back to the
generic `opencode` title.

## Requirements

- **macOS** — tested on macOS 13+ (Ventura or later)
- **Node.js 18+** — required for local development and verification
- **iTerm2** — required for click-to-focus and dock-bounce behavior
- **[alerter](https://github.com/vjeantet/alerter)** — enables click-aware,
  long-lived alerts. Without it, notifications still fall back to standard
  macOS notifications.

  ```bash
  brew install vjeantet/tap/alerter
  ```

## Install

Add to `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "plugin": [
    "opencode-iterm-notify@git+https://github.com/nabeelio/opencode-iterm-notify.git"
  ]
}
```

opencode will clone and load it on next launch. No additional install step
required — the built `dist/` is shipped with the repo.

That Git URL tracks the repository's default branch. If you want reproducible
installs, pin a specific commit SHA today (or a tag once tags exist).

## How it works

A few non-obvious things this package handles:

### GUI session context

opencode's plugin runs in a worker process that doesn't have a direct
WindowServer connection. Spawning `alerter` directly from the worker silently
fails to display notifications.

To work around this, the plugin writes a small shell script to `tmpdir()` and
invokes it via `osascript -e 'do shell script ...'` — osascript runs in the
user's GUI context and propagates that context to the spawned alerter.

### Click-to-focus

When alerter exits with `@CONTENTCLICKED`, the plugin runs a pre-baked
AppleScript that walks iTerm2's window/tab/session tree to find the session
matching `$ITERM_SESSION_ID` (captured at plugin load), then:

1. Selects the matching tab (`tell theTab to select`)
2. Brings its window forward (`set index of theWindow to 1`)

That gets you back to the matching iTerm tab/window, but it does not promise
exact pane activation inside the tab.

The AppleScript uses a flag + `exit repeat` to break out of nested loops
cleanly — directly returning from inside `tell ... end tell` inside `repeat`
triggers spurious -1719 errors from iTerm2.

### Process accumulation

On the long-lived `alerter` path, the default alert timeout is 600 seconds (10
minutes). The plugin also adds a watchdog kill after the configured timeout
window to reduce the chance of lingering processes if you walk away.

## Configuration

Optional config file: `~/.config/opencode/opencode-iterm-notify.jsonc`

```jsonc
{
  "done": {
    "sound": "Glass",
    "timeoutSeconds": 8
  },
  "error": {
    "sound": "Basso",
    "timeoutSeconds": 30
  },
  "permission": {
    "sound": "Funk",
    "timeoutSeconds": 600
  },
  "question": {
    "sound": "Hero",
    "timeoutSeconds": 600
  }
}
```

Supported keys:

- `defaults.soundEnabled`
- Event blocks: `done`, `error`, `permission`, `question`
- Per-event keys: `soundEnabled`, `sound`, `timeoutSeconds`

Semantics:

- File is optional.
- Missing file, unreadable file, parse failures, and invalid fields keep built-in defaults.
- `defaults.soundEnabled` sets sound on/off baseline for every event.
- Per-event `soundEnabled` overrides global sound baseline for that event.
- Per-event `sound` sets macOS sound name when sound is enabled.
- Per-event `timeoutSeconds` must be positive number. It applies to the
  `alerter` path; standard macOS notification fallback does not honor a custom
  timeout.
- Config is read once at startup. No hot reload.

## Sounds

Default sound choices use common macOS system sound names (for example, names
you would typically see under `/System/Library/Sounds/`):

| Event | Sound |
|---|---|
| Done | Glass |
| Error | Basso |
| Permission | Funk |
| Question | Hero |

## Development

```bash
git clone https://github.com/nabeelio/opencode-iterm-notify.git
cd opencode-iterm-notify
npm install
npm test
npm run typecheck
npm run verify
npm pack --dry-run
```

The built `dist/` is committed because opencode loads packages directly from
git without running build steps. Runtime ships as bundled `dist/index.js`,
while declaration files still emit into `dist/` for package consumers.

`npm run verify` runs project verification (`npm run typecheck && npm test &&
npm run build`). `npm pack --dry-run` should show packaged `dist/`, including
bundled runtime entrypoint and emitted declaration files.

## Acknowledgements

The plugin event-handling architecture is modeled after
[opencode-cmux](https://github.com/lithammer/opencode-cmux) by lithammer —
which has the same lifecycle hooks but routes notifications to the cmux macOS
app. This plugin adopts the same event flow but uses `alerter` and native
AppleScript focus handling instead.

## License

[MIT](./LICENSE)
