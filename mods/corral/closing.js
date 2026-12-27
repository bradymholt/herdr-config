import { panes, run, spaces } from "herdr";
import { isPage, keepSpace, leadOf, openPage } from "./data.js";
import { snoozedUntil } from "./snooze.js";

/** What to show in a space once one of its tabs is closed: the next open session, or the one before. An agent's comes before a plain terminal. */
export function sessionAfter(space, id, all = panes()) {
  const at = space.tabs.findIndex(tab => tab.id === id);
  const open = tab => tab.id !== id && !tab.settled && !snoozedUntil(tab) && !isPage(tab);
  const near = [...space.tabs.slice(at + 1), ...space.tabs.slice(0, at).reverse()].filter(open);
  return near.find(tab => leadOf(tab, all)?.program?.agent) ?? near[0] ?? null;
}

/** Closes a tab. When it is on screen, another session in its space takes over, or the space's page when none is open. A space's page stays while it is all the space has. */
export async function closeTab(id, options = {}) {
  const space = spaces().find(s => s.tabs.some(tab => tab.id === id));
  const tab = space?.tabs.find(tab => tab.id === id);
  if (tab && space.tabs.length === 1) {
    if (isPage(tab)) return;
    await keepSpace(space);
  } else if (tab?.active && space.active) {
    const next = sessionAfter(space, id);
    if (next) run("tab.select", { id: next.id });
    else if (!isPage(tab)) openPage(space);
  }
  run("tab.close", { id, ...options });
}
