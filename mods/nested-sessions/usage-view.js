import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, knownAgents, openOverlay, run, setShared, shared, updates, window } from "herdr";
import { icon, programIcon } from "./parts.js";
import { openPorts, ports, scanPorts } from "./ports.js";
import { readUsage } from "./usage.js";

const EVERY = 600_000;
const CARD_HEIGHT = 620;
const USAGE = "nested-sessions.usage";
const ASKED = "nested-sessions.usage-asked";

const usage = () => shared(USAGE) ?? {};
const colorOf = (used, t, calm) => used >= 95 ? t.blocked : used >= 80 ? t.ansi3 : calm;

/** The sidebar's footer. It stays on screen, so it does the asking for the usage card too. */
export class Footer {
  constructor(cx) {
    if (checking()) return;
    this.asked = shared(ASKED);
    this.load(cx);
    this.scan(cx);
    cx.timer.every(5000, cx => { if (window()?.visible) this.scan(cx); });
    cx.timer.every(1000, cx => {
      const asked = shared(ASKED);
      const due = window()?.visible && Date.now() - (usage().at ?? 0) > EVERY;
      if (asked === this.asked && !due) return;
      this.asked = asked;
      this.load(cx);
    });
  }

  scan(cx) {
    if (this.scanning) return;
    this.scanning = true;
    cx.spawn(async () => {
      try { await scanPorts(); }
      catch (e) { console.log(`nested-sessions: ports: ${e}`); }
      finally { this.scanning = false; }
    });
  }

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    setShared(USAGE, { ...usage(), asking: true });
    cx.spawn(async () => {
      let agents = usage().agents ?? [];
      try {
        const installed = (await knownAgents()).filter(a => a.installed);
        const limits = await readUsage(installed);
        agents = installed.filter(a => limits[a.run[0]])
          .map(({ key, name, icon, tint, run }) => ({ key, name, icon, tint, limits: limits[run[0]] }));
      } finally {
        this.loading = false;
        setShared(USAGE, { at: Date.now(), agents, asking: false });
      }
    });
  }

  render(t) {
    const agents = (usage().agents ?? []).map(agent => ({ agent, top: agent.limits.reduce((most, limit) => limit.used > most.used ? limit : most) }));
    const { app, mode } = updates();
    const button = (id, label, action) => h_flex().id(id).relative().size(26).flex_none().items_center().justify_center().rounded(7).cursor_pointer()
      .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(label).on_click(action);
    return h_flex().size_full().px(8).items_center().border_t(1).border_color(t.border)
      .child(h_flex().id("foot-usage").h(26).min_w(0).px(8).gap(12).items_center().rounded(7).cursor_pointer().text_size(12).text_color(t.dim)
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => openOverlay({ mod: "nested-sessions", kind: "popup", width: 270, height: CARD_HEIGHT, props: { part: "usage-card" } }))
        .when(!agents.length, el => el.child(svg("mods/nested-sessions/gauge.svg").size(15).flex_none()).child("Usage"))
        .children(agents.map(({ agent, top }) => h_flex().id(`foot-usage-${agent.key}`).flex_none().gap(5).items_center()
          .tooltip(`${agent.name}, ${top.name}${top.note ? `: ${top.note}` : ""}`)
          .child(programIcon(agent, t)).child(div().text_color(colorOf(top.used, t, t.muted)).child(`${top.used}%`)))))
      .child(div().flex_1())
      .when(ports().length > 0, el => el.child(h_flex().id("foot-ports").h(26).px(6).gap(5).flex_none().items_center().rounded(7).cursor_pointer().text_size(12).text_color(t.dim)
        .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Ports your spaces have open").on_click(() => openPorts("popup"))
        .child(svg("mods/nested-sessions/plug.svg").size(14)).child(String(ports().length))))
      .child(button("foot-settings", "Settings", () => run("app.settings")).child(icon("settings", 15))
        .when(Boolean(app.ready || (app.available && !(mode === "auto" && app.downloading))), el => el.child(div().absolute().top(3).right(3).size(5).rounded_full().bg(t.accent))));
  }
}

/** Every agent's limits, opened from the button. */
export class UsageCard {
  limit(t, { name, used, note }) {
    return v_flex().gap(4)
      .child(h_flex().gap(8).items_center().text_size(12)
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(name.charAt(0).toUpperCase() + name.slice(1)))
        .child(div().flex_none().text_color(colorOf(used, t, t.foreground)).child(`${used}%`)))
      .child(h_flex().w_full().h(3).rounded(2).bg(t.border)
        .child(div().h(3).rounded(2).w(Math.round(242 * Math.min(used, 100) / 100)).bg(colorOf(used, t, t.accent))))
      .when(Boolean(note), el => el.child(div().truncate().text_size(11).text_color(t.dim).child(note.charAt(0).toUpperCase() + note.slice(1))));
  }

  render(t) {
    const { agents = [], asking } = usage();
    return v_flex().w_full().max_h(CARD_HEIGHT - 2).bg(t.popover).text_color(t.foreground)
      .child(h_flex().h(20).mt(14).mx(14).mb(10).flex_none().items_center().justify_between().text_size(12.5).font_semibold().child("Usage")
        .child(asking ? h_flex().size(22).items_center().justify_center().child(icon("spinner", 12).text_color(t.dim).spin(900))
          : h_flex().id("usage-refresh").size(22).items_center().justify_center().rounded(5).text_color(t.dim).cursor_pointer()
            .hover(s => s.bg(t.selected).text_color(t.foreground)).tooltip("Check again").on_click(() => setShared(ASKED, Date.now()))
            .child(svg("mods/nested-sessions/refresh.svg").size(13))))
      .when(!agents.length, el => el.child(div().px(14).pb(14).text_size(12).text_color(t.dim).child(asking ? "Checking…" : "No agent reported its usage")))
      .child(v_flex().id("usage-list").min_h(0).px(14).pb(14).gap(14).overflow_y_scrollbar().mode("hover").children(agents.map(agent => v_flex().gap(9).flex_none()
        .child(h_flex().gap(7).items_center().text_size(12.5).child(programIcon(agent, t)).child(agent.name))
        .children(agent.limits.map(limit => this.limit(t, limit))))));
  }
}
