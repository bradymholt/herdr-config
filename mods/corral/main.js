import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, appHome, checking, closeOverlay, exec, keys, layout, machines, nextCommand, notify, openOverlay, panes, props, run, setAgentOrder, settings, spaces, theme, window } from "herdr";
import { checkout, backgroundOf, cwdOf, defaultsOf, doWaiting, folderOf, installedAgents, isPage, isPinned, keepSpace, later, leadOf, newSpace, newSession, openPage, openSettings, pickSpaceFolder, pinned, spaceName, sessionName, statusOf, setDefaults, setFolder, setPinned, tilde } from "./data.js";
import { CloseDialog, describe, SpacePage, everySession, removeOnceFree } from "./page.js";
import { closeTab } from "./closing.js";
import { closePalette, PaletteDialog } from "./palette.js";
import { ago, badge, formatShortcut, icon, mark, programIcon, spaceColor, WORDS } from "./parts.js";
import { AddSpaceDialog } from "./add.js";
import { ChangesPanel } from "./changes.js";
import { askIn, AskPrompt, Asks, isPrivate, setPrivate, shellFor } from "./ask.js";
import { FindDialog } from "./find.js";
import { awaitsPr, checkSnoozed, setSnoozed, snoozedUntil, snoozeLabel, snoozeTimes, wake } from "./snooze.js";
import { resumeOpened, stop as stopSession, stoppedAs } from "./stop.js";
import { openPorts, PortsCard } from "./ports.js";
import { hasOwnTree, isFinished, lookUpPrs, prBadge, PrsCard, prWaits } from "./prs.js";
import { helperRow, helpersOf } from "./helpers.js";
import { forkRow, forksOf, isHeld, lookUpForks, nestedIn } from "./forks.js";
import { lookUpPhone, phoneRow, phoneSessionsOf } from "./phone.js";
import { hasManager, hasWorkers, isManager, managerOf, noteManagers, openManager, startFresh } from "./manager.js";
import { openStart, StartDialog } from "./start.js";
import { noteShown, Switcher, switchSession } from "./switcher.js";
import { Footer, UsageCard } from "./usage-view.js";
import { inspect, listWorktrees, uncommitted, worktreeOf } from "./worktrees.js";

const URGENCY = ["blocked", "done", "working", "idle"];

const stop = (_e, cx) => cx.stop_propagation();
const machineKey = name => `machine:${name}`;
const otherMachines = () => machines().filter(m => m.name);
const addSpace = machine => machine
  ? openOverlay({ mod: "corral", kind: "dialog", width: 520, height: 408, props: { part: "add", machine } })
  : newSpace();

const popup = (props, height) => openOverlay({ mod: "corral", kind: "popup", width: 220, height, props });

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

/** Settles sessions and stops them, moving on when nothing else in the shown one's space is open to show. */
function settle(...ids) {
  const going = new Set(ids);
  const all = spaces();
  for (const tab of all.flatMap(s => s.tabs)) if (going.has(tab.id))
    stopSession(tab.id, sessionName(tab, leadOf(tab, panes()))).catch(e => console.log(`corral: couldn't stop ${tab.id}: ${e}`));
  const home = all.find(s => s.active);
  const shown = home?.tabs.find(tab => tab.active && going.has(tab.id));
  // The shown one goes last, so Herdr can't move on to another that is about to go.
  for (const id of ids) if (id !== shown?.id) run("tab.settle", { id });
  if (!shown) return;
  run("tab.settle", { id: shown.id });
  const next = nextOpen(home, going);
  if (next) run("tab.select", { id: next.id });
}

/** Whether settling a session would only end its agent: nothing else runs in it, and it hasn't asked for a command to be run. */
function onlyAgent(tab, all) {
  const lead = leadOf(tab, all);
  return Boolean(lead?.program?.agent) && !askIn(tab) && !backgroundOf(tab, all)
    && all.every(p => p.tab !== tab.id || p === lead || !p.terminal || p.program?.shell);
}

/** The agent sessions in these spaces that settling wouldn't interrupt: idle, with nothing else running in them. */
function idleIn(ids) {
  const all = panes();
  return spaces().filter(s => ids.includes(s.id)).flatMap(s => s.tabs)
    .filter(tab => !tab.settled && !snoozedUntil(tab) && ["idle", "done"].includes(tab.status) && onlyAgent(tab, all) && !isManager(tab)).map(tab => tab.id);
}

/** What to show once the sessions in `going` are out of the way. */
function nextOpen(home, going) {
  const open = tab => !going.has(tab.id) && !tab.settled && !snoozedUntil(tab) && !isPage(tab);
  const at = home.tabs.findIndex(tab => tab.active);
  return home.tabs.slice(at).find(open) ?? home.tabs.findLast(open) ?? spaces().flatMap(s => s.tabs).find(open);
}

/** Puts sessions out of sight until a time. They keep running. */
function snooze(ids, until) {
  const going = new Set(ids);
  const home = spaces().find(s => s.active);
  if (home?.tabs.some(tab => tab.active && going.has(tab.id))) {
    const next = nextOpen(home, going);
    if (next) run("tab.select", { id: next.id });
    else openPage(home);
  }
  setSnoozed(ids, until);
}

/** When a session's agent last started, finished or asked for something. Opening a session doesn't count. */
const activityOf = tab => Math.max(0, ...agents().filter(a => a.tab === tab.id).map(a => a.since ?? 0)) || (tab.changed_at ?? 0);

/** A session's worktree, if it has one, and whether it holds work that exists nowhere else. */
async function treeOf(tab, space) {
  const [session] = await describe([{ tab }]);
  const trees = session.cwd ? await listWorktrees(session.cwd, space.machine).catch(() => null) : null;
  const tree = trees && worktreeOf(session, trees);
  if (!tree || tree.gone) return null;
  const { blocked } = await inspect({ ...tree, lock: null }, space.machine, [], []);
  return { tree, main: trees[0].path, unsaved: Boolean(blocked) };
}

async function sharesTree(tree, id, machine) {
  const others = await describe(everySession(machine).filter(({ tab }) => tab.id !== id));
  return others.some(session => worktreeOf(session, [null, tree]));
}

/** Settles a session whose work is merged, and removes its worktree unless that holds something unsaved or in use. */
async function finish(id) {
  const space = spaces().find(s => s.tabs.some(tab => tab.id === id)), tab = space?.tabs.find(tab => tab.id === id);
  if (!tab) return;
  const name = sessionName(tab, leadOf(tab, panes()));
  // Which worktree is its own shows only while it runs.
  const own = await treeOf(tab, space);
  settle(id);
  if (!own) return;
  const error = own.unsaved ? "It has unsaved work" : await sharesTree(own.tree, id, space.machine) ? "Another session uses it"
    : await removeOnceFree(own.tree.path, own.main, space.machine);
  if (error) notify({ title: `Settled ${name}, but kept its worktree`, body: error });
}

