# herdr-config

Corral, my layout for the [Herdr](https://herdr.dev) macOS app: a sidebar that groups sessions by space and machine, and a terminal that Claude Code can hand commands to.

```bash
./link    # links everything into ~/.config/herdr-app
```

Then choose the `corral` layout in Herdr's settings. Anything `link` replaces is kept in `~/.config/herdr-app/replaced`.

- `mods/corral`: the sidebar, space pages, snooze and settle, usage, a ⌘K window for commands, sessions and past conversations, and a Chrome window shared with Claude
- `mods/corral-toast`: Herdr's notifications, plus the one with a Run button. `toast.js` is an unmodified copy of Herdr's own, under its Apache 2.0 license
- `skills/manager`: the Claude Code skill behind a space's manager, a chat that starts a session for each change and follows them. Start it from the space's page
- `layouts/corral.json`: the window layout that uses them
- `keys.json`: shortcuts
- `programs.json`: program icons

## Claude Code hooks

For the Run button, and for Claude to know what you ran in the terminal beside it, add this command to both the `SessionStart` and `UserPromptSubmit` hooks in `~/.claude/settings.json`:

```bash
[ -z "$HC_TERMINAL_ID" ] || python3 ~/.config/herdr-app/mods/corral/share.py hook || true
```
