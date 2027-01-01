import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { appHome, panes, run, setShared, shared, spaces, terminals } from "herdr";
import { commandOf, defaultsOf, folderOf, leadOf, startFolder, statusOf } from "./data.js";
import { ago, mark, spaceColor, WORDS } from "./parts.js";
import { commandIn, restart } from "./stop.js";

// The tab of each space's manager: { [space id]: tab id }.
const MANAGERS = "corral.managers";
const STARTING = 10_000;

/** What to start a manager with. Its model is kept apart from that of new sessions. */
export const MANAGER = { key: "manager", name: "Claude Code", run: ["claude"] };
const instructions = () => `${appHome()}/mods/corral/manager/instructions.md`;
const argvOf = space => [...commandOf(space, MANAGER), "--append-system-prompt-file", instructions()];

/** Only on this computer, where its instructions are. */
export const hasManager = space => !space.machine && defaultsOf(space).manager !== false;

export const managerOf = space => hasManager(space) ? space.tabs.find(tab => tab.id === shared(MANAGERS)?.[space.id]) ?? null : null;
export const isManager = tab => spaces().some(space => managerOf(space)?.id === tab.id);

/** Remembers the tabs of managers that were just started. What a terminal was started with is lost when the computer restarts. */
export function noteManagers() {
  const started = terminals().filter(x => x.labels?.["herdr.tab"] && x.argv?.at(-1) === instructions());
  if (!started.length) return;
  const known = shared(MANAGERS) ?? {}, found = {};
  for (const space of spaces()) {
    if (space.machine || space.tabs.some(tab => tab.id === known[space.id])) continue;
    const tab = space.tabs.find(tab => started.some(x => x.labels["herdr.tab"] === tab.id));
    if (tab) found[space.id] = tab.id;
  }
  if (Object.keys(found).length) setShared(MANAGERS, { ...known, ...found });
}

/** Whether a session the manager started is still there, and so may report to it. */
export function hasWorkers(tab) {
  const mine = panes().filter(p => p.tab === tab.id).map(p => p.terminal).filter(Boolean);
  return terminals().some(x => x.state === "live" && mine.includes(x.parent));
}

const begin = (space, tab) => restart(tab.id, "Manager", commandIn(folderOf(space) ?? space.folder, argvOf(space)));

const startedAt = new Map();

/** Shows a space's manager, starting it in the space's main folder when it isn't running. */
export async function openManager(space) {
  const tab = managerOf(space), busy = Date.now() - (startedAt.get(space.id) ?? 0) < STARTING;
  if (tab) {
    run("tab.select", { id: tab.id });
    if (!busy && !tab.settled && leadOf(tab, panes())?.program?.shell) await begin(space, tab);
  } else if (!busy) {
    startedAt.set(space.id, Date.now());
    const folder = await startFolder(space);
    if (folder) run("tab.new", { space: space.id, name: "Manager", folder, argv: argvOf(space) });
    else startedAt.delete(space.id);
    return;
  }
  startedAt.set(space.id, Date.now());
}

/** Ends the manager's conversation and begins another in the same terminal, where its sessions report to. */
export async function startFresh(space) {
  const tab = managerOf(space);
  if (!tab) return openManager(space);
  startedAt.set(space.id, Date.now());
  await begin(space, tab);
  run("tab.select", { id: tab.id });
}

/** The first row of a space. It has no color until it is used, and the most when it works or waits for the person. */
export function managerRow(t, space, all, { hovered, onHover, onMenu, onOpen, activity }) {
  const tab = managerOf(space), color = spaceColor(space);
  const on = Boolean(tab?.active && space.active);
  const status = tab && !tab.settled ? statusOf(tab, all) : null, live = Boolean(WORDS[status]);
  const [fill, edge] = on ? ["3d", "a6"] : live ? ["1c", "4d"] : tab ? ["12", "00"] : ["00", "00"];
  return h_flex().id(`manager-${space.id}`).h(30).mt(2).mb(6).pl(7).pr(7).gap(8).flex_none().items_center().rounded(7).cursor_pointer()
    .border(1).border_color(`${color}${edge}`).bg(`${color}${fill}`).when(!on, el => el.hover(s => s.bg(t.hover)))
    .tooltip("Tell it what you want changed. It starts a session for each change and follows them")
    .on_hover(onHover).on_click(onOpen).on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); onMenu(); })
    .child(svg("mods/corral/manager/icon.svg").size(14).flex_none().text_color(tab ? color : t.dim))
    .child(div().flex_1().min_w(0).truncate().text_color(on || live || hovered ? t.foreground : tab ? t.muted : t.dim).when(on || live, el => el.font_medium()).child("Manager"))
    .when(live, el => el.child(div().flex_none().text_size(11.5).text_color(t[status]).child(WORDS[status])).child(mark(status, t)))
    .when(Boolean(tab) && !live && !on && activity > 0, el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(ago(activity))));
}