/** Closes settled sessions, except those with unsaved work, and removes the worktrees of those in `removing`. Returns how many it kept. */
async function closeSettled(ids, removing = new Set()) {
  let kept = 0;
  for (const id of ids) {
    const at = () => {
      const space = spaces().find(s => s.tabs.some(tab => tab.id === id));
      return { space, tab: space?.tabs.find(tab => tab.id === id) };
    };
    const { space, tab } = at();
    if (!tab?.settled) continue;
    const own = await treeOf(tab, space).catch(() => ({ unsaved: true }));
    if (own?.unsaved) { kept++; continue; }
    const remove = own && removing.has(id) && !(await sharesTree(own.tree, id, space.machine).catch(() => true));
    const now = at();
    if (!now.tab?.settled) continue;
    await keepSpace(now.space);
    run("tab.close", { id, confirmed: true });
    if (remove) {
      const error = await removeOnceFree(own.tree.path, own.main, space.machine).catch(e => String(e));
      if (error) console.log(`corral: kept ${own.tree.path}: ${error}`);
    }
  }
  return kept;
}

/** Closes a session, first asking about its worktree when it has one. */
async function close(id) {
  const space = spaces().find(s => s.tabs.some(tab => tab.id === id));
  const tab = space?.tabs.find(tab => tab.id === id);
  if (!tab) return;
  const [session] = await describe([{ tab }]);
  const folder = session.cwd || folderOf(space);
  const trees = folder ? await listWorktrees(folder, space.machine).catch(() => null) : null;
  const tree = trees && worktreeOf(session, trees);
  if (!tree) return closeTab(id);
  openOverlay({ mod: "corral", kind: "dialog", width: 460,
    props: { part: "close", tab: id, name: session.name, tree, main: trees[0].path, machine: space.machine } });
}

/** The folder a session works in, which for Claude can be a worktree its terminal isn't in. */
async function workFolder(tab, space) {
  const [session] = await describe([{ tab }]);
  const trees = session.cwd ? await listWorktrees(session.cwd, space.machine).catch(() => null) : null;
  return (trees && worktreeOf(session, trees)?.path) || session.cwd || folderOf(space);
}

/** The session's own pane, and the first terminal split in beside it. */
function sideTerminal(tab) {
  const mine = panes().filter(p => p.tab === tab.id && p.terminal);
  const lead = leadOf(tab, mine);
  const side = mine.find(p => p !== lead && !p.program?.agent);
  return { lead, side, shown: Boolean(side) && (!tab.zoomed || side.zoomed) };
}

/** Opens a terminal beside the session. Hiding it zooms the session, so what runs in it carries on. */
/** Brings the shared browser to the front, at this session's tab. */
async function showBrowser(tab, space) {
  if (space.machine) return notify({ title: "The browser only works with sessions on this computer", level: "info" });
  const r = await exec("python3", [`${appHome()}/mods/corral/browser.py`, "button", tab.id], { timeout: 30_000 }).catch(e => ({ code: 1, stderr: String(e) }));
  if (r.code !== 0) notify({ title: "Couldn't open the browser", body: r.stderr.trim().split("\n").pop(), level: "error" });
}

const openingBeside = new Set();

async function toggleTerminal(tab, space) {
  const { lead, side, shown } = sideTerminal(tab);
  if (!lead) return;
  if (shown) {
    if (side.zoomed) run("pane.zoom", { pane: side.pane });
    return run("pane.zoom", { pane: lead.pane });
  }
  if (side) {
    run("pane.zoom", { pane: lead.pane });
    return run("pane.focus", { pane: side.pane });
  }
  if (openingBeside.has(tab.id)) return;
  openingBeside.add(tab.id);
  try {
    const folder = await workFolder(tab, space);
    run("pane.focus", { pane: lead.pane });
    run("terminal.open", { folder, place: "right", ...(!space.machine && { argv: shellFor(tab) }) });
  } finally { openingBeside.delete(tab.id); }
}

const askActions = {
  folderFor: workFolder,
  open(beside, folder) {
    const tab = spaces().find(s => s.active)?.tabs.find(tab => tab.active);
    const next = beside ?? sideTerminal(tab).lead;
    if (tab.zoomed) run("pane.zoom", { pane: panes().find(p => p.tab === tab.id && p.zoomed).pane });
    run("pane.focus", { pane: next.pane });
    run("terminal.open", { folder, place: beside ? "down" : "right", argv: shellFor(tab) });
  },
  reveal(tab, pane) {
    const zoomed = panes().find(p => p.tab === tab.id && p.zoomed);
    if (zoomed && zoomed.pane !== pane.pane) run("pane.zoom", { pane: zoomed.pane });
    run("pane.focus", { pane: pane.pane });
  },
};

function shortcutOf(name) {
  const bound = keys().find(k => k.section === "layout:corral" && k.action === `corral.${name}`);
  return bound ? formatShortcut(bound.keys, window()?.platform === "macos") : null;
}

const shortcutTip = (name, label) => shortcutOf(name) ? `${label} (${shortcutOf(name)})` : label;

function panelShown(id) {
  const root = layout(), panel = findNode(root, "panel");
  return Boolean(panel) && !panel.hidden && findNode(root, "panel-body")?.active === id;
}

function togglePanel(id) {
  if (panelShown(id)) return run("layout.hide", { id: "panel" });
  run("layout.select", { stack: "panel-body", child: id });
  run("layout.show", { id: "panel" });
}

/** The space whose sessions a space is listed with: its repository's, when it is a worktree. */
async function listedUnder(space) {
  if (!space) return null;
  const at = s => checkout(folderOf(s) ?? cwdOf(s), s.machine).catch(() => null);
  const mine = await at(space);
  if (!mine?.linked) return space;
  for (const other of spaces()) {
    if (other.machine !== space.machine) continue;
    const its = await at(other);
    if (its && !its.linked && its.repo === mine.repo) return other;
  }
  return space;
}

async function command(name) {
  if (name === "files" || name === "changes") return togglePanel(name);
  if (name === "new" || name === "start") {
    const space = await listedUnder(spaces().find(s => s.active));
    if (!space) return newSpace();
    return name === "new" ? newSession(space) : openStart(space);
  }
  if (name === "later") return doWaiting();
  if (name.startsWith("finish-")) return finish(name.slice("finish-".length));
  if (name === "switch" || name === "switch-back") return switchSession(name === "switch" ? 1 : -1);
  if (name === "palette") return closePalette() || openOverlay({ mod: "corral", kind: "dialog", width: 680, height: 478, props: { part: "palette" } });
  if (name === "add") return openOverlay({ mod: "corral", kind: "dialog", width: 220, props: { part: "menu", machines: true } });
  if (name === "find") return openOverlay({ mod: "corral", kind: "dialog", width: 680, height: 478, props: { part: "find" } });
  if (name === "ports") return openPorts("dialog");
  const space = spaces().find(s => s.active);
  const tab = space?.tabs.find(tab => tab.active);
  if (tab && ["close", "settle", "snooze"].includes(name) && isManager(tab))
    return notify({ title: "The manager stays with its space", body: "Right-click the space to start it fresh or turn it off." });
  if (tab && name === "close") return isPage(tab) ? closeTab(tab.id) : close(tab.id);
  if (!tab || isPage(tab)) return;
  if (name === "terminal") return toggleTerminal(tab, space);
  if (name === "browser") return showBrowser(tab, space);
  if (name === "settle") return settle(tab.id);
  if (name === "snooze") return openOverlay({ mod: "corral", kind: "dialog", width: 220, props: { part: "menu", snooze: [tab.id] } });
}

