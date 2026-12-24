import { exec } from "herdr";

const CLAUDE = ["claude", "-p", "/usage", "--no-session-persistence", "--strict-mcp-config", "--setting-sources", ""];
const hello = { id: 1, method: "initialize", params: { clientInfo: { name: "nested-sessions", version: "1" } } };
const CODEX = [hello, { method: "initialized" }, { id: 2, method: "account/rateLimits/read" }].map(m => JSON.stringify(m));

const until = (time, now = new Date()) => {
  const at = new Date(time), hours = (at - now) / 3_600_000;
  return hours < 1 ? "resets within the hour" : hours < 48 ? `resets in ${Math.round(hours)} hours` : `resets in ${Math.round(hours / 24)} days`;
};

async function output(argv) {
  const r = await exec(argv[0], argv.slice(1), { cwd: "/", timeout: 45_000 });
  return r.stdout;
}

/** Each agent's limits, asked of its own program: [{ name, used (percent), note }]. Empty when it doesn't say. */
const LIMITS = {
  claude: async () => [...(await output(CLAUDE)).matchAll(/^Current (.+?): (\d+)% used.*?(resets [^(\n]+)?(\(|$)/gm)]
    .map(([, name, used, note]) => ({ name, used: Number(used), note: note?.trim() })),
  codex: async () => {
    // It answers on its input's clock: it stops, answered or not, once that closes.
    const out = await output(["sh", "-c", '{ printf "%s\\n" "$@"; sleep 6; } | codex app-server', "sh", ...CODEX]);
    const { primary, secondary } = JSON.parse(out.split("\n").find(line => line.startsWith('{"id":2'))).result.rateLimits;
    return [primary, secondary].filter(Boolean).map(limit => {
      const hours = limit.windowDurationMins / 60;
      return { name: hours < 48 ? `${hours} hours` : hours === 168 ? "week" : `${Math.round(hours / 24)} days`, used: Math.round(limit.usedPercent), note: until(limit.resetsAt * 1000) };
    });
  },
  agy: async () => (await output(["agy", "usage"])).split("\n").map(line => line.split("\t"))
    .filter(([, window, left]) => window?.endsWith(" Remaining") && /^\d+%$/.test(left ?? ""))
    .map(([name, window, left, at]) => ({ name: `${name}, ${window.replace(" Limit Remaining", "").toLowerCase()}`, used: 100 - parseInt(left), note: at && until(at) })),
};

/** { [program]: limits } for the installed agents that report any. */
export async function readUsage(agents) {
  const asked = agents.map(a => a.run[0]).filter(name => name in LIMITS);
  const found = await Promise.all(asked.map(async name => [name, await LIMITS[name]().catch(() => [])]));
  return Object.fromEntries(found.filter(([, limits]) => limits.length));
}
