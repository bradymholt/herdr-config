import { div } from "gpui-kit";
import { h_flex, Input, InputState, v_flex } from "gpui-base";
import { closeOverlay, commands, keys, panes, props, run, spaces, window } from "herdr";
import { isPage, leadOf, sessionName, spaceName } from "./data.js";
import { FindDialog } from "./find.js";
import { formatShortcut, icon, programIcon } from "./parts.js";
import { stoppedAs } from "./stop.js";

const ROW = 34, LIST = 416, MOST_COMMANDS = 8, MOST_SESSIONS = 3;

// [title, icon, command, args, other words to find it by, only with a session on screen]
const COMMANDS = [
  ["New session", "plus", "nested-sessions.new", {}, "start claude agent"],
  ["New session in first pinned space", "plus", "nested-sessions.pinned", {}, "start claude agent home"],
  ["Settle this session", "archive", "nested-sessions.settle", {}, "archive stop done put away", true],
  ["Snooze this session…", "clock", "nested-sessions.snooze", {}, "later hide", true],
  ["Rename this session", "square-pen", "tab.rename", {}, "title name", true],
  ["Close this session", "x", "nested-sessions.close", {}, "delete remove end", true],
  ["Show or hide terminal", "terminal", "nested-sessions.terminal", {}, "toggle shell console", true],
  ["Show or hide files", "folder", "nested-sessions.files", {}, "toggle explorer browse"],
  ["Show or hide changes", "git-compare", "nested-sessions.changes", {}, "toggle git diff"],
  ["Open browser", "monitor", "nested-sessions.browser", {}, "chrome web page site", true],
  ["Show or hide sidebar", "sidebar", "layout.toggle", { id: "sidebar" }, "toggle"],
  ["Search past conversations", "search", "nested-sessions.find", {}, "find history resume"],
  ["Show ports", "monitor", "nested-sessions.ports", {}, "localhost dev server listening stop kill"],
  ["Search in terminal", "search", "terminal.search", {}, "find", true],
  ["New terminal", "terminal", "tab.new", {}, "shell console"],
  ["Add a space or machine…", "folder-plus", "nested-sessions.add", {}, "new folder project repo ssh"],
  ["Rename this space", "square-pen", "space.rename", {}, "folder project name"],
  ["Next agent", "chevron-right", "agent.next", {}, "switch session"],
  ["Previous agent", "chevron-left", "agent.prev", {}, "switch session"],
  ["Split right", "panel-right", "pane.split", { direction: "right" }, "pane terminal"],
  ["Split down", "panel-bottom", "pane.split", { direction: "down" }, "pane terminal"],
  ["Zoom pane", "square", "pane.zoom", {}, "maximize full"],
  ["Close pane", "x", "pane.close", {}, "split"],
  ["Settings", "settings", "app.settings", {}, "preferences options theme font sound"],
  ["Machines", "server", "app.settings", { section: "machines" }, "ssh remote computer settings"],
  ["Keyboard shortcuts", "file-text", "app.help", {}, "keys help"],
  ["Larger text", "plus", "app.zoom_in", {}, "zoom in bigger font size"],
  ["Smaller text", "minus", "app.zoom_out", {}, "zoom out font size"],
  ["Default text size", "square", "app.zoom_reset", {}, "zoom reset font"],
  ["All of Herdr's commands…", "layers", "app.palette", {}, "palette layout theme"],
].map(([title, icon, name, args, words, session]) => ({ title, icon, name, args, words, session }));

/** How well typed words fit: 0 best, null when one is missing. */
export function fit(query, title, words = "") {
  const name = title.toLowerCase(), all = `${name} ${words.toLowerCase()}`, typed = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!typed.every(word => all.includes(word))) return null;
  if (name.startsWith(typed.join(" "))) return 0;
  const starts = word => ` ${name}`.includes(` ${word}`);
  return typed.every(starts) ? 1 : typed.every(word => name.includes(word)) ? 2 : 3;
}

// Shared by the mod's copies: the palette on screen, so its shortcut can close it too.
const shown = globalThis[Symbol.for("nested-sessions.palette")] ??= { id: null, at: 0 };

/** Closes the palette if it is open. */
export function closePalette() {
  if (Date.now() - shown.at > 500) return false;
  shown.at = 0;
  closeOverlay(shown.id);
  return true;
}

