import { exec } from "herdr";

/** Prints the id of the conversation a process has open, given its pid and folder. Nothing when none was found. */
const OPEN = {
  claude: `id=$(sed -n 's/.*"sessionId": *"\\([^"]*\\)".*/\\1/p' "$HOME/.claude/sessions/$1.json" | head -1)
[ -n "$id" ] && ls "$HOME"/.claude/projects/*/"$id.jsonl" >/dev/null 2>&1 && printf %s "$id"`,
  // Codex's background server holds its files, so this goes by the time in the id: a conversation starts along with its process.
  codex: `age=$(ps -o etime= -p "$1" | awk -F'[-:]' '{ s = $NF + 60 * $(NF-1); if (NF > 2) s += 3600 * $(NF-2); if (NF > 3) s += 86400 * $(NF-3); print s }')
[ -n "$age" ] || exit 0
start=$(($(date +%s) - age))
found=$(find "$HOME/.codex/sessions" -name 'rollout-*.jsonl' | sed -n 's/.*-\\(\\([0-9a-f]\\{8\\}\\)-\\([0-9a-f]\\{4\\}\\)-[0-9a-f-]*\\)\\.jsonl$/\\2\\3 \\1 &/p' | while read -r time id file; do
  late=$((0x$time / 1000 - start))
  [ "$late" -ge -2 ] && [ "$late" -le 10 ] && head -1 "$file" | grep -qF "\\"cwd\\":\\"$2\\"" && echo "$id"
done)
[ "$(printf '%s\\n' "$found" | wc -l)" -eq 1 ] && printf %s "$found"`,
  antigravity: `lsof -a -p "$1" -Fn 2>/dev/null | sed -n 's|^n.*/antigravity-cli/presence/\\(.*\\)\\.lock$|\\1|p' | head -1`,
};

const RESUME = { claude: ["claude", "--resume"], codex: ["codex", "resume"], antigravity: ["agy", "--resume"] };

export const resumeArgv = (agent, id) => [...RESUME[agent], id];

/** The id of the conversation an agent's process has open, or "". */
export async function conversationOf(agent, { argv, pid, cwd }, on) {
  if (!OPEN[agent]) return "";
  const resumed = agent === "codex" && argv[argv.indexOf("resume") + 1];
  if (/^[0-9a-f-]{36}$/.test(resumed)) return resumed;
  return (await exec("sh", ["-c", OPEN[agent], "sh", String(pid), cwd], { on })).stdout.trim();
}
