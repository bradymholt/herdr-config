import { notify, panes, setShared, shared, spaces } from "herdr";
import { leadOf, sessionName } from "./data.js";
import { waitOver } from "./prs.js";
import { machineReady } from "./stop.js";

// { [tab id]: { until, since } }, and for one that waits for a pull request { for: "checks" | "review" } with a time that never comes.
const SNOOZED = "corral.snoozed";
const HOUR = 3_600_000;
const NEVER = 8.64e15;

export const snoozedUntil = tab => tab.settled ? null : shared(SNOOZED)?.[tab.id]?.until ?? null;

/** Snoozes sessions until a time, or until what `prWaits` gave. */
export function setSnoozed(ids, until) {
  const entry = { ...(typeof until === "number" ? { until } : { ...until, until: NEVER }), since: Date.now() };
  setShared(SNOOZED, { ...shared(SNOOZED), ...Object.fromEntries(ids.map(id => [id, entry])) });
}

export const awaitsPr = () => Object.values(shared(SNOOZED) ?? {}).some(entry => entry.for);

export function wake(ids) {
  setShared(SNOOZED, Object.fromEntries(Object.entries(shared(SNOOZED) ?? {}).filter(([id]) => !ids.includes(id))));
}

/** Ends snoozes that are over, and those of sessions that were opened, settled or closed meanwhile. */
export function checkSnoozed() {
  const snoozed = Object.entries(shared(SNOOZED) ?? {});
  if (!snoozed.length) return;
  const now = Date.now(), tabs = new Map(spaces().flatMap(space => space.tabs.map(tab => [tab.id, { tab, space }])));
  const over = [];
  for (const [id, entry] of snoozed) {
    const { until, since } = entry;
    const { tab, space } = tabs.get(id) ?? {};
    if (!tab && !machineReady(id)) continue;
    // A session that was on screen when snoozed takes a moment to leave it.
    const opened = tab?.active && space.active && now - since > 1500;
    const reason = entry.for ? waitOver(entry, id) : until > now ? null : "Its snooze is over.";
    if (tab && !tab.settled && !opened && !reason) continue;
    over.push(id);
    if (tab && !tab.settled && !opened)
      notify({ title: `${sessionName(tab, leadOf(tab, panes()))} is back`, body: reason, action: { name: "tab.select", args: { id } } });
  }
  if (over.length) wake(over);
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function morning(days) {
  const at = new Date();
  at.setDate(at.getDate() + days);
  at.setHours(9, 0, 0, 0);
  return at.getTime();
}

/** [label, time] choices. */
export function snoozeTimes() {
  const toMonday = (8 - new Date().getDay()) % 7 || 7;
  return [["1 hour", Date.now() + HOUR], ["3 hours", Date.now() + 3 * HOUR], ["Tomorrow, 9 AM", morning(1)],
    ...(toMonday === 1 ? [] : [["Monday, 9 AM", morning(toMonday)]])];
}

/** When a session's snooze ends, in short. */
export function snoozeLabel(tab) {
  const { until, for: awaited } = shared(SNOOZED)[tab.id];
  return awaited ? `Until ${awaited}` : timeLabel(until);
}

function timeLabel(time) {
  const at = new Date(time), hour = at.getHours();
  const clock = `${hour % 12 || 12}:${String(at.getMinutes()).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
  return at.toDateString() === new Date().toDateString() ? clock : `${DAYS[at.getDay()]} ${clock}`;
}
