import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, exec, openOverlay, panes, props, run, setShared, shared, spaces } from "herdr";
import { closeTab } from "./closing.js";
import { commandOf, cwdOf, defaultsOf, folderOf, installedAgents, isPage, later, leadOf, newSession, pickSpaceFolder, spaceName, sessionName, setDefaults, tilde } from "./data.js";
import { hasManager, isManager, MANAGER } from "./manager.js";
import { snoozedUntil } from "./snooze.js";
import { stoppedAs } from "./stop.js";
import { icon, mark, programIcon, WORDS } from "./parts.js";
import { hasModels, modelsOf } from "./models.js";
import { foregroundPid, inspect, inspectAll, listWorktrees, removeWorktree, worktreeOf } from "./worktrees.js";

const MAX_WIDTH = 1120;
const SETTINGS_WIDTH = 290;
const SETTLE_AFTER = [[0, "Never"], [4, "4 hours"], [24, "1 day"], [72, "3 days"], [168, "1 week"]];
const CLOSE_AFTER = [[0, "Never"], [24, "1 day"], [72, "3 days"], [168, "1 week"], [720, "30 days"]];
const REMOVED = "corral.removed";

function ago(time) {
  const days = Math.floor((Date.now() - time) / 86_400_000);
  if (days < 1) return "today";
  if (days < 14) return days === 1 ? "yesterday" : `${days} days ago`;
  return days < 60 ? `${Math.floor(days / 7)} weeks ago` : `${Math.floor(days / 30)} months ago`;
}

/** Sessions with what is needed to tell which worktree each one is in. */
export async function describe(sessions) {
  const all = panes();
  return Promise.all(sessions.map(async ({ tab }) => {
    const lead = leadOf(tab, all);
    return { tab: tab.id, name: sessionName(tab, lead), cwd: stoppedAs(tab)?.cwd ?? lead?.cwd, pid: lead?.terminal ? await foregroundPid(lead.terminal) : "" };
  }));
}

export const everySession = machine => spaces().filter(s => s.machine === machine)
  .flatMap(space => space.tabs.filter(tab => !isPage(tab)).map(tab => ({ tab, space })));

const action = (t, id, label, onClick, color) => h_flex().id(id).h(28).px(11).flex_none().items_center().rounded(7).text_size(12.5)
  .bg(color ?? t.hover).text_color(color ? t.background : t.foreground).cursor_pointer().hover(s => s.opacity(0.85)).on_click(onClick).child(label);

/** Closes the window the page is in, when it is in one. */
const leave = () => { if (props().overlay) closeOverlay(props().overlay); };

/** A space's settings, sessions and worktrees: in a window, or in a tab when the space has no other. */
export class SpacePage {
  constructor(cx) {
    this.id = props().space;
    this.trees = null;
    this.found = {};
    this.picked = new Set();
    this.errors = {};
    this.places = {};
    this.agents = [];
    cx.spawn(async cx => {
      this.agents = await installedAgents(this.space()?.machine);
      cx.notify();
    });
    this.load(cx);
    cx.timer.every(1000, cx => {
      const shown = this.shown();
      const pane = shown && !props().overlay && panes().find(p => p.mod === "corral" && p.focused);
      if (pane && !pane.name) run("pane.rename", { pane: pane.pane, name: "Overview" });
      const removed = shared(REMOVED);
      if (this.removing?.size) cx.notify();
      if (shown && !this.loading && (!this.wasShown || removed !== this.removed || (folderOf(this.space()) ?? this.folder) !== this.folder)) {
        this.removed = removed;
        this.load(cx);
      }
      this.wasShown = shown;
    });
    this.wasShown = true;
    this.removed = shared(REMOVED);
  }

  space() { return spaces().find(s => s.id === this.id); }

  shown() { return Boolean(props().overlay || (this.space()?.active && this.space().tabs.find(tab => tab.active && isPage(tab)))); }

