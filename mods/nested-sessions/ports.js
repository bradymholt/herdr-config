import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, exec, notify, openOverlay, props, setShared, shared, spaces } from "herdr";
import { checkout, cwdOf, folderOf, spaceName } from "./data.js";
import { badge } from "./parts.js";

// What this computer's spaces have listening: [{ space, port, name, pids, worktree }].
const PORTS = "nested-sessions.ports";
const HEAD = 40, GROUP = 30, ROW = 34, MOST = 440;

export const ports = () => shared(PORTS) ?? [];

// Claude Code listens for editors in every session. Its program is named after its version.
const isClaude = name => name === "claude" || /^\d+\.\d+\.\d+$/.test(name);

async function lsof(...args) {
  const r = await exec("lsof", ["-nP", ...args], { timeout: 20_000 });
  const found = [];
  let pid, name;
  for (const line of r.stdout.split("\n")) {
    if (line[0] === "p") pid = line.slice(1);
    else if (line[0] === "c") name = line.slice(1).replace(/\\x([0-9a-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    else if (line[0] === "n") found.push({ pid, name, value: line.slice(1) });
  }
  return found;
}

/** Finds the ports opened from each space's repository, its worktrees included. */
export async function scanPorts() {
  const listening = (await lsof("-iTCP", "-sTCP:LISTEN", "-Fpcn")).filter(({ name }) => !isClaude(name));
  const pids = [...new Set(listening.map(({ pid }) => pid))];
  const folders = new Map(pids.length ? (await lsof("-a", "-d", "cwd", "-Fpcn", "-p", pids.join(","))).map(({ pid, value }) => [pid, value]) : []);
  const looked = new Map();
  const at = folder => {
    if (!looked.has(folder)) looked.set(folder, checkout(folder).catch(() => null));
    return looked.get(folder);
  };
  const owners = new Map();
  for (const space of spaces().filter(s => !s.machine)) {
    const folder = folderOf(space) ?? cwdOf(space), its = folder && await at(folder);
    if (its && (!owners.has(its.repo) || !its.linked)) owners.set(its.repo, space.id);
  }
  const found = new Map();
  for (const { pid, name, value } of listening) {
    const folder = folders.get(pid), its = folder && folder !== "/" && await at(folder);
    const space = its && owners.get(its.repo);
    if (!space) continue;
    const port = Number(value.split(":").pop()), key = `${port} ${its.top}`;
    if (!found.has(key)) found.set(key, { space, port, name, pids: [], worktree: its.linked ? its.top.split("/").pop() : null });
    const { pids } = found.get(key);
    if (!pids.includes(pid)) pids.push(pid);
  }
  const next = [...found.values()].sort((a, b) => a.port - b.port);
  if (JSON.stringify(next) !== JSON.stringify(ports())) setShared(PORTS, next);
}

const groups = () => spaces().map(space => ({ space, ports: ports().filter(p => p.space === space.id) })).filter(g => g.ports.length);

export function openPorts(kind) {
  const body = groups().reduce((h, g) => h + GROUP + g.ports.length * ROW, 0) || ROW;
  openOverlay({ mod: "nested-sessions", kind, width: 320, height: HEAD + Math.min(body, MOST) + 10, props: { part: "ports" } });
}

async function stop({ port, name, pids }) {
  const r = await exec("kill", pids).catch(e => ({ code: 1, stderr: String(e) }));
  if (r.code !== 0) return notify({ title: `Couldn't stop ${name} on ${port}`, body: r.stderr.trim(), level: "error" });
  setShared(PORTS, ports().filter(p => !p.pids.some(pid => pids.includes(pid))));
}

/** The ports each space has open. */
export class PortsCard {
  constructor(cx) {
    this.focus = cx.focus_handle();
    this.focus.focus();
  }

  row(t, port) {
    const id = `${port.port}-${port.pids[0]}`;
    const button = (name, path, label, onClick) => h_flex().id(`${name}-${id}`).size(22).flex_none().items_center().justify_center().rounded(5)
      .text_color(t.dim).hover(s => s.bg(t.selected).text_color(t.foreground)).cursor_pointer().tooltip(label)
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }).child(svg(path).size(13));
    const open = cx => { cx.open_url(`http://localhost:${port.port}`); closeOverlay(props().overlay); };
    return h_flex().id(`port-${id}`).h(ROW).pl(10).pr(6).gap(10).flex_none().items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => open(cx))
      .child(div().w(46).flex_none().font_medium().child(String(port.port)))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child([port.name, port.worktree].filter(Boolean).join(" · ")))
      .child(h_flex().flex_none().child(button("open", "mods/nested-sessions/globe.svg", "Open in your browser", open))
        .child(button("stop", "mods/workspace-chrome/x.svg", `Stop ${port.name}`, () => { stop(port); })));
  }

  render(t) {
    const all = groups();
    return v_flex().track_focus(this.focus).w_full().max_h(HEAD + MOST + 10).bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); } })
      .child(h_flex().h(HEAD).px(14).flex_none().items_center().text_size(12.5).font_semibold().child("Ports"))
      .when(!all.length, el => el.child(div().h(ROW).px(14).flex_none().text_size(12).text_color(t.dim).child("Nothing is listening in your spaces")))
      .child(v_flex().id("ports-list").min_h(0).px(6).pb(8).overflow_y_scrollbar().mode("hover").children(all.flatMap(({ space, ports }) => [
        h_flex().h(GROUP).px(8).gap(8).flex_none().items_center().child(badge(space, spaceName(space), t)).child(div().min_w(0).truncate().text_size(12.5).font_medium().child(spaceName(space))),
        ...ports.map(port => this.row(t, port))])));
  }
}
