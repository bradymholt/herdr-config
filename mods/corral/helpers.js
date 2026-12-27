import { h_flex } from "gpui-base";
import { div } from "gpui-kit";
import { run, terminals } from "herdr";
import { leadOf } from "./data.js";
import { mark, programIcon } from "./parts.js";

// Claude reports its subagents and its background commands alike. Only a subagent's id looks like this.
const SUBAGENT = /^a[0-9a-f]{16}$/;

/** The agents a session has at work: Claude's own subagents, and those started in terminals of their own. */
export function helpersOf(tab, all) {
  const lead = leadOf(tab, all);
  if (!lead?.terminal || !lead.program?.agent) return [];
  const known = terminals(), shown = new Set(all.map(p => p.terminal));
  const under = parent => known.filter(x => x.parent === parent && x.state === "live" && x.program?.agent && !shown.has(x.address))
    .flatMap(x => [{ id: x.address, terminal: x.address, name: x.name || x.template || x.title || x.program.name, program: x.program, status: x.status === "done" ? "idle" : x.status }, ...under(x.address)]);
  const inside = Object.entries(known.find(x => x.address === lead.terminal)?.records ?? {})
    .filter(([id, { state }]) => SUBAGENT.test(id) && ["working", "blocked"].includes(state))
    .map(([id, { title, state }]) => ({ id, name: title || "Subagent", program: lead.program, status: state }));
  return [...inside, ...under(lead.terminal)];
}

/** A helper under its session. One in its own terminal opens over the session, and Claude's own go to the session. */
export function helperRow(t, tab, { id, terminal, name, program, status }) {
  return h_flex().id(`helper-${tab.id}-${id}`).h(24).ml(16).pl(8).pr(8).mb(1).gap(7).flex_none().items_center().rounded(6).cursor_pointer()
    .text_size(12).text_color(t.muted).hover(s => s.bg(t.hover)).tooltip(name)
    .on_click(() => run(...(terminal ? ["terminal.peek", { terminal }] : ["tab.select", { id: tab.id }])))
    .child(div().flex_none().opacity(0.7).child(programIcon(program, t)))
    .child(div().flex_1().min_w(0).truncate().child(name))
    .when(["working", "blocked"].includes(status), el => el.child(mark(status, t)));
}