  load(cx) {
    const space = this.space();
    if (!space || this.loading) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        this.folder = folderOf(space) ?? cwdOf(space);
        this.trees = this.folder ? await listWorktrees(this.folder, space.machine) : null;
        cx.notify();
        if (!this.trees) return;
        const sessions = await describe(everySession(space.machine));
        this.places = Object.fromEntries(sessions.map(s => [s.tab, worktreeOf(s, this.trees)?.path ?? null]));
        const paths = new Set(this.trees.map(tree => tree.path));
        for (const path of this.picked) if (!paths.has(path)) this.picked.delete(path);
        await inspectAll(this.trees.slice(1), space.machine, sessions, (tree, found) => {
          this.found[tree.path] = found;
          if (found.blocked && !found.force) this.picked.delete(tree.path);
          cx.notify();
        });
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  remove(cx) {
    const space = this.space();
    const chosen = this.trees.filter(tree => this.picked.has(tree.path));
    const accepted = Object.fromEntries(chosen.map(tree => [tree.path, this.found[tree.path]?.blocked]));
    this.confirming = false;
    this.removing = new Set(chosen.map(tree => tree.path));
    this.errors = {};
    cx.notify();
    // Closing the window would cancel it halfway.
    later(async () => {
      const sessions = await describe(everySession(space.machine));
      for (const tree of chosen) {
        const error = await removeWorktree(tree, this.trees[0].path, space.machine, sessions, accepted[tree.path] ?? null).catch(e => String(e.message ?? e));
        if (error) this.errors[tree.path] = error;
        else this.trees = this.trees.filter(other => other !== tree);
        this.picked.delete(tree.path);
        this.removing.delete(tree.path);
      }
      setShared(REMOVED, Date.now());
    });
  }

  heading(t, title, count, ...rest) {
    return h_flex().h(36).px(10).gap(8).flex_none().items_center().child(div().text_size(13).font_semibold().child(title))
      .when(count > 0, el => el.child(div().text_size(12).text_color(t.dim).child(String(count)))).child(div().flex_1()).children(rest);
  }

  session(t, { tab, space }, all) {
    const lead = leadOf(tab, all);
    const place = this.places[tab.id] ?? null;
    const status = WORDS[tab.status] ?? (tab.settled ? "Settled" : snoozedUntil(tab) ? "Snoozed" : null);
    return h_flex().id(`page-session-${tab.id}`).h(36).px(10).gap(10).flex_none().items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
      .on_click(() => { leave(); run("tab.select", { id: tab.id }); })
      .child(programIcon(stoppedAs(tab)?.program ?? lead?.program, t))
      .child(div().flex_1().min_w(0).truncate().text_color(tab.settled ? t.muted : t.foreground).child(sessionName(tab, lead)))
      .when(Boolean(place), el => el.child(h_flex().flex_none().gap(5).items_center().text_size(12).text_color(t.dim)
        .child(icon("branch", 12)).child(div().max_w(220).truncate().child(place?.split("/").pop() ?? ""))))
      .when(Boolean(status), el => el.child(div().flex_none().text_size(12).text_color(t[tab.status] && WORDS[tab.status] ? t[tab.status] : t.dim).child(status)))
      .when(Boolean(WORDS[tab.status]), el => el.child(mark(tab.status, t)));
  }

  worktree(t, tree) {
    const found = this.found[tree.path];
    const removing = this.removing?.has(tree.path);
    const safe = found && !found.blocked && !removing;
    const free = safe || (found?.force && !removing);
    const on = this.picked.has(tree.path);
    const error = this.errors[tree.path];
    const state = removing ? "Removing…" : error ?? (found ? found.blocked ?? found.note ?? "Safe to remove" : "Checking…");
    return h_flex().id(`tree-${tree.path}`).min_h(44).py(5).px(10).gap(11).flex_none().items_center().rounded(7)
      .when(Boolean(free), el => el.cursor_pointer().on_click((_e, cx) => {
        if (!this.picked.delete(tree.path)) this.picked.add(tree.path);
        this.confirming = false;
        cx.notify();
      }))
      .hover(s => s.bg(t.hover))
      .on_hover((over, cx) => {
        if (over) this.hovered = tree.path;
        else if (this.hovered === tree.path) this.hovered = null;
        cx.notify();
      })
      .child(h_flex().size(15).flex_none().items_center().justify_center().rounded(4).border(1).border_color(on ? t.accent : free ? t.input : t.border)
        .when(on, el => el.bg(t.accent).text_color(t.background).child(icon("check", 11))))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().tooltip(tree.path).text_color(free ? t.foreground : t.muted).child(tree.name))
        .child(div().truncate().text_size(11.5).text_color(t.dim).child(tree.branch ?? "No branch")))
      .when(this.hovered === tree.path && !tree.gone && !removing, el => el.child(action(t, `start-${tree.path}`, "New session here", (_e, cx) => {
        cx.stop_propagation();
        run("tab.new", { space: this.id, folder: tree.path, argv: commandOf(this.space()) });
        leave();
      })))
      .child(v_flex().flex_none().max_w(260).items_end()
        .child(div().max_w(260).truncate().tooltip(state).text_size(12).text_color(error ? t.blocked : safe ? t.ansi2 : free ? t.ansi3 : t.muted).child(state))
        .when(Boolean(found?.used), el => el.child(div().text_size(11.5).text_color(t.dim).child(`Used ${ago(found?.used)}`))));
  }

  worktreeSection(t) {
    const trees = this.trees?.slice(1) ?? [];
    const free = trees.filter(tree => this.found[tree.path] && !this.found[tree.path].blocked);
    const removable = trees.filter(tree => !this.removing?.has(tree.path) && (free.includes(tree) || this.found[tree.path]?.force));
    const n = this.picked.size;
    const risky = trees.filter(tree => this.picked.has(tree.path) && this.found[tree.path]?.blocked);
    const redraw = change => (_e, cx) => { change(); cx.notify(); };
    const refresh = action(t, "trees-refresh", this.loading ? "Checking…" : "Check again", (_e, cx) => this.load(cx));
    return [
      this.heading(t, "Worktrees", trees.length,
        ...(this.confirming || n ? [] : [refresh]),
        ...(free.length > 1 && !this.confirming && free.some(tree => !this.picked.has(tree.path))
          ? [action(t, "trees-all", `Select all ${free.length} safe`, redraw(() => { for (const tree of free) this.picked.add(tree.path); }))] : []),
        ...(removable.length > Math.max(free.length, 1) && !this.confirming && removable.some(tree => !this.picked.has(tree.path))
          ? [action(t, "trees-every", `Select all ${removable.length}`, redraw(() => { for (const tree of removable) this.picked.add(tree.path); }))] : []),
        ...(n && !this.confirming ? [action(t, "trees-clear", "Clear", redraw(() => this.picked.clear())),
          action(t, "trees-remove", `Remove ${n}`, redraw(() => { this.confirming = true; }), t.foreground)] : [])),
      ...(this.confirming ? [h_flex().mx(10).mb(8).p(12).gap(10).flex_none().items_center().rounded(8).bg(t.raised)
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().child(`Remove ${n} worktree${n === 1 ? "" : "s"}?`))
          .child(div().text_size(12).text_color(t.muted).child(risky.length
            ? "Branches stay. Files Git ignores, such as .env, are deleted for good, and so is this unsaved work:"
            : "Branches and commits stay. Files Git ignores, such as .env, are deleted for good."))
          .when(risky.length > 0, el => el.child(v_flex().max_h(180).child(v_flex().id("confirm-risky").min_h(0).overflow_y_scrollbar().mode("hover").children(risky.map(tree => h_flex().flex_none().gap(8).text_size(12).child(div().min_w(0).truncate().child(tree.name))
            .child(div().flex_none().text_color(t.blocked).child(this.found[tree.path].blocked))))))))
        .child(action(t, "confirm-no", "Cancel", redraw(() => { this.confirming = false; })))
        .child(action(t, "confirm-yes", risky.length ? "Delete anyway" : "Remove", (_e, cx) => this.remove(cx), t.blocked))] : []),
      ...(trees.length ? trees.map(tree => this.worktree(t, tree))
        : [div().px(10).text_color(t.dim).child(this.loading ? "Looking…" : this.trees ? "None" : "This folder isn't a Git repository")]),
    ];
  }

  async chooseModel(agent) {
    const models = await modelsOf(agent, this.space()?.machine);
    openOverlay({ mod: "corral", kind: "popup", width: 230, height: Math.min(10 + 31 * (models.length + 1), 420),
      props: { part: "menu", space: this.id, agent: agent.key, models } });
  }

  settings(t, space) {
    const { agent, worktree, models, settleAfter, closeAfter, removeTrees } = defaultsOf(space);
    const agents = this.agents.some(a => a.key === agent.key) ? this.agents : [agent, ...this.agents];
    const title = (name, note) => v_flex().gap(1).child(div().font_medium().child(name)).child(div().text_size(11.5).text_color(t.dim).child(note));
    const choice = (id, label, on, choose) => h_flex().id(id).h(26).px(9).flex_none().items_center().rounded(6).border(1).cursor_pointer().text_size(12.5)
      .border_color(on ? t.accent : t.border).text_color(on ? t.foreground : t.muted).hover(s => s.bg(t.hover)).on_click(choose).child(label);
    const model = a => h_flex().id(`model-${a.key}`).h(24).max_w(130).px(7).gap(4).items_center().rounded(6).text_size(12).text_color(t.muted)
      .hover(s => s.bg(t.selected).text_color(t.foreground)).tooltip(`Model for ${a === MANAGER ? "the manager" : a.name}`).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.chooseModel(a); })
      .child(div().min_w(0).truncate().child(models[a.key]?.name ?? "Default")).child(icon("chevron-down", 11));
    const agentRow = a => {
      const on = a.key === agent.key;
      return h_flex().id(`agent-${a.key}`).h(32).pl(8).pr(4).gap(9).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click(() => setDefaults(space, { agent: { key: a.key, name: a.name, run: a.run } }))
        .child(h_flex().size(14).flex_none().items_center().justify_center().rounded(7).border(1).border_color(on ? t.accent : t.input)
          .when(on, el => el.child(div().size(6).rounded(3).bg(t.accent))))
        .child(div().flex_1().min_w(0).truncate().text_color(on ? t.foreground : t.muted).child(a.name))
        .when(hasModels(a), el => el.child(model(a)));
    };
    return v_flex().w(SETTINGS_WIDTH).flex_none().p(14).gap(18).rounded(10).border(1).border_color(t.border)
      .when(!space.machine, el => el.child(v_flex().gap(8).child(title("Folder", "Where new sessions start"))
        .child(h_flex().id("space-folder").h(30).px(9).gap(8).items_center().rounded(6).border(1).border_color(t.border).cursor_pointer()
          .text_size(12.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Change folder").on_click(() => pickSpaceFolder(space))
          .child(icon("folder", 13)).child(div().flex_1().min_w(0).truncate().child(tilde(folderOf(space) ?? this.folder) ?? "Choose a folder")))))
      .when(!space.machine, el => el.child(v_flex().gap(8).child(title("Manager", "One chat that hands out the work and follows it"))
        .child(h_flex().gap(6).child(choice("manager-off", "Off", !hasManager(space), () => setDefaults(space, { manager: false })))
          .child(choice("manager-on", "On", hasManager(space), () => setDefaults(space, { manager: true })))
          .child(div().flex_1()).when(hasManager(space), el => el.child(model(MANAGER))))
        .when(hasManager(space), el => el.child(div().text_size(11.5).text_color(t.dim).child("A new model applies once it starts fresh")))))
      .child(v_flex().gap(8).child(title("New sessions", space.machine ? "The agent and model that + starts" : "The agent and model that + and the manager start")).child(v_flex().mx(-6).children(agents.map(agentRow))))
      .when(Boolean(this.trees), el => el.child(v_flex().gap(8).child(title("Own worktree", "Start each in a separate copy and branch"))
        .child(h_flex().gap(6).child(choice("worktree-off", "Off", !worktree, () => setDefaults(space, { worktree: false })))
          .child(choice("worktree-on", "On", worktree, () => setDefaults(space, { worktree: true }))))))
      .child(v_flex().gap(8).child(title("Auto-settle", "Stop and settle idle sessions after"))
        .child(h_flex().flex_wrap().gap(6).children(SETTLE_AFTER.map(([hours, label]) =>
          choice(`settle-${hours}`, label, hours === settleAfter, () => setDefaults(space, { settleAfter: hours }))))))
      .child(v_flex().gap(8).child(title("Auto-close", "Close settled sessions after"))
        .child(h_flex().flex_wrap().gap(6).children(CLOSE_AFTER.map(([hours, label]) =>
          choice(`close-${hours}`, label, hours === closeAfter, () => setDefaults(space, { closeAfter: hours }))))))
      .when(Boolean(this.trees), el => el.child(v_flex().gap(8).child(title("Auto-remove worktrees", "With Auto-close, if nothing is unsaved"))
        .child(h_flex().gap(6).child(choice("trees-keep", "Off", !removeTrees, () => setDefaults(space, { removeTrees: false })))
          .child(choice("trees-remove", "On", removeTrees, () => setDefaults(space, { removeTrees: true }))))));
  }

  render(t) {
    const space = this.space();
    if (!space) return div().size_full().bg(t.background);
    const all = panes();
    const paths = new Set(this.trees?.map(tree => tree.path));
    const sessions = everySession(space.machine).filter(s => s.space.id === this.id || paths.has(folderOf(s.space))).filter(s => !isManager(s.tab))
      .sort((a, b) => Number(a.tab.settled) - Number(b.tab.settled));
    const branch = this.trees?.[0]?.branch;
    return v_flex().id("space-page").size_full().bg(t.background).overflow_y_scrollbar().mode("hover").items_center().text_size(13).text_color(t.foreground)
      .child(v_flex().w_full().max_w(MAX_WIDTH).flex_none().px(24).pt(26).pb(40).gap(22)
        .child(h_flex().gap(12).items_center()
          .child(v_flex().flex_1().min_w(0).gap(3)
            .child(div().truncate().text_size(20).font_semibold().child(spaceName(space)))
            .child(div().truncate().text_size(12.5).text_color(t.muted).child([tilde(this.folder) ?? "No folder chosen yet", branch, space.machine].filter(Boolean).join(" · "))))
          .child(action(t, "page-new", "New session", () => { later(() => newSession(space)); leave(); }, t.foreground)))
        .child(h_flex().w_full().flex_wrap().items_start().gap(24)
          .child(this.settings(t, space))
          .child(v_flex().flex_1().min_w(380).gap(22)
            .child(v_flex().child(this.heading(t, "Sessions", sessions.length))
              .children(sessions.length ? sessions.map(s => this.session(t, s, all)) : [div().px(10).text_color(t.dim).child("None right now")]))
            .child(v_flex().children(this.worktreeSection(t))))));
  }
}

