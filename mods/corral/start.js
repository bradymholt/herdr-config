import { div } from "gpui-kit";
import { h_flex, ScrollHandle, Textarea, TextareaState, v_flex } from "gpui-base";
import { closeOverlay, openOverlay, props, spaces } from "herdr";
import { defaultsOf, later, newSession, spaceName } from "./data.js";
import { badge } from "./parts.js";

const ROW = 34, PAD = 6, MOST = 10, PROMPT = 154, LABEL = 26, FOOT = 42;

// The text box would otherwise take these keys itself.
const KEYS = [["enter", "corral-start::Go"], ["tab", "corral-start::Next"], ["shift-tab", "corral-start::Previous"]];
const bound = Symbol.for("corral.start.keys");

export const openStart = space => openOverlay({ mod: "corral", kind: "dialog", width: 560,
  height: PROMPT + LABEL + Math.min(spaces().length, MOST) * ROW + PAD * 2 + FOOT + 2, props: { part: "start", space: space.id } });

/** Starts a session in any space, leaving the one on screen where it is. */
export class StartDialog {
  constructor(cx) {
    if (!globalThis[bound]) {
      globalThis[bound] = true;
      cx.bind_keys(KEYS.map(([keystroke, action]) => ({ keystroke, action, context: "CorralStart > Input" })));
    }
    this.picked = props().space;
    this.input = TextareaState.new({ placeholder: "What should it work on?", rows: 5 });
    this.input.focus();
    this.scroll = ScrollHandle.new();
    this.scroll.scroll_to_item(this.at());
  }

  at() { return Math.max(0, spaces().findIndex(s => s.id === this.picked)); }

  move(by, cx) {
    const all = spaces();
    if (!all.length) return;
    const next = (this.at() + by + all.length) % all.length;
    this.picked = all[next].id;
    this.scroll.scroll_to_item(next);
    cx.notify();
  }

  start() {
    const space = spaces()[this.at()], task = this.input.value().trim();
    closeOverlay(props().overlay);
    if (space) later(() => newSession(space, defaultsOf(space).agent, { task, focus: false }));
  }

  render(t) {
    const all = spaces(), at = this.at();
    const label = text => div().flex_none().text_size(12).font_medium().text_color(t.muted).child(text);
    return v_flex().id("start").size_full().bg(t.popover).text_color(t.foreground).text_size(13)
      .key_context("CorralStart")
      .on_action("corral-start::Go", () => this.start())
      .on_action("corral-start::Next", (_e, cx) => this.move(1, cx))
      .on_action("corral-start::Previous", (_e, cx) => this.move(-1, cx))
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        closeOverlay(props().overlay);
        cx.stop_propagation();
      })
      .child(v_flex().h(PROMPT).px(16).pt(12).gap(7).flex_none()
        .child(label("Prompt"))
        .child(div().h(112).px(10).py(8).rounded(7).border(1).border_color(t.input).cursor_text()
          .child(Textarea.new(this.input).size_full().text_size(13.5).text_color(t.foreground))))
      .child(h_flex().h(LABEL).px(16).pt(6).flex_none().items_center().child(label("Space")))
      .child(v_flex().id("start-spaces").flex_1().min_h(0).px(8).py(PAD).overflow_y_scroll().track_scroll(this.scroll)
        .children(all.map((space, i) => h_flex().id(`start-${space.id}`).h(ROW).px(10).gap(10).flex_none().items_center().rounded(7).cursor_pointer()
          .when(i === at, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { this.picked = space.id; this.input.focus(); cx.notify(); })
          .child(badge(space, spaceName(space)))
          .child(div().flex_1().min_w(0).truncate().child(spaceName(space)))
          .when(Boolean(space.machine), el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(space.machine))))))
      .child(h_flex().h(FOOT).pl(18).pr(8).gap(8).flex_none().items_center().border_t(1).border_color(t.border).text_size(12)
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child("Starts in the background. ⇥ next space, ⇧↩ new line"))
        .child(h_flex().id("start-go").h(26).px(10).flex_none().items_center().rounded(6).cursor_pointer().bg(t.hover).hover(s => s.bg(t.selected))
          .on_click(() => this.start()).child("Start ↩")));
  }
}
