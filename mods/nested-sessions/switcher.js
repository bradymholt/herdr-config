import { div } from "gpui-kit";
import { h_flex, ScrollHandle, v_flex } from "gpui-base";
import { closeOverlay, openOverlay, panes, props, run, setShared, shared, spaces } from "herdr";
import { askIn } from "./ask.js";
import { isPage, leadOf, sessionName, spaceName } from "./data.js";
import { mark, programIcon, WORDS } from "./parts.js";
import { snoozedUntil } from "./snooze.js";

const ROW = 34, PAD = 6, MOST = 12;

// Session ids, the last one shown first.
const RECENT = "nested-sessions.recent";

// Shared by the mod's copies: the switcher on screen, which the top bar passes its shortcut to.
const shown = globalThis[Symbol.for("nested-sessions.switcher")] ??= { at: 0, moves: [] };

const current = () => spaces().find(s => s.active)?.tabs.find(tab => tab.active);

/** Remembers which session is on screen. */
export function noteShown() {
  const tab = current(), recent = shared(RECENT) ?? [];
  if (!tab || recent[0] === tab.id || isPage(tab)) return;
  const known = new Set(spaces().flatMap(s => s.tabs.map(tab => tab.id)));
  setShared(RECENT, [tab.id, ...recent.filter(id => id !== tab.id && known.has(id))]);
}

function sessions() {
  const recent = shared(RECENT) ?? [], now = current()?.id;
  const rank = ({ tab }) => tab.id === now ? -1 : recent.includes(tab.id) ? recent.indexOf(tab.id) : recent.length;
  return spaces().flatMap(space => space.tabs.map(tab => ({ tab, space })))
    .filter(({ tab }) => !tab.settled && !snoozedUntil(tab) && !isPage(tab)).sort((a, b) => rank(a) - rank(b));
}

/** Opens the switcher, or moves along it when it is open. */
export function switchSession(by) {
  if (Date.now() - shown.at < 500) {
    shown.moves.push(by);
    return;
  }
  noteShown();
  const count = sessions().length;
  if (!count) return;
  openOverlay({ mod: "nested-sessions", kind: "dialog", width: 460, height: Math.min(count, MOST) * ROW + PAD * 2 + 2, props: { part: "switcher", by } });
}

/** Open sessions, the last used first. Letting go of Ctrl goes to the picked one. */
export class Switcher {
  constructor(cx) {
    this.rows = sessions();
    const onScreen = this.rows[0]?.tab.id === current()?.id;
    this.at = props().by < 0 ? this.rows.length - 1 : onScreen && this.rows.length > 1 ? 1 : 0;
    this.scroll = ScrollHandle.new();
    this.scroll.scroll_to_item(this.at);
    this.focus = cx.focus_handle();
    this.focus.focus();
    const seen = () => { if (!this.done) shown.at = Date.now(); };
    shown.moves = [];
    seen();
    cx.timer.every(200, seen);
    cx.timer.every(30, cx => {
      if (!shown.moves.length) return;
      for (const by of shown.moves.splice(0)) this.move(by);
      cx.notify();
    });
  }

  move(by) {
    this.at = (this.at + by + this.rows.length) % this.rows.length;
    this.scroll.scroll_to_item(this.at);
  }

  close(row) {
    if (this.done) return;
    this.done = true;
    shown.at = 0;
    closeOverlay(props().overlay);
    if (row) run("tab.select", { id: row.tab.id });
  }

  render(t) {
    const all = panes();
    return v_flex().id("switcher").track_focus(this.focus).w_full().max_h(MOST * ROW + PAD * 2).p(PAD).bg(t.popover).text_color(t.foreground).text_size(13)
      .overflow_y_scroll().track_scroll(this.scroll)
      .on_modifiers_changed(e => { if (!e.modifiers.control) this.close(this.rows[this.at]); })
      .on_key_down((e, cx) => {
        if (e.key === "escape") this.close();
        else if (e.key === "enter") this.close(this.rows[this.at]);
        else if (e.key === "down" || e.key === "up") this.move(e.key === "down" ? 1 : -1);
        else if (e.key === "tab") this.move(e.modifiers.shift ? -1 : 1);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(this.rows.map((row, i) => {
        const lead = leadOf(row.tab, all), status = askIn(row.tab) ? "blocked" : row.tab.status;
        return h_flex().id(`switch-${row.tab.id}`).h(ROW).px(10).gap(10).flex_none().items_center().rounded(7).cursor_pointer()
          .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).on_click(() => this.close(row))
          .child(programIcon(lead?.program, t))
          .child(div().flex_1().min_w(0).truncate().child(sessionName(row.tab, lead)))
          .child(div().flex_none().max_w(150).truncate().text_size(11.5).text_color(t.dim).child(spaceName(row.space)))
          .child(h_flex().size(12).flex_none().items_center().justify_center().when(Boolean(WORDS[status]), el => el.child(mark(status, t))));
      }));
  }
}