/** Removes a closed session's worktree. Its programs take a moment to end, and it stays in use until they have. Returns what went wrong, or null. */
export async function removeOnceFree(path, main, machine) {
  let error = null;
  for (let tries = 0; tries < 12; tries++) {
    await exec("sleep", ["0.7"]);
    const now = (await listWorktrees(main, machine))?.find(other => other.path === path);
    if (!now) return null;
    error = await removeWorktree(now, main, machine, []);
    if (!error || !error.startsWith("In use")) break;
  }
  setShared(REMOVED, Date.now());
  return error;
}

/** Asked when a session with its own worktree is closed. */
export class CloseDialog {
  constructor(cx) {
    const { tab, tree, main, machine } = props();
    this.focus = cx.focus_handle();
    this.focus.focus();
    cx.spawn(async cx => {
      const others = (await describe(everySession(machine))).filter(s => s.tab !== tab);
      const shared = others.find(s => worktreeOf(s, [null, tree]));
      // What the session itself is running there ends with it.
      this.found = shared ? { blocked: `In use by ${shared.name}` } : await inspect({ ...tree, lock: null }, machine, [], []);
      cx.notify();
    });
  }

  close(remove, cx) {
    const { tab, tree, main, machine, overlay } = props();
    if (!remove) {
      closeOverlay(overlay);
      later(() => closeTab(tab, { confirmed: true }));
      return;
    }
    this.busy = true;
    cx.notify();
    closeTab(tab, { confirmed: true });
    cx.spawn(async cx => {
      this.error = await removeOnceFree(tree.path, main, machine);
      this.busy = false;
      if (this.error) cx.notify();
      else closeOverlay(overlay);
    });
  }

