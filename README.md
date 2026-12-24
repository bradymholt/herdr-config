# herdr-config

My setup for the [Herdr](https://herdr.dev) macOS app: a sidebar that groups sessions by space and machine, and a terminal that Claude Code can hand commands to.

```bash
./link    # links everything into ~/.config/herdr-app
```

Then choose the `nested-sessions` layout in Herdr's settings. Anything `link` replaces is kept in `~/.config/herdr-app/replaced`.

- `mods/nested-sessions`: the sidebar, space pages, snooze and settle, usage, a ⌘K window for commands, sessions and past conversations, and a button for the browser pane that [herdr-web-browser](https://github.com/MattJColes/herdr-web-browser) adds
- `mods/nested-toast`: Herdr's notifications, plus the one with a Run button. `toast.js` is an unmodified copy of Herdr's own, under its Apache 2.0 license
- `layouts/nested-sessions.json`: the window layout that uses them
- `keys.json`: shortcuts

## Claude Code hooks

For the Run button, and for Claude to know what you ran in the terminal beside it, add this command to both the `SessionStart` and `UserPromptSubmit` hooks in `~/.claude/settings.json`:

```bash
[ -z "$HC_TERMINAL_ID" ] || python3 ~/.config/herdr-app/mods/nested-sessions/share.py hook || true
```
