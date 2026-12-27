// Herdr's notifications, plus the one that corral posts when Claude asks for a command to be run.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, props, shared, spaces, theme } from "herdr";
import Toast from "./toast.js";

const asks = globalThis[Symbol.for("corral.asks")] ??= { shown: new Map(), answers: [] };

export default class CorralToast extends Toast {
  init(p, cx) {
    super.init?.(p, cx);
    const { name, args } = props()?.action ?? {};
    if (name !== "corral.ask") return;
    this.ask = args;
    asks.shown.set(args.id, Date.now());
    cx.timer.every(250, () => {
      const onScreen = spaces().some(space => space.active && space.tabs.some(tab => tab.active && tab.id === args.tab));
      if (onScreen && shared("corral.asks")?.[args.tab]?.id === args.id) return asks.shown.set(args.id, Date.now());
      // So that it comes back at once with its session.
      asks.shown.delete(args.id);
      closeOverlay(props().overlay);
    });
  }

  render(cx) {
    if (!this.ask) return super.render(cx);
    const t = theme();
    const { id, tab, command, session } = this.ask;
    const button = (label, main, answer) => h_flex().id(`ask-${answer}`).h(21).px(9).flex_none().items_center().rounded(6).cursor_pointer().text_size(12)
      .bg(main ? t.accent : t.hover).text_color(main ? t.background : t.foreground).hover(s => s.opacity(0.85))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (this.answered) return;
        this.answered = true;
        asks.answers.push({ id, tab, answer });
        cx.notify();
      }).child(label);
    return v_flex().id("ask").size_full().px(14).py(7).gap(4).justify_between().bg(t.popover)
      .child(div().id("ask-command").w_full().flex_none().max_h(30).overflow_hidden().tooltip(command).font_family("JetBrains Mono").text_size(11.5).line_height(1.3).text_color(t.foreground).child(command.length > 78 ? `${command.slice(0, 76)}…` : command))
      .child(h_flex().gap(8).items_center()
        .child(div().size(7).rounded(4).flex_none().bg(t.blocked))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(session))
        .child(button("Dismiss", false, "dismiss")).child(button(this.answered ? "…" : "Run", true, "run")));
  }
}
