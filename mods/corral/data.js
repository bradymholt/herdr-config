import { askIn } from "./ask.js";
import { stoppedAs } from "./stop.js";
import { appHome, exec, home, knownAgents, notify, openOverlay, panes, pickFolder, readTextFile, run, setShared, shared, spaces, terminals } from "herdr";

const waiting = globalThis[Symbol.for("corral.later")] ??= [];

/** Does something once a menu or window has closed. Closing one cancels what it has started, so the top bar does it instead. */
export function later(action) {
  waiting.push(action);
  run("corral.later");
}

/** Does what `later` was given. */
export function doWaiting() {
  for (const action of waiting.splice(0))
    Promise.resolve().then(action).catch(e => notify({ title: "That didn't work", body: String(e.message ?? e), level: "error" }));
}

const FOLDERS = "corral.folders";

const PINNED = "corral.pinned";

/** The ids of the spaces kept above the rest of their machine's, the first pinned first. */
export const pinned = () => shared(PINNED) ?? [];
export const isPinned = space => pinned().includes(space.id);
export function setPinned(space, on) {
  const others = pinned().filter(id => id !== space.id);
  setShared(PINNED, on ? [...others, space.id] : others);
}

export const folderOf = space => shared(FOLDERS)?.[space.id] ?? null;
export const setFolder = (space, folder) => setShared(FOLDERS, { ...shared(FOLDERS), [space.id]: folder });
export const tilde = path => path === home() ? "~" : path?.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path;

/** Herdr names an unnamed space after where its first session is, which can be a worktree. */
export const spaceName = space => space.named ? space.name : folderOf(space)?.split("/").filter(Boolean).pop() ?? space.name;

/** A tab that shows the space's own page instead of a session. */
export const isPage = tab => {
  const mine = panes().filter(p => p.tab === tab.id);
  return mine.length > 0 && mine.every(p => p.mod === "corral");
};

export function cwdOf(space, all = panes()) {
  const tabs = new Set(space.tabs.map(tab => tab.id));
  return all.find(p => tabs.has(p.tab) && p.cwd)?.cwd || space.folder;
}

/** The checkout a folder is in, or null: { top, repo, linked }. */
export async function checkout(cwd, on) {
  const r = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd, on });
  if (r.code !== 0) return null;
  const [top, repo] = r.stdout.trim().split("\n");
  return { top, repo, linked: repo !== `${top}/.git` };
}

const DEFAULTS = "corral.defaults";
const CLAUDE = { key: "claude", name: "Claude Code", run: ["claude"] };
const MANAGER_MODEL = { id: "sonnet", name: "Sonnet" };
// Herdr lists these too. Antigravity's CLI replaced Gemini's.
const NOT_OFFERED = ["gemini", "amp"];

/**
 * A space's settings: the { agent, worktree } its + starts, each agent's model ({ [agent.key]: { id, name } }, null: the agent's own default),
 * and the hours after which a quiet session settles and a settled one closes (0: never),
 * and whether that also removes its worktree when nothing in it is unsaved.
 */
export const defaultsOf = space => {
  const saved = { agent: CLAUDE, worktree: true, models: {}, settleAfter: 0, closeAfter: 168, removeTrees: true, ...shared(DEFAULTS)?.[space.id] };
  saved.models = { manager: MANAGER_MODEL, ...saved.models };
  return NOT_OFFERED.includes(saved.agent.key) ? { ...saved, agent: CLAUDE } : saved;
};
export const setDefaults = (space, change) =>
  setShared(DEFAULTS, { ...shared(DEFAULTS), [space.id]: { ...defaultsOf(space), ...change } });

/** The agents a machine can start. */
export const installedAgents = async on =>
  (await knownAgents({ on }).catch(() => [])).filter(a => a.installed && !NOT_OFFERED.includes(a.key));

/** The command that starts an agent with the model chosen for this space. */
export const commandOf = (space, agent = defaultsOf(space).agent) => {
  const model = defaultsOf(space).models[agent.key];
  return model ? [...agent.run, "--model", model.id] : agent.run;
};

async function addWorktree({ top, repo }, on) {
  const name = `session-${Math.random().toString(36).slice(2, 10)}`;
  const base = (repo.endsWith("/.git") ? repo.slice(0, -5) : top);
  const parent = JSON.parse(await readTextFile(`${appHome()}/settings.json`) ?? "{}").worktrees?.directory ?? "~/.herdr/worktrees";
  const script = `set -e
root=$1; case $root in "~/"*) root="$HOME/\${root#??}";; esac
path="$root/$2/$3"
start=$(git rev-parse --verify --quiet origin/HEAD || git rev-parse HEAD)
git worktree add --quiet --no-track -b "$3" "$path" "$start" >&2
printf %s "$path"`;
  const r = await exec("sh", ["-c", script, "sh", parent, base.split("/").pop(), name], { cwd: base, on, timeout: 600_000 });
  if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop());
  return r.stdout;
}