const managerFailed = e => notify({ title: "Couldn't start the manager", body: String(e.message ?? e), level: "error" });

function turnOff(space) {
  const tab = managerOf(space);
  setDefaults(space, { manager: false });
  if (tab && !tab.settled) settle(tab.id);
}

const waitsFor = ids => {
  const tab = ids.length === 1 && spaces().flatMap(s => s.tabs).find(tab => tab.id === ids[0]);
  return tab ? prWaits(tab) : [];
};

const snoozeMenu = ids => popup({ part: "menu", snooze: ids }, 145 + 31 * waitsFor(ids).length);

const button = (t, id, name, label, action) => h_flex().id(id).size(22).flex_none().items_center().justify_center().rounded(5)
  .text_color(t.dim).hover(s => s.bg(t.selected).text_color(t.foreground)).cursor_pointer().tooltip(label)
  .on_mouse_down("left", stop).on_click((e, cx) => { cx.stop_propagation(); action(e); }).child(icon(name, 14));

// The tallest the space menu gets.
const SPACE_MENU = 460;
const COUNT_EVERY = 30_000;
// How long a manager sits idle before it is stopped. Opening it resumes it.
const MANAGER_RESTS = 24 * 3_600_000;
// How strongly a space's color shows on its panel: about 5%, as the alpha of a hex color.
const TINT = "0d";
// Branches named by addWorktree and by Claude's --worktree.
const GENERATED = /^(session-(?=[a-z]*\d)[a-z0-9]{6,8}|worktree-[a-z]+-[a-z]+-[a-z]+)$/;

export default class Corral extends View {
  init(_props, cx) {
    this.part = props()?.part ?? "list";
    if (this.part === "menu") {
      this.at = 0;
      this.agents = [];
      this.focus = cx.focus_handle();
      this.focus.focus();
      if (props().tab || props().models || props().snooze || props().machines || props().manager) return;
      const space = spaces().find(s => s.id === props().space);
      cx.spawn(async cx => {
        this.agents = await installedAgents(space?.machine);
        cx.notify();
      });
      return;
    }
    if (this.part === "top" && !checking()) {
      new Asks(cx, askActions);
      cx.timer.every(500, noteShown);
      cx.spawn(async () => {
        for (;;) {
          const name = await nextCommand();
          // Not awaited: a slow one would hold up every shortcut after it.
          command(name).catch(e => console.log(`corral: ${name} failed: ${e}`));
        }
      });
    }
    if (this.part === "page" || this.part === "settings") this.page = new SpacePage(cx);
    if (this.part === "close") this.page = new CloseDialog(cx);
    if (this.part === "foot") this.page = new Footer(cx);
    if (this.part === "ask") this.page = new AskPrompt(cx);
    if (this.part === "add") this.page = new AddSpaceDialog(cx);
    if (this.part === "palette") this.page = new PaletteDialog(cx);
    if (this.part === "ports") this.page = new PortsCard(cx);
    if (this.part === "prs") this.page = new PrsCard(cx);
    if (this.part === "switcher") this.page = new Switcher(cx);
    if (this.part === "start") this.page = new StartDialog(cx);
    if (this.part === "find") this.page = new FindDialog(cx);
    if (this.part === "changes") this.page = new ChangesPanel(cx);
    if (this.part === "usage-card") this.page = new UsageCard();
    if (this.part !== "list") return;
    this.checkouts = {};
    this.branches = {};
    this.changes = {};
    this.folded = new Set(JSON.parse(localStorage.getItem("folded") ?? "[]"));
    this.used = JSON.parse(localStorage.getItem("used") ?? "{}");
    this.settledOpen = false;
    this.snoozedOpen = false;
    this.picked = new Set();
    this.order = [];
    this.nested = new Set();
    if (checking()) return;
    this.lookUp(cx);
    cx.timer.every(1000, cx => { if (window()?.visible) this.lookUp(cx); });
    this.lookUpBranches(cx);
    cx.timer.every(5000, cx => { if (window()?.visible) this.lookUpBranches(cx); });
    const lookUpPhones = () => { if (window()?.visible) lookUpPhone().catch(e => console.log(`corral: phone sessions: ${e}`)); };
    lookUpPhones();
    cx.timer.every(5000, lookUpPhones);
    cx.timer.every(300, () => { resumeOpened(); checkSnoozed(); noteManagers(); });
    const lookUpPulls = () => { if (window()?.visible || awaitsPr()) lookUpPrs().catch(e => console.log(`corral: pull requests: ${e}`)); };
    lookUpPulls();
    cx.timer.every(60_000, lookUpPulls);
    cx.timer.every(60_000, cx => {
      this.settleQuiet();
      const old = this.groups().flatMap(({ space, sessions }) => {
        const limit = defaultsOf(space).closeAfter * 3_600_000;
        return sessions.map(({ tab }) => tab).filter(tab => limit && tab.settled && !isHeld(tab) && tab.settled_at && Date.now() - tab.settled_at > limit);
      });
      const removing = new Set(this.groups().filter(({ space }) => defaultsOf(space).removeTrees).flatMap(({ sessions }) => sessions.map(({ tab }) => tab.id)));
      if (old.length) this.closeAll(old.map(tab => tab.id), cx, { removing });
    });
  }

  /** Finds the repository of each space that has moved since the last look. */
  lookUp(cx) {
    if (this.looking) return;
    const all = panes();
    const moved = spaces().map(space => ({ space, cwd: folderOf(space) ?? cwdOf(space, all) }))
      .filter(({ space, cwd }) => cwd && this.checkouts[space.id]?.cwd !== cwd);
    if (!moved.length) return;
    this.looking = true;
    cx.spawn(async cx => {
      try {
        for (const { space, cwd } of moved) {
          const found = await checkout(cwd, space.machine).catch(() => null);
          this.checkouts[space.id] = { cwd, ...found };
          if (found && !folderOf(space)) setFolder(space, found.top);
        }
      } finally { this.looking = false; }
      cx.notify();
    });
  }

