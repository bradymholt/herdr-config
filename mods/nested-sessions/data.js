import { stoppedAs } from "./stop.js";
import { appHome, exec, home, knownAgents, notify, panes, pickFolder, readTextFile, run, setShared, shared, spaces, terminals } from "herdr";

const waiting = globalThis[Symbol.for("nested-sessions.later")] ??= [];

/** Does something once a menu or window has closed. Closing one cancels what it has started, so the top bar does it instead. */
export function later(action) {
  waiting.push(action);
  run("nested-sessions.later");
}

/** Does what `later` was given. */
export function doWaiting() {
  for (const action of waiting.splice(0))
    Promise.resolve().then(action).catch(e => notify({ title: "That didn't work", body: String(e.message ?? e), level: "error" }));
}

const FOLDERS = "nested-sessions.folders";

const DEFAULT = "nested-sessions.default";

/** Stands in for the Default space while nothing is open in it: Herdr closes a space with its last tab. */
export const NO_DEFAULT = { id: "default", name: "Default", named: true, machine: null, active: false, tabs: [] };

/** The space for sessions not tied to a repository. A new one goes by its name until its id is recorded. */
export const isDefault = space => space === NO_DEFAULT || space.id === shared(DEFAULT)
  || (!space.machine && space.named && space.name === "Default" && !spaces().some(s => s.id === shared(DEFAULT)));

/** Records a new Default space and puts it first. */
export function adoptDefault() {
  const space = spaces().find(isDefault);
  if (!space || space.id === shared(DEFAULT)) return;
  setShared(DEFAULT, space.id);
  run("space.move", { id: space.id, index: 1 });
}

// Its settings outlive the space, which gets a new id each time it opens.
const keyOf = space => isDefault(space) ? NO_DEFAULT.id : space.id;

export const folderOf = space => shared(FOLDERS)?.[keyOf(space)] ?? (isDefault(space) ? home() : null);
export const setFolder = (space, folder) => setShared(FOLDERS, { ...shared(FOLDERS), [keyOf(space)]: folder });
export const tilde = path => path === home() ? "~" : path?.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path;

/** Herdr names an unnamed space after where its first session is, which can be a worktree. */
export const spaceName = space => space.named ? space.name : folderOf(space)?.split("/").filter(Boolean).pop() ?? space.name;

/** A tab that shows the space's own page instead of a session. */
export const isPage = tab => {
  const mine = panes().filter(p => p.tab === tab.id);
  return mine.length > 0 && mine.every(p => p.mod === "nested-sessions");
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

const DEFAULTS = "nested-sessions.defaults";
const CLAUDE = { key: "claude", name: "Claude Code", run: ["claude"] };
// Herdr lists these too. Antigravity's CLI replaced Gemini's.
const NOT_OFFERED = ["gemini", "amp"];

/**
 * A space's settings: the { agent, worktree } its + starts, each agent's model ({ [agent.key]: { id, name } }),
 * and the hours after which a quiet session settles and a settled one closes (0: never),
 * and whether that also removes its worktree when nothing in it is unsaved.
 */
export const defaultsOf = space => {
  const saved = { agent: CLAUDE, worktree: false, models: {}, settleAfter: 0, closeAfter: 168, removeTrees: true, ...shared(DEFAULTS)?.[keyOf(space)] };
  return NOT_OFFERED.includes(saved.agent.key) ? { ...saved, agent: CLAUDE } : saved;
};
export const setDefaults = (space, change) =>
  setShared(DEFAULTS, { ...shared(DEFAULTS), [keyOf(space)]: { ...defaultsOf(space), ...change } });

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

/**
 * Starts a session in the space's own folder, asking for the folder when it has none.
 * `agent` is the space's default unless given; null is a plain terminal.
 */
export async function newSession(space, agent = defaultsOf(space).agent) {
  let folder = folderOf(space) ?? (await checkout(cwdOf(space), space.machine).catch(() => null))?.top ?? cwdOf(space);
  if (!folder && !space.machine) folder = await pickFolder({ prompt: "Use for this space" });
  if (!folder && !space.machine) return;
  if (folder && !folderOf(space)) setFolder(space, folder);
  folder ??= cwdOf(space);
  let argv = agent ? commandOf(space, agent) : undefined;
  const repo = agent && defaultsOf(space).worktree && await checkout(folder, space.machine).catch(() => null);
  if (repo && agent.key === "claude") argv = [...argv, "--worktree"];
  else if (repo) {
    try { folder = await addWorktree(repo, space.machine); }
    catch (e) { return notify({ title: "Couldn't make a worktree", body: e.message, level: "error" }); }
  }
  if (space === NO_DEFAULT) run("space.new", { name: space.name, folder, machine: "", ...(argv && { argv }) });
  else run("tab.new", { space: space.id, folder, ...(argv && { argv }) });
}

export const newDefaultSession = () => newSession(spaces().find(isDefault) ?? NO_DEFAULT);

export async function newSpace() {
  const folder = await pickFolder({ prompt: "Add space" });
  if (folder) openSpace(folder, null);
}

/** Shows the space for a folder on a machine (null: this computer), adding it if there is none. */
export function openSpace(folder, machine) {
  const existing = spaces().find(s => s.machine === machine && (folderOf(s) ?? (machine && cwdOf(s))) === folder);
  if (existing) run("space.select", { id: existing.id });
  else if (!machine && folder === folderOf(NO_DEFAULT)) newDefaultSession();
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

export function openPage(space) {
  const page = space.tabs.find(tab => isPage(tab));
  if (page) run("tab.select", { id: page.id });
  else run("tab.new", { space: space.id, name: "Overview", mod: "nested-sessions", props: { part: "page", space: space.id } });
}
