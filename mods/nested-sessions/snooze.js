import { notify, panes, setShared, shared, spaces } from "herdr";
import { leadOf, sessionName } from "./data.js";

// { [tab id]: { until, since } }
const SNOOZED = "nested-sessions.snoozed";
const HOUR = 3_600_000;

export const snoozedUntil = tab => tab.settled ? null : shared(SNOOZED)?.[tab.id]?.until ?? null;

export function setSnoozed(ids, until) {
  setShared(SNOOZED, { ...shared(SNOOZED), ...Object.fromEntries(ids.map(id => [id, { until, since: Date.now() }])) });
}

export function wake(ids) {
  setShared(SNOOZED, Object.fromEntries(Object.entries(shared(SNOOZED) ?? {}).filter(([id]) => !ids.includes(id))));
}

/** Ends snoozes that are over, and those of sessions that were opened, settled or closed meanwhile. */
export function checkSnoozed() {
  const snoozed = Object.entries(shared(SNOOZED) ?? {});
  if (!snoozed.length) return;
  const now = Date.now(), tabs = new Map(spaces().flatMap(space => space.tabs.map(tab => [tab.id, { tab, space }])));
  const over = [];
  for (const [id, { until, since }] of snoozed) {
    const { tab, space } = tabs.get(id) ?? {};
    // A session that was on screen when snoozed takes a moment to leave it.
    const opened = tab?.active && space.active && now - since > 1500;
    if (tab && !tab.settled && !opened && until > now) continue;
    over.push(id);
    if (tab && !tab.settled && !opened)
      notify({ title: `${sessionName(tab, leadOf(tab, panes()))} is back`, body: "Its snooze is over.", action: { name: "tab.select", args: { id } } });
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

export function timeLabel(time) {
  const at = new Date(time), hour = at.getHours();
  const clock = `${hour % 12 || 12}:${String(at.getMinutes()).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
  return at.toDateString() === new Date().toDateString() ? clock : `${DAYS[at.getDay()]} ${clock}`;
}
