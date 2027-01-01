import { exec, hc, machines, panes, setShared, shared, spaces } from "herdr";
import { conversationOf, resumeArgv } from "./conversations.js";

// What each settled session was running: { [tab id]: { name, program, cwd, resume: [{ terminal, command }] } }.
const STOPPED = "corral.stopped";

export const stoppedAs = tab => tab.settled ? shared(STOPPED)?.[tab.id] ?? null : null;

/** The settled session that resumes a conversation. */
export const stoppedTabOf = conversation =>
  Object.entries(shared(STOPPED) ?? {}).find(([, { resume }]) => resume.some(r => r.command.includes(conversation)))?.[0] ?? null;

const find = id => {
  for (const space of spaces()) {
    const tab = space.tabs.find(tab => tab.id === id);
    if (tab) return { tab, space };
  }
  return null;
};

/** Whether the spaces of a tab's machine are known, so that a tab missing from them is closed. Another machine's ids start with its name. */
export const machineReady = id => {
  const name = id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : null;
  return machines().find(m => m.name === name)?.layout === "ready";
};

const quote = s => /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`;

export const commandIn = (folder, argv) => `cd ${quote(folder)} && ${argv.map(quote).join(" ")}`;

async function resumeCommand(program, foreground, on) {
  if (!program.agent) return null;
  const { argv, cwd } = foreground;
  const id = await conversationOf(program.key, foreground, on);
  let command = argv;
  // A fork is open here. It runs on in the background.
  if (argv[1] === "attach") command = argv;
  else if (program.key === "claude") {
    const kept = ["--model", "--append-system-prompt-file"].map(flag => argv.indexOf(flag)).filter(at => at > 0);
    command = [...(id ? resumeArgv("claude", id) : ["claude"]), ...kept.flatMap(at => argv.slice(at, at + 2))];
  } else if (id) command = resumeArgv(program.key, id);
  else if (program.key === "codex") command = ["codex", "resume"];
  // Its worktree may be removed by then.
  const main = cwd.split("/.claude/worktrees/")[0];
  const go = main === cwd ? `cd ${quote(cwd)}` : `cd ${quote(cwd)} 2>/dev/null || cd ${quote(main)}`;
  return `${go} && ${command.map(quote).join(" ")}`;
}

/** Ends what a settled session runs. Its shell stays, so the session keeps its place and can be resumed. */
export async function stop(id, name) {
  const { space } = find(id) ?? {};
  if (!space) return;
  const mine = panes().filter(p => p.tab === id && p.terminal && !p.program.shell);
  const lead = mine.find(p => p.program.agent) ?? mine[0];
  const running = [];
  for (const { terminal, program } of mine) {
    const info = JSON.parse((await hc(["get", terminal, "--json"])).stdout);
    // Without a shell around it, ending the program would close the session.
    if (!info.foreground || info.foreground.pid === info.pid) continue;
    running.push({ terminal, pid: info.foreground.pid, cwd: info.foreground.cwd, command: await resumeCommand(program, info.foreground, space.machine) });
  }
  if (!running.length || !find(id)?.tab.settled) return;
  setShared(STOPPED, { ...shared(STOPPED), [id]: {
    name, program: lead.program, cwd: (running.find(r => r.terminal === lead.terminal) ?? running[0]).cwd,
    resume: running.filter(r => r.command).map(({ terminal, command }) => ({ terminal, command })),
  } });
  await exec("kill", ["-TERM", ...running.map(r => String(r.pid))], { on: space.machine });
}

/** Ends what a session runs, if anything, and has `command` typed in its shell once it is open. */
export async function restart(id, name, command) {
  const { space } = find(id) ?? {};
  const mine = panes().filter(p => p.tab === id && p.terminal), lead = mine.find(p => p.program.agent) ?? mine[0];
  if (!lead) return;
  const info = lead.program.shell ? null : JSON.parse((await hc(["get", lead.terminal, "--json"])).stdout);
  if (info && (!info.foreground || info.foreground.pid === info.pid)) throw new Error("It has no shell to start again in");
  setShared(STOPPED, { ...shared(STOPPED), [id]: { name, program: lead.program, cwd: lead.cwd, resume: [{ terminal: lead.terminal, command }] } });
  if (info) await exec("kill", ["-TERM", String(info.foreground.pid)], { on: space.machine });
}

const RETRY_AFTER = 5000;
const resuming = new Set(), retryAt = new Map();

/** Resumes stopped sessions that are open again, however they were opened. */
export async function resumeOpened() {
  for (const [id, { resume }] of Object.entries(shared(STOPPED) ?? {})) {
    const found = find(id);
    if (resuming.has(id) || Date.now() < (retryAt.get(id) ?? 0) || (found ? found.tab.settled : !machineReady(id))) continue;
    const mine = panes().filter(p => resume.some(r => r.terminal === p.terminal));
    // Still on its way out.
    if (found && mine.some(p => !p.program.shell)) continue;
    resuming.add(id);
    const failed = [];
    if (found) for (const one of resume) {
      const sent = await hc(["send", one.terminal, one.command]).catch(() => null);
      if (sent?.code !== 0 && panes().some(p => p.terminal === one.terminal)) failed.push(one);
    }
    const { [id]: stopped, ...rest } = shared(STOPPED);
    setShared(STOPPED, failed.length ? { ...rest, [id]: { ...stopped, resume: failed } } : rest);
    if (failed.length) retryAt.set(id, Date.now() + RETRY_AFTER);
    else retryAt.delete(id);
    resuming.delete(id);
  }
}
