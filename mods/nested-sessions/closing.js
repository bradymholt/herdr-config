import { panes, run, spaces } from "herdr";
import { isPage, isPinned, leadOf, openPage } from "./data.js";
import { snoozedUntil } from "./snooze.js";

/** What to show in a space once one of its tabs is closed: the next open session, or the one before. An agent's comes before a plain terminal. */
export function sessionAfter(space, id, all = panes()) {
  const at = space.tabs.findIndex(tab => tab.id === id);
  const open = tab => tab.id !== id && !tab.settled && !snoozedUntil(tab) && !isPage(tab);
  const near = [...space.tabs.slice(at + 1), ...space.tabs.slice(0, at).reverse()].filter(open);
  return near.find(tab => leadOf(tab, all)?.program?.agent) ?? near[0] ?? null;
}

/** Closes a tab. When it is on screen, another session in its space takes over, or the space's page when none is open. A pinned space keeps its page. */
export function closeTab(id, options = {}) {
  const space = spaces().find(s => s.tabs.some(tab => tab.id === id));
  if (space?.active && space.tabs.length > 1 && space.tabs.find(tab => tab.id === id).active) {
    const next = sessionAfter(space, id);
    if (next) run("tab.select", { id: next.id });
    else if (!isPage(space.tabs.find(tab => tab.id === id))) openPage(space);
  }
  if (space && isPinned(space) && isPage(space.tabs.find(tab => tab.id === id))) return;
  run("tab.close", { id, ...options });
}
