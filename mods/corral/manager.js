import { panes, run, terminals } from "herdr";
import { CLAUDE, commandOf, startFolder } from "./data.js";

const SKILL = "/manager";

/** Whether a tab is a space's manager: a Claude session started with the manager skill, which starts and follows the others. */
export function isManager(tab) {
  const mine = panes().filter(p => p.tab === tab.id && p.terminal).map(p => p.terminal);
  return terminals().some(x => mine.includes(x.address) && x.argv?.at(-1) === SKILL);
}

export const managerOf = space => space.tabs.find(isManager) ?? null;

/** Starts a space's manager in its main folder, or shows the one it has. */
export async function openManager(space) {
  const tab = managerOf(space);
  if (tab) return run("tab.select", { id: tab.id });
  const folder = await startFolder(space);
  if (folder) run("tab.new", { space: space.id, name: "Manager", folder, argv: [...commandOf(space, CLAUDE), SKILL] });
}
