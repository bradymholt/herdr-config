import { appHome, exec, hc, home, notify, panes, readTextFile, run, setShared, shared, spaces, watchFolder, window } from "herdr";
import { leadOf, sessionName } from "./data.js";

// { [tab id]: { id, command, at } }: what Claude has asked the person to run.
const ASKS = "nested-sessions.asks";
// { [tab id]: true }: terminals Claude is kept out of.
const PRIVATE = "nested-sessions.private";
const STATE = `${home()}/.local/state/herdr-share`;

export const askIn = tab => shared(ASKS)?.[tab.id] ?? null;
export const isPrivate = tab => Boolean(shared(PRIVATE)?.[tab.id]);

async function script(...args) {
  const r = await exec("python3", [`${appHome()}/mods/nested-sessions/share.py`, ...args]);
  if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop());
  return r.stdout;
}

export async function setPrivate(tab, on) {
  await script("private", tab.id, on ? "on" : "off");
  const { [tab.id]: _was, ...others } = shared(PRIVATE) ?? {};
  setShared(PRIVATE, on ? { ...others, [tab.id]: true } : others);
}

/** The shell for a terminal beside a session: the person's own, which also records what is run for share.py. */
export const shellFor = tab => ["/usr/bin/env", `ZDOTDIR=${appHome()}/mods/nested-sessions/zsh`, `HERDR_SHARE_DIR=${STATE}/commands/${tab.id}`, "/bin/zsh", "-li"];

/** Whether a terminal records its commands and is at its prompt. */
async function isFree(tab, terminal) {
  const log = await readTextFile(`${STATE}/commands/${tab.id}/${terminal}.log`).catch(() => null);
  return Boolean(log) && !log.trimEnd().split("\n").pop().startsWith("start ");
}

async function freeTerminal(cx, tab, { open, folder }) {
  const beside = () => panes().filter(p => p.tab === tab.id && p.terminal && !p.program?.agent);
  const before = beside();
  for (const pane of before) if (await isFree(tab, pane.terminal)) return { pane, fresh: false };
  open(before.at(-1), folder);
  for (let tries = 0; tries < 50; tries++) {
    await cx.sleep(200);
    const pane = beside().find(p => !before.some(old => old.pane === p.pane));
    if (pane && await isFree(tab, pane.terminal)) return { pane, fresh: true };
  }
  throw new Error("The terminal didn't start");
}

// Shared with the nested-toast mod: when each request was last on screen, and the answers clicked.
const asking = globalThis[Symbol.for("nested-sessions.asks")] ??= { shown: new Map(), answers: [] };

/** Posts Claude's requests to run a command as notifications, and carries out the answers. */
export class Asks {
  /** `open(beside, folder)` starts a terminal in the shown session, `folderFor(tab, space)` says where, `reveal(tab, pane)` shows one. */
  constructor(cx, actions) {
    this.actions = actions;
    cx.spawn(async cx => {
      await exec("mkdir", ["-p", "-m", "700", `${STATE}/asks`]);
      for (;;) {
        await this.look();
        await watchFolder(`${STATE}/asks`);
        await cx.sleep(60);
      }
    });
    // A session that ended without withdrawing its request.
    cx.timer.every(5000, cx => { if (Object.keys(shared(ASKS) ?? {}).length) cx.spawn(() => this.look()); });
    cx.timer.every(200, cx => {
      for (const { id, tab, answer } of asking.answers.splice(0)) cx.spawn(cx => this.answer(cx, id, tab, answer));
      this.post();
    });
  }

  async look() {
    const asks = JSON.parse(await script("list").catch(() => "{}"));
    if (JSON.stringify(asks) !== JSON.stringify(shared(ASKS) ?? {})) setShared(ASKS, asks);
  }

  /** Shows each request until it is answered, again if its notification went away. */
  post() {
    const asks = Object.entries(shared(ASKS) ?? {});
    for (const id of asking.shown.keys()) if (!asks.some(([, ask]) => ask.id === id)) asking.shown.delete(id);
    if (!asks.length || !window()?.visible) return;
    for (const space of spaces()) for (const tab of space.tabs) {
      const ask = askIn(tab);
      if (!ask || Date.now() - (asking.shown.get(ask.id) ?? 0) < 2000) continue;
      asking.shown.set(ask.id, Date.now());
      const session = sessionName(tab, leadOf(tab, panes()));
      notify({ title: `Run for ${session}?`, body: ask.command, timeout: 86_400_000, action: { name: "nested-sessions.ask", args: { id: ask.id, tab: tab.id, command: ask.command, session } } });
    }
  }

  async answer(cx, id, tabId, answer) {
    const space = spaces().find(s => s.tabs.some(tab => tab.id === tabId)), tab = space?.tabs.find(tab => tab.id === tabId);
    const ask = tab && askIn(tab);
    if (ask?.id !== id) return;
    try {
      if (answer !== "run") return await script("answer", tabId, id, JSON.stringify({ dismissed: true }));
      if (!(tab.active && space.active)) {
        run("tab.select", { id: tabId });
        await cx.sleep(300);
      }
      const { pane, fresh } = await freeTerminal(cx, tab, { open: this.actions.open, folder: await this.actions.folderFor(tab, space) });
      this.actions.reveal(tab, pane);
      // Anything half typed would run together with the command.
      if (!fresh) await hc(["keys", pane.terminal, "ctrl+c"]);
      await cx.sleep(150);
      await script("answer", tabId, id, JSON.stringify({ terminal: pane.terminal }));
      const sent = await hc(["send", pane.terminal, ask.command]);
      if (sent.code !== 0) throw new Error(sent.stderr.trim());
    } catch (e) {
      const error = String(e.message ?? e);
      notify({ title: "Couldn't run the command", body: error, level: "error" });
      await script("answer", tabId, id, JSON.stringify({ error })).catch(() => {});
    } finally {
      await this.look();
    }
  }
}
