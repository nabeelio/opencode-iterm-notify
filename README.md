# opencode-iterm-notify

macOS native notifications for [opencode](https://opencode.ai) lifecycle events.
Click a notification to jump back to the iTerm2 tab/session where opencode is
running.

## Features

| Event | Notification |
|---|---|
| Session goes idle (task complete) | Title = session name, subtitle "Done" |
| Permission requested for a tool | Persistent alert; click to focus tab |
| AI asks the user a question | Persistent alert; click to focus tab |
| Session error | Alert with error details |

The alert title shows the **opencode session title** (auto-summarized by
opencode), so you can see at a glance which session needs attention.

## Requirements

- **macOS 13+** (Ventura or later)
- **iTerm2**
- **[alerter](https://github.com/vjeantet/alerter)** — used for click-aware
  persistent alerts. Without it, falls back to plain banner notifications.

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

The AppleScript uses a flag + `exit repeat` to break out of nested loops
cleanly — directly returning from inside `tell ... end tell` inside `repeat`
triggers spurious -1719 errors from iTerm2.

### Process accumulation

Persistent alerts (permission/question with `--timeout 0`) keep an alerter
process alive until clicked. The plugin caps any persistent alert at 600 seconds
(10 minutes) and adds a watchdog kill at `timeout + 60s` to prevent processes
from accumulating if you walk away.

## Configuration

No external config currently — defaults are baked in. Future versions may read
`~/.config/opencode/opencode-iterm-notify.json` for overrides like custom
sounds, alternate timeout caps, or disabling the iTerm2 dock-bounce.

## Sounds

Default sounds (anything in `/System/Library/Sounds/` works):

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
npm run build       # compile src/ → dist/
npm run typecheck   # tsc --noEmit
```

The built `dist/` is committed because opencode loads packages directly from
git without running build steps.

## Acknowledgements

The plugin event-handling architecture is modeled after
[opencode-cmux](https://github.com/lithammer/opencode-cmux) by lithammer —
which has the same lifecycle hooks but routes notifications to the cmux macOS
app. This plugin adopts the same event flow but uses `alerter` and native
AppleScript focus handling instead.

## License

[MIT](./LICENSE)
