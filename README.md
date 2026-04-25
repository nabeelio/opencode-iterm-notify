# opencode-iterm-notify

macOS native notifications for [opencode](https://opencode.ai) lifecycle events.
When the click-aware `alerter` path is available from an iTerm2 session,
clicking a notification can jump back to the matching iTerm2 tab/window where
opencode is running.

## Features

| Event | Notification |
|---|---|
| Top-level session goes idle | Best effort after session lookup confirms the session is top-level; skipped while a tracked permission/question request for that session is pending; title = best available session title, message `Task complete`, subtitle `Done` |
| Permission requested for a tool | Only for requests with displayable `title` or `permission` text. With `alerter`: long-lived clickable alert capped at 10 minutes; otherwise falls back to a standard notification |
| AI asks the user a question | Only for asks with at least one non-empty question header. With `alerter`: long-lived clickable alert capped at 10 minutes; otherwise falls back to a standard notification |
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

On the long-lived `alerter` path, the plugin best-effort caps alerts at 600
seconds (10 minutes) and adds a watchdog kill after that window to reduce the
chance of lingering processes if you walk away.

## Configuration

No external config currently — defaults are baked in. If a configuration
surface is added later, it will be documented here.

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
git without running build steps. `npm run verify` is the full project check
(`npm run typecheck && npm test && npm run build`), and `npm pack --dry-run`
confirms the published tarball includes the expected files.

## Acknowledgements

The plugin event-handling architecture is modeled after
[opencode-cmux](https://github.com/lithammer/opencode-cmux) by lithammer —
which has the same lifecycle hooks but routes notifications to the cmux macOS
app. This plugin adopts the same event flow but uses `alerter` and native
AppleScript focus handling instead.

## License

[MIT](./LICENSE)