  /**
   * Settles sessions that have sat idle for as long as their space allows. One that is on screen, busy,
   * running something in the background, waiting for the person or already settled counts as in use, so bringing one back starts its wait again.
   * One with something else running in it, such as a dev server, stays until that ends.
   */
  settleQuiet() {
    const now = Date.now(), all = panes();
    const before = JSON.parse(localStorage.getItem("used") ?? "{}"), used = {};
    for (const group of this.groups()) {
      const manager = managerOf(group.space);
      for (const { tab, space } of [...(manager ? [{ tab: manager, space: group.space }] : []), ...group.sessions]) {
        const limit = tab !== manager ? defaultsOf(group.space).settleAfter * 3_600_000 : hasWorkers(tab) ? 0 : MANAGER_RESTS;
        const quiet = tab.status === "idle" && !tab.settled && !snoozedUntil(tab) && !(tab.active && space.active) && !backgroundOf(tab, all);
        used[tab.id] = quiet && before[tab.id] ? Math.max(before[tab.id], tab.changed_at ?? 0) : now;
        if (limit && now - used[tab.id] >= limit && onlyAgent(tab, all)) settle(tab.id);
      }
    }
    this.used = used;
    localStorage.setItem("used", JSON.stringify(used));
  }

  /** The branch each open session is on, following Claude into its worktrees, or what is uncommitted when the branch says nothing. */
  lookUpBranches(cx) {
    if (this.lookingAtBranches) return;
    this.lookingAtBranches = true;
    cx.spawn(async cx => {
      try {
        const open = this.groups().flatMap(({ sessions }) => sessions).filter(({ tab }) => !tab.settled && !snoozedUntil(tab));
        const described = await describe(open);
        lookUpForks(described.filter((_, i) => !open[i].space.machine)).catch(e => console.log(`corral: forks: ${e}`));
        const lists = new Map();
        const treesAt = (folder, on) => {
          const key = JSON.stringify([on, folder]);
          if (!lists.has(key)) lists.set(key, listWorktrees(folder, on).catch(() => null));
          return lists.get(key);
        };
        const edits = new Map();
        const editsAt = (path, on) => {
          const key = JSON.stringify([on, path]);
          if (!edits.has(key)) edits.set(key, uncommitted(path, on).catch(() => null));
          return edits.get(key);
        };
        const counting = Date.now() - (this.countedAt ?? 0) > COUNT_EVERY;
        if (counting) this.countedAt = Date.now();
        const branches = {}, changes = {};
        await Promise.all(described.map(async (session, i) => {
          const { tab, space } = open[i];
          const trees = session.cwd ? await treesAt(session.cwd, space.machine) : null;
          const tree = trees && (worktreeOf(session, trees) ?? trees[0]);
          branches[tab.id] = tree?.branch ?? null;
          if (!tree || tree.gone || (tree.branch && !GENERATED.test(tree.branch))) return;
          changes[tab.id] = counting || !(tab.id in this.changes) ? await editsAt(tree.path, space.machine) : this.changes[tab.id];
        }));
        const same = (a, b) => open.every(({ tab: { id } }) => JSON.stringify(a[id]) === JSON.stringify(b[id]));
        if (same(branches, this.branches) && same(changes, this.changes)) return;
        this.branches = branches;
        this.changes = changes;
        cx.notify();
      } catch (e) {
        console.log(`corral: branches: ${e}`);
      } finally { this.lookingAtBranches = false; }
    });
  }

  /** One entry per space: pinned ones, then the last active first. Its sessions go by activity too. A worktree's sessions are listed under its main checkout when that is open too. */
  groups() {
    const mains = new Map();
    const key = space => JSON.stringify([space.machine, this.checkouts[space.id]?.repo]);
    for (const space of spaces()) {
      const at = this.checkouts[space.id];
      if (at?.repo && !at.linked && !mains.has(key(space))) mains.set(key(space), space.id);
    }
    const found = new Map();
    const add = (id, space, sessions) => {
      if (!found.has(id)) found.set(id, { space, sessions: [], spaces: [] });
      const group = found.get(id);
      if (id === space.id) group.space = space;
      group.spaces.push(space.id);
      group.sessions.push(...sessions);
    };
    for (const space of spaces()) {
      const linked = this.checkouts[space.id]?.linked;
      const main = linked && mains.get(key(space));
      add(main || space.id, space, space.tabs.filter(tab => !isPage(tab) && managerOf(space)?.id !== tab.id).map(tab => ({ tab, space, worktree: main ? spaceName(space) : null })));
    }
    const activity = new Map(spaces().flatMap(space => space.tabs).map(tab => [tab.id, tab.settled || snoozedUntil(tab) ? 0 : activityOf(tab)]));
    const latest = ({ space, sessions }) => Math.max(activity.get(managerOf(space)?.id) ?? 0, ...sessions.map(({ tab }) => activity.get(tab.id)));
    for (const { sessions } of found.values()) sessions.sort((a, b) => activity.get(b.tab.id) - activity.get(a.tab.id));
    const pins = pinned();
    const place = ({ space }) => pins.includes(space.id) ? pins.indexOf(space.id) : pins.length;
    const groups = [...found.values()].sort((a, b) => place(a) - place(b) || latest(b) - latest(a));
    return [...new Set(spaces().map(space => space.machine))].flatMap(machine => groups.filter(({ space }) => space.machine === machine));
  }

  toggle(id, cx) {
    if (!this.folded.delete(id)) this.folded.add(id);
    localStorage.setItem("folded", JSON.stringify([...this.folded]));
    cx.notify();
  }

  /** Cmd-click picks one session, Shift-click all from the last one clicked, and a plain click opens it. */
  click(tab, { modifiers }, cx) {
    const away = tab.settled || snoozedUntil(tab);
    const from = this.order.indexOf(this.anchor), to = this.order.indexOf(tab.id);
    if (!away && modifiers.shift && from >= 0 && to >= 0) {
      for (const id of this.order.slice(Math.min(from, to), Math.max(from, to) + 1)) this.picked.add(id);
    } else {
      this.anchor = tab.id;
      if (!away && (modifiers.platform || modifiers.shift)) {
        if (!this.picked.delete(tab.id)) this.picked.add(tab.id);
      } else {
        this.picked.clear();
        run("tab.select", { id: tab.id });
      }
    }
    cx.notify();
  }

