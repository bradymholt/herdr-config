import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { appHome, exec, notify, panes, run, setShared, shared, spaces, terminals } from "herdr";
import { closeTab } from "./closing.js";
import { isPage } from "./data.js";
import { describe } from "./page.js";
import { snoozedUntil } from "./snooze.js";
import { icon, mark, programIcon, WORDS } from "./parts.js";
import { stoppedAs } from "./stop.js";

// Background forks by the session they came from: { [tab id]: [{ short, id, name, status, cwd }] }.
const FORKS = "corral.forks";

export const forksOf = tab => shared(FORKS)?.[tab.id] ?? [];

/** Whether a session was put away while a fork of it still works or needs the person. It keeps its place until then. */
export const isHeld = tab => Boolean(tab.settled || snoozedUntil(tab)) && forksOf(tab).some(fork => ["working", "blocked"].includes(fork.status));

/** Finds the forks of this computer's sessions. `open`: [{ tab, pid }] for those not put away. */
export async function lookUpForks(open) {
  const away = spaces().filter(s => !s.machine).flatMap(s => s.tabs).filter(tab => !isPage(tab) && (tab.settled || snoozedUntil(tab)));
  const stopped = away.filter(stoppedAs).map(tab => [tab.id, stoppedAs(tab).resume.map(r => r.command.match(/ --resume ([\da-f-]{36})/)?.[1]).find(Boolean)]);
  const running = await describe(away.filter(tab => !stoppedAs(tab)).map(tab => ({ tab })));
  const at = Object.fromEntries([...[...open, ...running].map(({ tab, pid }) => [tab, pid]), ...stopped].filter(([, at]) => at));
  const r = await exec("python3", [`${appHome()}/mods/corral/forks.py`, JSON.stringify(at)]);
  if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop());
  const found = JSON.parse(r.stdout);
  if (JSON.stringify(found) !== JSON.stringify(shared(FORKS) ?? {})) setShared(FORKS, found);
}

/** The tabs that have a fork open: Map of the fork's short id to { tab, space }. */
function openForks() {
  const found = new Map(), all = panes(), known = new Map(terminals().map(x => [x.address, x]));
  for (const space of spaces()) for (const tab of space.tabs) for (const pane of all) {
    if (pane.tab !== tab.id || !pane.terminal || (pane.program?.shell && !stoppedAs(tab))) continue;
    const argv = known.get(pane.terminal)?.argv ?? [], at = argv.indexOf("attach");
    if (at > 0 && argv[at - 1] === "claude") found.set(argv[at + 1], { tab, space });
  }
  return found;
}

/** The ids of tabs that show a fork of one of `tabs`, and so are listed under it. */
export function nestedIn(tabs) {
  const shorts = tabs.flatMap(forksOf).map(fork => fork.short);
  if (!shorts.length) return new Set();
  const open = openForks();
  return new Set(shorts.map(short => open.get(short)?.tab.id).filter(Boolean));
}

function openFork({ short, cwd }, space) {
  const open = openForks().get(short);
  if (open) return run("tab.select", { id: open.tab.id });
  run("tab.new", { space: space.id, ...(cwd && { folder: cwd }), argv: ["claude", "attach", short] });
}

/** Opens a conversation that is a fork. Whether it was one. */
export function openForkOf(conversation) {
  for (const space of spaces()) for (const tab of space.tabs) {
    const fork = forksOf(tab).find(fork => fork.id === conversation);
    if (fork) {
      openFork(fork, space);
      return true;
    }
  }
  return false;
}

/** Ends a fork and takes it off Claude's list. Its conversation stays. */
async function removeFork({ short, name }) {
  const open = openForks().get(short);
  await exec("claude", ["stop", short], { timeout: 30_000 });
  const r = await exec("claude", ["rm", short], { timeout: 60_000 });
  if (r.code !== 0) return notify({ title: `Couldn't remove ${name}`, body: (r.stderr.trim() || r.stdout.trim()).split("\n")[0], level: "error" });
  setShared(FORKS, Object.fromEntries(Object.entries(shared(FORKS) ?? {}).map(([tab, forks]) => [tab, forks.filter(fork => fork.short !== short)])));
  if (open) closeTab(open.tab.id, { confirmed: true });
}

const SAID = { ...WORDS, failed: "Failed", stopped: "Stopped" };

/** A fork under the session it came from. */
export function forkRow(t, space, fork, { program, hovered, onHover }) {
  const { short, name, status } = fork;
  const open = openForks().get(short), on = Boolean(open?.tab.active && open.space.active);
  const loud = status === "blocked";
  return h_flex().id(`fork-${short}`).h(26).ml(16).pl(8).pr(4).mb(1).gap(7).flex_none().items_center().rounded(6).cursor_pointer()
    .text_size(12).text_color(on || loud ? t.foreground : t.muted).when(on, el => el.bg(t.selected)).when(!on, el => el.hover(s => s.bg(t.hover)))
    .on_hover(onHover).on_click(() => openFork(fork, space))
    .child(div().flex_none().opacity(0.7).child(programIcon(program, t)))
    .child(div().id(`fork-name-${short}`).flex_1().min_w(0).truncate().tooltip(`Fork: ${name}`).child(name))
    .when(!hovered || status === "working", el => el.child(h_flex().flex_none().pr(4).gap(6).items_center().text_size(11.5).text_color(loud ? t.blocked : t.dim)
      .when(["working", "blocked"].includes(status), row => row.child(mark(status, t))).when(status !== "working" && Boolean(SAID[status]), row => row.child(SAID[status]))))
    .when(hovered && status !== "working", el => el.child(h_flex().id(`fork-remove-${short}`).size(22).flex_none().items_center().justify_center().rounded(5)
      .text_color(t.dim).hover(s => s.bg(t.selected).text_color(t.foreground)).tooltip("Stop and remove. Its conversation is kept")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); removeFork(fork).catch(e => notify({ title: `Couldn't remove ${name}`, body: String(e.message ?? e), level: "error" })); })
      .child(icon("x", 14))));
}