/** Runs commands, goes to sessions, and searches past conversations for what was typed. */
export class PaletteDialog {
  constructor(cx) {
    this.at = this.scroll = 0;
    this.recent = JSON.parse(localStorage.getItem("palette-recent") ?? "[]");
    this.input = InputState.new({ placeholder: "Type a command or search…" });
    this.input.on("change", (_e, cx) => { this.at = this.scroll = 0; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.go(this.rows()[this.at], cx));
    this.input.focus();
    const seen = () => { shown.id = props().overlay; shown.at = Date.now(); };
    seen();
    cx.timer.every(200, seen);
  }

  rows() {
    const query = this.input.value().trim();
    const known = new Set(commands().map(c => c.name));
    const all = spaces(), here = all.find(s => s.active)?.tabs.find(tab => tab.active);
    const usable = COMMANDS.filter(c => (c.name.startsWith("nested-sessions.") || known.has(c.name)) && (!c.session || (here && !isPage(here))));
    const age = c => { const at = this.recent.indexOf(c.title); return at < 0 ? 99 : at; };
    if (!query) return usable.sort((a, b) => age(a) - age(b)).map(command => ({ command }));
    const best = (rows, most) => rows.filter(row => row.score !== null).sort((a, b) => a.score - b.score || a.age - b.age).slice(0, most);
    const found = best(usable.map(command => ({ command, score: fit(query, command.title, command.words), age: age(command) })), MOST_COMMANDS);
    const terminals = panes();
    const sessions = best(all.flatMap(space => space.tabs.filter(tab => tab !== here && !isPage(tab)).map(tab => {
      const lead = leadOf(tab, terminals), title = sessionName(tab, lead);
      return { tab, title, space: spaceName(space), program: stoppedAs(tab)?.program ?? lead?.program, score: fit(query, title, spaceName(space)), age: 0 };
    })), MOST_SESSIONS);
    const first = sessions.length && (!found.length || sessions[0].score < found[0].score);
    return [...(first ? [...sessions, ...found] : [...found, ...sessions]), { search: query }];
  }

  go(row, cx) {
    if (!row) return;
    if (row.search) {
      this.find = new FindDialog(cx, row.search);
      return cx.notify();
    }
    closeOverlay(props().overlay);
    if (row.tab) return run("tab.select", { id: row.tab.id });
    const { title, name, args } = row.command;
    localStorage.setItem("palette-recent", JSON.stringify([title, ...this.recent.filter(t => t !== title)].slice(0, 8)));
    run(name, args);
  }

  shortcut({ name, args }) {
    const [value] = Object.values(args), action = value ? `${name}:${value}` : name;
    const bound = keys().find(k => ["layout:nested-sessions", "global", "terminal"].includes(k.section) && k.action === action);
    return bound ? formatShortcut(bound.keys, window()?.platform === "macos") : null;
  }

  render(t) {
    if (this.find) return this.find.render(t);
    const rows = this.rows();
    this.at = Math.min(this.at, rows.length - 1);
    return v_flex().id("palette").w_full().h(LIST + 62).bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (e.key === "down" || e.key === "up") {
          this.at = (this.at + (e.key === "down" ? 1 : -1) + rows.length) % rows.length;
          this.scroll = Math.max(this.at * ROW + ROW - LIST, Math.min(this.scroll, this.at * ROW));
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().h(46).px(16).gap(10).flex_none().items_center().border_b(1).border_color(t.border)
        .child(icon("search", 15).text_color(t.dim)).child(Input.new(this.input).flex_1().h_full().text_size(13.5).text_color(t.foreground)))
      .child(div().relative().h(LIST).my(7).overflow_hidden()
        .on_scroll_wheel((e, cx) => {
          this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, rows.length * ROW - LIST));
          cx.notify();
        })
        .children(rows.map((row, i) => ({ row, i, top: i * ROW - this.scroll })).filter(({ top }) => top > -ROW && top < LIST).map(({ row, i, top }) => {
          const side = row.command ? this.shortcut(row.command) : row.tab ? row.space : null;
          return h_flex().id(`palette-${row.tab?.id ?? row.command?.title ?? "search"}`).absolute().left(8).right(8).top(top).h(ROW).px(10).gap(10).items_center().rounded(7).cursor_pointer()
            .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).on_click((_e, cx) => this.go(row, cx))
            .child(row.tab ? programIcon(row.program, t) : icon(row.command?.icon ?? "search", 14).text_color(t.dim))
            .child(div().flex_1().min_w(0).truncate().child(row.tab ? row.title : row.command?.title ?? `Search past conversations for “${row.search}”`))
            .when(Boolean(side), el => el.child(div().flex_none().max_w(200).truncate().text_size(11.5).text_color(t.dim).child(side)));
        })));
  }
}