  pickedBar(t, ids) {
    const act = (id, label, action) => h_flex().id(id).h(24).px(9).flex_none().items_center().rounded(6).cursor_pointer()
      .bg(t.hover).text_color(t.foreground).hover(s => s.bg(t.selected)).on_click((_e, cx) => { action(); this.picked.clear(); cx.notify(); }).child(label);
    return h_flex().h(28).mt(2).mx(8).pl(8).gap(6).flex_none().items_center().text_size(12)
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(`${ids.length} selected`))
      .child(act("picked-snooze", "Snooze", () => snoozeMenu(ids)))
      .child(act("picked-settle", "Settle", () => settle(...ids)))
      .child(act("picked-clear", "Clear", () => {}));
  }

  closeAll(ids, cx, { asked = false, removing } = {}) {
    this.confirmClose = false;
    if (this.closing) return;
    this.closing = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const kept = await closeSettled(ids, removing);
        if (asked && kept) notify({ title: `Kept ${kept} settled session${kept === 1 ? "" : "s"}`, body: "Their worktrees have unsaved work." });
      } finally {
        this.closing = false;
        cx.notify();
      }
    });
  }

  closeButtons(t, ids) {
    const act = (id, label, color, action) => h_flex().id(id).h(22).px(7).flex_none().items_center().rounded(5).text_color(color)
      .hover(s => s.bg(t.selected)).cursor_pointer().on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); cx.notify(); }).child(label);
    if (this.closing) return h_flex().size(22).flex_none().items_center().justify_center().child(icon("spinner", 12).text_color(t.dim).spin(900));
    if (!this.confirmClose) return act("settled-close", "Close all", t.dim, () => { this.confirmClose = true; });
    return h_flex().flex_none().gap(2).child(act("settled-close-yes", `Close ${ids.length}`, t.blocked, cx => this.closeAll(ids, cx, { asked: true })))
      .child(act("settled-close-no", "Cancel", t.muted, () => { this.confirmClose = false; }));
  }

  hover(id) {
    return (over, cx) => {
      if (over) this.hovered = id;
      else if (this.hovered === id) this.hovered = null;
      cx.notify();
    };
  }

  machineHeader(t, { name, layout }, groups) {
    const all = panes(), folded = this.folded.has(machineKey(name)), hovered = this.hovered === machineKey(name);
    const status = folded && URGENCY.find(s => s !== "idle" && groups.some(({ sessions }) => sessions.some(({ tab }) => !tab.settled && !snoozedUntil(tab) && statusOf(tab, all) === s)));
    return h_flex().id(`machine-${name}`).h(30).mt(4).pl(8).pr(4).gap(6).flex_none().items_center().rounded(7).text_size(11.5).font_medium().text_color(t.dim)
      .when(folded && groups.some(({ space }) => space.active), el => el.bg(t.selected))
      .hover(s => s.bg(t.hover)).cursor_pointer().tooltip(folded ? `Show ${name}` : `Hide ${name}. Its sessions keep running`)
      .on_hover(this.hover(machineKey(name))).on_click((_e, cx) => this.toggle(machineKey(name), cx))
      .child(icon("server", 13)).child(div().flex_initial().min_w(0).truncate().child(name))
      .child(icon(folded ? "chevron-right" : "chevron-down", 12).opacity(folded || hovered ? 1 : 0)).child(div().flex_1())
      .when(layout === "unavailable", el => el.child(div().flex_none().child("Offline")))
      .when(Boolean(status), el => el.child(mark(status, t)))
      .when(hovered && layout === "ready", el => el.child(button(t, `machine-add-${name}`, "folder-plus", `Add a space on ${name}`, () => addSpace(name))));
  }

  header(t, { space, sessions, spaces: under }, open) {
    const hovered = this.hovered === `space-${space.id}`;
    const own = managerOf(space), on = space.active && space.tabs.some(tab => tab.active && (isPage(tab) || tab.id === own?.id));
    const active = sessions.filter(({ tab }) => !tab.settled && !snoozedUntil(tab)), count = active.filter(({ tab }) => !this.nested.has(tab.id)).length;
    const all = panes(), manager = own, its = manager && !manager.settled ? statusOf(manager, all) : null, status = URGENCY.find(s => s !== "idle" && active.some(({ tab }) => statusOf(tab, all) === s) || its === s
      || (s !== "done" && sessions.some(({ tab }) => (active.some(a => a.tab === tab) || isHeld(tab)) && forksOf(tab).some(fork => fork.status === s))));
    return h_flex().id(`space-${space.id}`).h(30).pl(8).pr(4).gap(8).flex_none().items_center().rounded(7)
      .when(on, el => el.bg(t.selected)).when(!on, el => el.hover(s => s.bg(t.hover))).cursor_pointer().tooltip(tilde(folderOf(space)) ?? "No folder chosen yet")
      .on_hover(this.hover(`space-${space.id}`)).on_click(() => hasManager(space) ? openManager(space).catch(managerFailed) : openSettings(space))
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); popup({ part: "menu", space: space.id, under }, SPACE_MENU); })
      .child(badge(space, spaceName(space)))
      .child(div().flex_initial().min_w(0).truncate().text_size(14).font_bold().text_color(t.foreground).child(spaceName(space)))
      .child(h_flex().id(`fold-${space.id}`).size(20).ml(-4).flex_none().items_center().justify_center().rounded(5).text_color(t.dim)
        .hover(s => s.bg(t.selected).text_color(t.foreground)).tooltip(open ? "Fold" : "Unfold").on_mouse_down("left", stop)
        .on_click((_e, cx) => { cx.stop_propagation(); this.toggle(space.id, cx); }).child(icon(open ? "chevron-down" : "chevron-right", 12).opacity(!open || hovered ? 1 : 0)))
      .child(div().flex_1())
      .when(!open && Boolean(status), el => el.child(mark(status, t)))
      .when(open && Boolean(WORDS[its]), el => el.child(div().flex_none().text_size(11.5).text_color(t[its]).child(WORDS[its])).child(mark(its, t)))
      .when(!hovered, el => el.child(h_flex().size(22).flex_none().items_center().justify_center().text_size(11.5).text_color(t.dim).child(count ? String(count) : "")))
      .when(hovered, el => el.child(button(t, `space-pin-${space.id}`, isPinned(space) ? "pin-off" : "pin", isPinned(space) ? "Unpin" : "Pin to top", () => setPinned(space, !isPinned(space)))))
      .when(hovered, el => el.child(button(t, `space-new-${space.id}`, "plus", (label => space.active ? shortcutTip("new", label) : label)(`New ${defaultsOf(space).agent.name} session${defaultsOf(space).worktree && this.checkouts[space.id]?.repo ? " in its own worktree" : ""}`), e => e.modifiers.shift ? popup({ part: "menu", space: space.id, under }, SPACE_MENU) : newSession(space))));
  }

  /** `list` tells apart rows for the same session: it can be under Needs you and its space at once. */
  session(t, { tab, space, worktree, group }, all, list = "space") {
    const row = `${list}-${tab.id}`;
    const lead = leadOf(tab, all);
    const name = sessionName(tab, lead);
    const on = tab.active && space.active;
    const hovered = this.hovered === row;
    const picked = !tab.settled && this.picked.has(tab.id);
    const status = statusOf(tab, all);
    const background = !tab.settled && status !== "blocked" ? backgroundOf(tab, all) : null;
    const loud = status === "blocked" || status === "done";
    const until = snoozedUntil(tab);
    const open = !tab.settled && !until;
    // What's left for the name, at about 6.5 px a letter.
    const width = findNode(layout(), "sidebar")?.size?.px ?? 268;
    const room = (width - (open ? 94 : 72 + (worktree ? 20 : 0) + (group ? 98 : 0))) / 6.5;
    const vivid = on || hovered || status === "working" || status === "blocked";
    const base = el => el.id(`session-${row}`).pl(8).pr(4).flex_none().rounded(7).cursor_pointer()
      .when(on, el => el.bg(t.selected)).when(!on && picked, el => el.bg(t.hover)).when(!on, el => el.hover(s => s.bg(t.hover)))
      .on_hover(this.hover(row))
      .on_click((e, cx) => this.click(tab, e, cx))
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); popup(isManager(tab) ? { part: "menu", manager: space.id } : { part: "menu", tab: tab.id, picking: this.picking }, 145 + (open && isFinished(tab) && hasOwnTree(tab) ? 31 : 0)); });
    const program = stoppedAs(tab)?.program ?? lead?.program ?? {};
    const symbol = picked ? icon("check", 14).text_color(t.accent) : div().flex_none().opacity(vivid ? 1 : open ? 0.8 : 0.4).child(programIcon(program, t));
    const title = div().id(`name-${row}`).when(name.length > room, el => el.tooltip(name)).min_w(0).truncate()
      .text_color(open || on ? t.foreground : t.muted).opacity(on || picked || loud || hovered || !open || status === "working" ? 1 : 0.75).when(loud, el => el.font_medium()).child(name);
    const small = text => div().flex_none().pr(4).text_size(11.5).text_color(open ? t.muted : t.dim).child(text);
    if (open) {
      const branch = this.branches[tab.id] ?? worktree;
      const place = [group, GENERATED.test(branch) ? null : branch].filter(Boolean).join(" · ");
      const edits = this.changes[tab.id];
      const word = list !== "waiting" && WORDS[status];
      const acting = hovered && !this.picking && !isManager(tab);
      const top = h_flex().h(20).gap(6).items_center().child(title.flex_1())
        .when(acting, el => el.child(h_flex().flex_none()
          .child(button(t, `snooze-${row}`, "clock", shortcutTip("snooze", "Snooze"), () => snoozeMenu([tab.id])))
          .child(button(t, `settle-${row}`, "archive", shortcutTip("settle", "Settle"), () => settle(tab.id)))))
        .when(!acting && Boolean(program.agent && activityOf(tab)), el => el.child(small(ago(activityOf(tab)))));
      const pulls = prBadge(t, tab, row);
      if (!place && !edits && !background && !pulls && !WORDS[status]) return base(v_flex()).h(28).mb(1).justify_center().child(top.pr(4).child(symbol));
      return base(v_flex()).h(48).mb(1).justify_center().child(top)
        .child(h_flex().h(20).pr(4).gap(6).items_center()
          .when(Boolean(WORDS[status]), el => el.child(mark(status, t)))
          .when(Boolean(word), el => el.child(div().flex_none().text_size(11.5).text_color(t[status]).child(word)))
          .when(Boolean(background), el => el.child(h_flex().id(`background-${row}`).flex_none().gap(5).items_center().text_size(11.5).text_color(t.dim)
            .tooltip(background?.titles.join("\n") || "Commands still running").child(icon("terminal", 12)).child(`${background?.count} in background`)))
          .when(Boolean(place), el => el.child(div().id(`branch-${row}`).when(place.length > (width - (63 + (word ? 70 : 0) + (background ? 115 : 0) + (pulls ? 62 : 0))) / 6.5, el => el.tooltip(place)).min_w(0).truncate().text_size(12).text_color(t.muted).child(place)))
          .when(Boolean(edits), el => el.child(h_flex().id(`edits-${row}`).flex_none().gap(5).text_size(11.5).tooltip("Uncommitted changes")
            .when(edits?.added > 0, el => el.child(div().text_color(t.ansi2).child(`+${edits.added}`)))
            .when(edits?.removed > 0, el => el.child(div().text_color(t.ansi1).child(`-${edits.removed}`)))
            .when(edits?.fresh > 0, el => el.child(div().text_color(t.muted).child(`${edits.fresh} new file${edits.fresh === 1 ? "" : "s"}`)))))
          .child(div().flex_1())
          .when(Boolean(pulls), el => el.child(pulls))
          .child(symbol));
    }
    return base(h_flex()).h(30).gap(8).items_center().child(symbol).child(title.flex_1())
      .when(Boolean(worktree), el => el.child(icon("branch", 12).id(`worktree-${row}`).text_color(t.dim).tooltip(`Worktree: ${worktree}`)))
      .when(Boolean(group), el => el.child(div().max_w(90).truncate().text_size(11).text_color(t.dim).child(group)))
      .when(hovered && Boolean(until), el => el.child(button(t, `wake-${row}`, "x", "End snooze", () => wake([tab.id]))))
      .when(!hovered && Boolean(until), el => el.child(small(snoozeLabel(tab))))
      .when(!hovered && tab.settled && list === "space", el => el.child(small("Settled")))
      .when(hovered && tab.settled, el => el.child(button(t, `close-${row}`, "x", "Close", () => close(tab.id))))
      .when(!hovered && Boolean(WORDS[status]), el => el.child(h_flex().flex_none().pr(4).items_center().child(mark(status, t))));
  }

  list(t) {
    const all = panes();
    const groups = this.groups();
    const away = space => Boolean(space.machine) && this.folded.has(machineKey(space.machine));
    const near = groups.filter(({ space }) => !away(space));
    const sessions = near.flatMap(p => p.sessions.map(s => ({ ...s, group: spaceName(p.space) })));
    const managers = near.map(({ space }) => ({ tab: managerOf(space), space, group: spaceName(space) })).filter(({ tab }) => tab);
    const waiting = [...managers, ...sessions].filter(s => !s.tab.settled && !snoozedUntil(s.tab) && statusOf(s.tab, all) === "blocked").sort((a, b) => (a.tab.changed_at ?? 0) - (b.tab.changed_at ?? 0));
    const settled = sessions.filter(s => s.tab.settled && !isHeld(s.tab))
      .sort((a, b) => (b.tab.settled_at ?? 0) - (a.tab.settled_at ?? 0));
    const snoozed = sessions.filter(s => snoozedUntil(s.tab) && !isHeld(s.tab)).sort((a, b) => snoozedUntil(a.tab) - snoozedUntil(b.tab));
    const open = sessions.filter(s => !s.tab.settled && !snoozedUntil(s.tab));
    this.nested = nestedIn(sessions.map(({ tab }) => tab).filter(tab => isHeld(tab) || (!tab.settled && !snoozedUntil(tab))));
    const visible = group => group.sessions.filter(({ tab, space }) => (isHeld(tab) || (!tab.settled && !snoozedUntil(tab))) && (this.folded.has(group.space.id) ? tab.active && space.active : !this.nested.has(tab.id)));
    this.order = near.flatMap(visible).map(({ tab }) => tab.id);
    this.anchor ??= this.order.find(id => open.some(({ tab, space }) => tab.id === id && tab.active && space.active));
    const picked = [...new Set([...waiting.map(({ tab }) => tab.id), ...this.order])].filter(id => this.picked.has(id));
    this.picking = picked.length > 0;
    const machineRow = machine => this.machineHeader(t, machine, groups.filter(({ space }) => space.machine === machine.name));
    const known = otherMachines();
    const lost = [...new Set(groups.map(({ space }) => space.machine))].filter(name => name && !known.some(m => m.name === name)).map(name => ({ name, layout: "unavailable" }));
    if (!checking()) setAgentOrder(near.flatMap(({ space, sessions }) => [managerOf(space), ...sessions.map(({ tab }) => tab)]).filter(tab => tab && !tab.settled && !snoozedUntil(tab)).flatMap(tab => agents().filter(a => a.tab === tab.id).map(a => a.address)));
    return v_flex().size_full().min_h(0).text_size(13)
      .child(this.picking ? this.pickedBar(t, picked) : h_flex().h(28).ml(8).mr(12).mt(2).gap(6).flex_none().items_center()
        .child(h_flex().h(28).flex_1().min_w(0).px(9).gap(8).items_center().rounded(7).id("corral-search").bg(t.hover).text_color(t.dim)
          .hover(s => s.bg(t.selected).text_color(t.foreground)).cursor_pointer().on_click(() => { command("palette"); })
          .child(icon("search", 14)).child(div().min_w(0).truncate().flex_1().text_size(12.5).child("Search or run"))
          .when(Boolean(shortcutOf("palette")), el => el.child(div().flex_none().text_size(11.5).child(shortcutOf("palette")))))
        .child(button(t, "space-add", "folder-plus", "Add a space or machine", () => popup({ part: "menu", machines: true }, 31 * (otherMachines().length + 2) + 14))))
      .when(waiting.length > 0, el => el.child(v_flex().flex_none().max_h("35%").mt(4).px(8)
        .child(h_flex().h(30).px(8).flex_none().items_center().text_size(11.5).font_medium().text_color(t.blocked).child("Needs you"))
        .child(v_flex().id("waiting-list").min_h(0).overflow_y_scrollbar().mode("hover")
          .children(waiting.map(s => this.session(t, s, all, "waiting"))))))
      .child(v_flex().id("corral-list").flex_1().min_h(0).mt(8).px(8).pb(8).overflow_y_scrollbar().mode("hover")
        .children([{ name: null }, ...known, ...lost].flatMap(machine => [
          ...(machine.name ? [machineRow(machine)] : []),
          ...near.filter(({ space }) => space.machine === machine.name).flatMap((group, i, its) => {
            const last = isPinned(group.space) && its[i + 1] && !isPinned(its[i + 1].space);
            const unfolded = !this.folded.has(group.space.id);
            return [
              ...(i === 0 && isPinned(group.space) ? [h_flex().h(24).px(8).gap(6).flex_none().items_center().text_size(11.5).font_medium().text_color(t.dim).child(icon("pin", 12)).child("Pinned")] : []),
              v_flex().flex_none().rounded(10).bg(t.background).child(v_flex().p(4).rounded(10).bg(`${spaceColor(group.space)}${TINT}`)
                .child(this.header(t, group, unfolded))
                .children(visible(group).flatMap(s => [this.session(t, s, all), ...helpersOf(s.tab, all).map(helper => helperRow(t, s.tab, helper)),
                  ...forksOf(s.tab).map(fork => forkRow(t, s.space, fork, { program: (stoppedAs(s.tab) ?? leadOf(s.tab, all))?.program, hovered: this.hovered === `fork-${fork.short}`, onHover: this.hover(`fork-${fork.short}`) }))]))
                .when(unfolded, el => el.children(group.spaces.flatMap(id => spaces().filter(s => s.id === id)).flatMap(space => phoneSessionsOf(space)
                  .map(session => phoneRow(t, space, session, { hovered: this.hovered === `phone-${session.id}`, onHover: this.hover(`phone-${session.id}`) })))))),
              div().h(8).flex_none(),
              ...(last ? [div().h(1).mx(8).mt(4).mb(12).flex_none().bg(t.border)] : [])];
          })])))
      .when(snoozed.length > 0, el => el.child(v_flex().flex_none().max_h("30%").px(8).py(4).border_t(1).border_color(t.border)
        .child(h_flex().id("snoozed-toggle").h(28).px(6).gap(6).flex_none().items_center().rounded(7).text_size(12).text_color(t.muted)
          .hover(s => s.bg(t.hover)).cursor_pointer().on_click((_e, cx) => { this.snoozedOpen = !this.snoozedOpen; cx.notify(); })
          .child(icon(this.snoozedOpen ? "chevron-down" : "chevron-right", 12)).child("Snoozed")
          .child(div().text_color(t.dim).child(String(snoozed.length))).child(div().flex_1())
          .when(snoozed.some(s => s.tab.status === "blocked"), el => el.child(mark("blocked", t))))
        .when(this.snoozedOpen, el => el.child(v_flex().id("snoozed-list").min_h(0).overflow_y_scrollbar().mode("hover")
          .children(snoozed.map(s => this.session(t, s, all, "snoozed")))))))
      .when(settled.length > 0, el => el.child(v_flex().flex_none().max_h("40%").px(8).py(4).border_t(1).border_color(t.border)
        .child(h_flex().id("settled-toggle").h(28).px(6).gap(6).flex_none().items_center().rounded(7).text_size(12).text_color(t.muted)
          .hover(s => s.bg(t.hover)).cursor_pointer().on_click((_e, cx) => { this.settledOpen = !this.settledOpen; cx.notify(); })
          .child(icon(this.settledOpen ? "chevron-down" : "chevron-right", 12)).child("Settled")
          .child(div().text_color(t.dim).child(String(settled.length))).child(div().flex_1())
          .child(this.closeButtons(t, settled.map(({ tab }) => tab.id))))
        .when(this.settledOpen, el => el.child(v_flex().id("settled-list").min_h(0).overflow_y_scrollbar().mode("hover")
          .children(settled.map(s => this.session(t, s, all, "settled")))))));
  }

  /** Stands in for the tab row: what is on screen, and the side panels. */
  top(t) {
    const root = layout(), w = window();
    const sidebar = findNode(root, "sidebar");
    const margin = findNode(root, "sheet-left-margin");
    if (margin && !checking() && Boolean(margin.hidden) === Boolean(sidebar?.hidden))
      run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: margin.id });
    const lights = sidebar?.hidden && w?.platform === "macos" && !w.fullscreen ? 76 / settings().zoom : 12;
    const space = spaces().find(s => s.active);
    const tab = space?.tabs.find(tab => tab.active);
    const toggle = (id, label, path, on, action) => h_flex().id(`panel-${id}`).h(28).px(9).gap(6).flex_none().items_center().rounded(7)
      .text_size(12.5).cursor_pointer().text_color(on ? t.foreground : t.muted).when(on, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .tooltip(shortcutTip(id, label)).on_mouse_down("left", stop).on_click(action).child(svg(path).size(14)).child(label);
    const session = tab && !isPage(tab);
    const panelButton = (id, label, path) => toggle(id, label, path, panelShown(id), () => togglePanel(id));
    return h_flex().id("corral-top").size_full().pl(lights).pr(12).gap(8).items_center()
      .when(Boolean(sidebar?.hidden), el => el.child(button(t, "sidebar-show", "sidebar", "Show sidebar", () => run("layout.show", { id: "sidebar" }))))
      .child(h_flex().flex_1().min_w(0).gap(7).items_center().text_size(13)
        .when(Boolean(space), el => el.child(div().flex_none().max_w(200).truncate().text_color(t.dim).child(spaceName(space))))
        .when(Boolean(session), el => el.child(div().flex_none().text_color(t.dim).child("/"))
          .child(div().min_w(0).truncate().font_medium().child(sessionName(tab, leadOf(tab, panes()))))))
      .when(Boolean(session), el => el.child(toggle("terminal", "Terminal", "mods/workspace-chrome/terminal.svg", sideTerminal(tab).shown, () => toggleTerminal(tab, space)))
        .when(!space.machine && sideTerminal(tab).shown, el => el.child(h_flex().id("terminal-private").size(26).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
          .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop)
          .tooltip(isPrivate(tab) ? "Private: Claude isn't told what you run here" : "Claude can see what you run here. Click to make it private")
          .on_click(() => { setPrivate(tab, !isPrivate(tab)).catch(e => notify({ title: "Couldn't change that", body: String(e), level: "error" })); })
          .child(svg(`mods/corral/${isPrivate(tab) ? "eye-off" : "eye"}.svg`).size(14)))))
      .child(panelButton("files", "Files", "mods/files/file.svg"))
      .child(panelButton("changes", "Changes", "mods/changes/changes.svg"))
      .when(Boolean(session) && !space.machine, el => el.child(toggle("browser", "Browser", "mods/corral/globe.svg", false, () => { showBrowser(tab, space); })));
  }

  items() {
    const { tab: id, space: spaceId, models, agent, snooze: ids, machines: choosing, manager } = props();
    if (choosing) return [
      ["Space on this computer", "monitor", () => addSpace(null)],
      ...otherMachines().map(({ name }) => [`Space on ${name}`, "server", () => addSpace(name)]),
      ["Add a machine", "plus", () => run("mod.open", { name: "machine-add" })],
    ];
    if (manager) {
      const space = spaces().find(s => s.id === manager);
      return space ? [
        ["Start fresh", "square-pen", () => startFresh(space).catch(managerFailed)],
        ["Settings", "settings", () => openSettings(space)],
        ["Turn off for this space", "x", () => turnOff(space)],
      ] : [];
    }
    if (ids) return [...waitsFor(ids), ...snoozeTimes()].map(([label, until]) => [label, "clock", () => snooze(ids, until)]);
    if (id) {
      const tab = spaces().flatMap(s => s.tabs).find(tab => tab.id === id);
      return tab ? [
        ["Rename", "square-pen", () => run("tab.rename", { id })],
        ...(tab.settled ? [["Bring back", "archive", () => run("tab.unsettle", { id })]] : props().picking ? [] : [
          snoozedUntil(tab) ? ["End snooze", "clock", () => wake([id])] : ["Snooze", "clock", () => snoozeMenu([id])],
          ["Settle", "archive", () => settle(id)],
          ...(isFinished(tab) && hasOwnTree(tab) ? [["Settle, remove worktree", "archive", () => finish(id)]] : [])]),
        ["Close", "x", () => close(id)],
      ] : [];
    }
    const space = spaces().find(s => s.id === spaceId);
    if (!space) return [];
    if (models) {
      const { [agent]: chosen, ...others } = defaultsOf(space).models;
      const pick = model => () => setDefaults(space, { models: { ...others, [agent]: model } });
      return [["Default", chosen ? null : "check", pick(null)], ...models.map(m => [m.name, m.id === chosen?.id ? "check" : null, pick(m)])];
    }
    const under = props().under ?? [space.id], idle = idleIn(under);
    return [
      ...this.agents.slice(0, 5).map(a => [`New ${a.name} session`, "plus", () => newSession(space, a)]),
      ["New terminal", "terminal", () => newSession(space, null)],
      ...(space.machine ? [] : [["Change folder", "folder", () => pickSpaceFolder(space)]]),
      ["Settings", "settings", () => openSettings(space)],
      ...(hasManager(space) ? [
        ["Start manager fresh", "square-pen", () => startFresh(space).catch(managerFailed)],
        ["Turn off manager", "x", () => turnOff(space)],
      ] : []),
      ["Rename", "square-pen", () => run("space.rename", { id: space.id })],
      isPinned(space) ? ["Unpin", "pin-off", () => setPinned(space, false)] : ["Pin to top", "pin", () => setPinned(space, true)],
      ...(idle.length ? [[`Settle ${idle.length} idle session${idle.length === 1 ? "" : "s"}`, "archive", () => {
        const still = idleIn(under);
        settle(...idle.filter(id => still.includes(id)));
      }]] : []),
      ["Close space", "x", () => run("space.close", { id: space.id })],
    ];
  }

  choose(item) {
    closeOverlay(props().overlay);
    if (item) later(item[2]);
  }

  menu(t) {
    const items = this.items();
    return v_flex().id("corral-menu").track_focus(this.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (e.key === "enter") this.choose(items[this.at]);
        else if (e.key === "down" || e.key === "up") this.at = (this.at + (e.key === "down" ? 1 : items.length - 1)) % items.length;
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(items.map((item, i) => h_flex().id(`item-${i}`).h(31).px(8).gap(9).flex_none().rounded(7).items_center().text_color(t.foreground)
        .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer().on_click(() => this.choose(item))
        .child(item[1] ? icon(item[1], 14).text_color(t.muted) : div().size(14).flex_none()).child(div().flex_1().min_w(0).truncate().child(item[0]))));
  }

  render() {
    const t = theme();
    try { return this.draw(t); }
    catch (e) {
      // Herdr would go on showing the last good frame without a word.
      if (checking()) throw e;
      console.log(`corral: ${this.part}: ${e}\n${e.stack}`);
      return div().size_full().p(12).bg(t.background).text_size(12).text_color(t.blocked).child(`Couldn't draw this: ${e.message ?? e}`);
    }
  }

  draw(t) {
    if (this.part === "menu") return this.menu(t);
    if (this.page) return this.page.render(t);
    return this.part === "top" ? this.top(t) : this.list(t);
  }
}