/** The folder a space's sessions start in, asking for it when it has none. Null when the person cancels. */
export async function startFolder(space) {
  let folder = folderOf(space) ?? (await checkout(cwdOf(space), space.machine).catch(() => null))?.top ?? cwdOf(space);
  if (!folder && !space.machine) folder = await pickFolder({ prompt: "Use for this space" });
  if (folder && !folderOf(space)) setFolder(space, folder);
  return folder || null;
}

/**
 * Starts a session in the space's own folder.
 * `agent` is the space's default unless given; null is a plain terminal. `task` is its first message.
 */
export async function newSession(space, agent = defaultsOf(space).agent, { task, focus = true } = {}) {
  let folder = await startFolder(space);
  if (!folder && !space.machine) return;
  folder ??= cwdOf(space);
  let argv = agent ? commandOf(space, agent) : undefined;
  const repo = agent && defaultsOf(space).worktree && await checkout(folder, space.machine).catch(() => null);
  if (repo && agent.key === "claude") argv = [...argv, "--worktree", ...(task ? ["--"] : [])]; // Without "--", the task would be taken as the worktree's name.
  else if (repo) {
    try { folder = await addWorktree(repo, space.machine); }
    catch (e) { return notify({ title: "Couldn't make a worktree", body: e.message, level: "error" }); }
  }
  run("tab.new", { space: space.id, folder, focus, ...(argv && { argv }), ...(task && { task }) });
}

export async function newSpace() {
  const folder = await pickFolder({ prompt: "Add space" });
  if (folder) openSpace(folder, null);
}

/** Shows the space for a folder on a machine (null: this computer), adding it if there is none. */
export function openSpace(folder, machine) {
  const existing = spaces().find(s => s.machine === machine && (folderOf(s) ?? (machine && cwdOf(s))) === folder);
  if (existing) run("space.select", { id: existing.id });
  else run("space.new", { folder, machine: machine ?? "", argv: CLAUDE.run });
}

// As in the shipped tabs: a session the person didn't name follows its agent's title.
const clean = s => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").trim();

export function leadOf(tab, all) {
  const mine = all.filter(p => p.tab === tab.id);
  return mine.find(p => p.program?.agent) ?? mine[0];
}

export function sessionName(tab, lead) {
  const program = lead?.program;
  const stopped = stoppedAs(tab);
  if (stopped) return stopped.name;
  if (tab.named && tab.name !== program?.name) return tab.name;
  const title = clean(lead?.title);
  const telling = program?.agent && title && title !== lead.terminal && !/^\W*[~/]/.test(lead.title)
    && !title.includes("@") && ![program.key, program.name.toLowerCase()].includes(title.toLowerCase());
  if (telling) return title;
  if (!program || program.shell) return "Terminal";
  const unused = program.agent && lead.status !== "working" && terminals().find(x => x.address === lead.terminal)?.turn === 0;
  return unused ? "New session" : program.name;
}

export async function pickSpaceFolder(space) {
  const folder = await pickFolder({ prompt: "Use for this space" });
  if (folder) setFolder(space, folder);
}

export const addPage = (space, focus = true) =>
  run("tab.new", { space: space.id, name: "Overview", mod: "corral", props: { part: "page", space: space.id }, focus });

/** Opens a space's page when only one tab is left, since Herdr closes a space with its last tab. One made for a worktree may go. */
export async function keepSpace(space) {
  if (space.tabs.length > 1) return;
  const at = await checkout(folderOf(space) ?? cwdOf(space), space.machine).catch(() => null);
  if (!at?.linked) addPage(space, space.active);
}

export function openPage(space) {
  const page = space.tabs.find(tab => isPage(tab));
  if (page) run("tab.select", { id: page.id });
  else addPage(space);
}

export const openSettings = space =>
  openOverlay({ mod: "corral", kind: "dialog", width: 900, height: 0.85, props: { part: "settings", space: space.id } });

const ONLY_COMMANDS = /^(\d+) (?:shell|monitor)s?(?:, \d+ (?:shell|monitor)s?)* still running$/;

/** The commands Claude left running in a session, or null when there are none or it is still working or waiting for the person. */
export function backgroundOf(tab, all) {
  const on = all.filter(p => p.tab === tab.id && p.status);
  if (!on.length || tab.status === "blocked") return null;
  const found = terminals().filter(x => on.some(p => p.terminal === x.address));
  const left = x => ONLY_COMMANDS.exec(x.report?.msg)?.[1];
  // Claude reports "working" for these after a turn, but "idle" once one is interrupted.
  if (on.some(p => p.status === "working" && !left(found.find(x => x.address === p.terminal) ?? {}))) return null;
  // Claude keeps the message from when the first one started, so its number can be too low.
  const titles = found.flatMap(x => Object.values(x.records ?? {}).filter(r => r.state === "working").map(r => r.title));
  const count = titles.length || found.reduce((sum, x) => sum + Number(left(x) ?? 0), 0);
  return count ? { count, titles } : null;
}

export const statusOf = (tab, all) => askIn(tab) ? "blocked" : tab.status === "working" && backgroundOf(tab, all) ? "idle" : tab.status;
