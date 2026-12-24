import { div, image, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { setShared, shared, spaces } from "herdr";

export const WORDS = { blocked: "Needs you", done: "Done", working: "Working" };

export const icon = (name, size) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();

export function programIcon(program, t) {
  if (!program?.icon) return icon("terminal", 14).text_color(t.dim);
  return program.tint ? svg(program.icon).size(14).flex_none().text_color(t.muted) : image(program.icon).size(14).flex_none();
}

export function ago(time) {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 60) return minutes < 1 ? "now" : `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

const COLORS = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

/** A space's color, chosen and kept the way Herdr's own sidebar and picker do, so they agree. */
function spaceColor(space) {
  const kept = shared("space.colors") ?? {};
  let color = kept[space.id];
  if (!color) {
    const uses = c => spaces().filter(s => kept[s.id] === c).length;
    color = Object.keys(COLORS).reduce((best, c) => uses(c) < uses(best) ? c : best);
    if (spaces().some(s => s.id === space.id)) setShared("space.colors", { ...kept, [space.id]: color });
  }
  return COLORS[color] ?? (color.startsWith("#") ? color : COLORS.ansi6);
}

/** The space's initial on its color. */
export function badge(space, name, t, plain) {
  const color = plain ? null : spaceColor(space);
  return h_flex().size(17).flex_none().items_center().justify_center().rounded(4.5).bg(color ? `${color}33` : t.selected)
    .text_size(10).font_bold().text_color(color ?? t.muted).child([...name][0]?.toUpperCase() ?? "?");
}

export function mark(status, t) {
  if (status === "working") return icon("spinner", 12).text_color(t.working).spin(900);
  return div().size(7).rounded(4).flex_none().bg(t[status]);
}

export function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}
