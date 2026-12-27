import { div } from "gpui-kit";
import { h_flex, Input, InputState, ScrollHandle, v_flex } from "gpui-base";
import { closeOverlay, openOverlay, props, spaces } from "herdr";
import { defaultsOf, later, newSession, spaceName } from "./data.js";
import { badge, icon } from "./parts.js";

const ROW = 34, PAD = 6, MOST = 10, INPUT = 46, FOOT = 42;

export const openStart = space => openOverlay({ mod: "corral", kind: "dialog", width: 560,
  height: INPUT + Math.min(spaces().length, MOST) * ROW + PAD * 2 + FOOT + 2, props: { part: "start", space: space.id } });

/** Starts a session in any space, leaving the one on screen where it is. */
export class StartDialog {
  constructor(cx) {
    this.picked = props().space;
    this.input = InputState.new({ placeholder: "What should it work on?" });
    this.input.on("submit", () => this.start());
    this.input.focus();
    this.scroll = ScrollHandle.new();
    this.scroll.scroll_to_item(this.at());
  }

  at() { return Math.max(0, spaces().findIndex(s => s.id === this.picked)); }

  start() {
    const space = spaces()[this.at()], task = this.input.value().trim();
    closeOverlay(props().overlay);
    if (space) later(() => newSession(space, defaultsOf(space).agent, { task, focus: false }));
  }

  render(t) {
    const all = spaces(), at = this.at();
    return v_flex().id("start").size_full().bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if ((e.key === "down" || e.key === "up") && all.length) {
          const next = (at + (e.key === "down" ? 1 : -1) + all.length) % all.length;
          this.picked = all[next].id;
          this.scroll.scroll_to_item(next);
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().h(INPUT).px(16).gap(10).flex_none().items_center().border_b(1).border_color(t.border)
        .child(icon("plus", 15).text_color(t.dim)).child(Input.new(this.input).flex_1().h_full().text_size(13.5).text_color(t.foreground)))
      .child(v_flex().id("start-spaces").flex_1().min_h(0).px(8).py(PAD).overflow_y_scroll().track_scroll(this.scroll)
        .children(all.map((space, i) => h_flex().id(`start-${space.id}`).h(ROW).px(10).gap(10).flex_none().items_center().rounded(7).cursor_pointer()
          .when(i === at, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { this.picked = space.id; this.input.focus(); cx.notify(); })
          .child(badge(space, spaceName(space)))
          .child(div().flex_1().min_w(0).truncate().child(spaceName(space)))
          .when(Boolean(space.machine), el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(space.machine))))))
      .child(h_flex().h(FOOT).pl(18).pr(8).gap(8).flex_none().items_center().border_t(1).border_color(t.border).text_size(12)
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child("Starts in the background. ↑↓ to change space"))
        .child(h_flex().id("start-go").h(26).px(10).flex_none().items_center().rounded(6).cursor_pointer().bg(t.hover).hover(s => s.bg(t.selected))
          .on_click(() => this.start()).child("Start ↩")));
  }
}