  render(t) {
    const { tree, name, overlay } = props();
    const cancel = () => closeOverlay(overlay);
    const blocked = this.found?.blocked;
    const detail = this.error ? `The session is closed, but its worktree stayed: ${this.error}`
      : this.busy ? "Closing it and removing its worktree…"
      : !this.found ? "Checking its worktree…"
      : blocked ? `Its worktree has to stay for now: ${blocked}.`
      : "You can remove its worktree too. The branch and commits stay. Files Git ignores, such as .env, are deleted for good.";
    return v_flex().id("close-session").track_focus(this.focus).p(18).gap(10).bg(t.popover).text_size(13).text_color(t.foreground)
      .on_key_down(e => { if (e.key === "escape") cancel(); })
      .child(div().text_size(15).font_semibold().truncate().child(`Close ${name}?`))
      .child(h_flex().gap(6).items_center().text_size(12).text_color(t.dim).child(icon("branch", 12)).child(div().min_w(0).truncate().child(tree.name)))
      .child(div().text_color(t.muted).child(detail))
      .child(h_flex().mt(6).gap(8).justify_end()
        .children(this.error ? [action(t, "close-ok", "OK", cancel, t.foreground)] : this.busy ? [] : [
          action(t, "close-cancel", "Cancel", cancel),
          action(t, "close-only", "Close only", (_e, cx) => this.close(false, cx), blocked ? t.foreground : undefined),
          ...(this.found && !blocked ? [action(t, "close-remove", "Close and remove worktree", (_e, cx) => this.close(true, cx), t.foreground)] : []),
        ]));
  }
}
