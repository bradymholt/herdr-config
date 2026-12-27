"""Finds Claude Code, Codex and Antigravity conversations by title or by what was said. Usage: find.py [query]. Prints JSON, newest first."""
import json, os, re, shutil, sqlite3, subprocess, sys, time
from concurrent.futures import ProcessPoolExecutor
from urllib.parse import unquote, urlparse

CLAUDE = os.path.expanduser("~/.claude/projects")
CODEX = os.path.expanduser("~/.codex")
ANTIGRAVITY = os.path.expanduser("~/.gemini/antigravity-cli/conversation_summaries.db")
LIMIT, SECONDS, BATCH = 40, 6, 48
words = sys.argv[1].lower().split() if len(sys.argv) > 1 else []
encoded = [json.dumps(w, ensure_ascii=False)[1:-1].encode() for w in words]


def optional(find, *args):
    """What `find` returns, or nothing when an agent's files aren't as expected: the others can still be searched."""
    try:
        return find(*args)
    except Exception as e:
        print(f"{find.__name__}: {e}", file=sys.stderr)
        return None


def claude_files():
    found = []
    for folder in os.scandir(CLAUDE):
        # Scratch folders hold automated runs.
        if not folder.is_dir() or re.match(r"-(private-)?(tmp|var)-", folder.name):
            continue
        found += [(f.stat().st_mtime, f.path, None) for f in os.scandir(folder.path) if f.name.endswith(".jsonl")]
    return found


def codex_files():
    titles = {}
    index = f"{CODEX}/session_index.jsonl"
    if os.path.exists(index):
        with open(index) as f:
            for line in f:
                entry = json.loads(line)
                titles[entry["id"]] = entry.get("thread_name")
    return [(os.path.getmtime(path), path, titles.get(name[-42:-6]) or "")
            for folder, _, names in os.walk(f"{CODEX}/sessions") for name in names if name.endswith(".jsonl")
            for path in [os.path.join(folder, name)]]


def containing(word):
    text = json.dumps(word, ensure_ascii=False)[1:-1]
    roots = [root for root in (CLAUDE, f"{CODEX}/sessions") if os.path.isdir(root)]
    out = subprocess.run(["rg", "-l", "-i", "-F", "--no-ignore", "--hidden", "--max-depth", "4", "-g", "*.jsonl", "-g", "!subagents", "-e", text, *roots], capture_output=True, text=True)
    return set(out.stdout.splitlines())


def lines(path):
    size = os.path.getsize(path)
    with open(path, "rb") as f:
        if words or size < 600_000:
            yield from f
        else:
            yield from f.read(300_000).split(b"\n")[:-1]
            f.seek(size - 200_000)
            yield from f.read().split(b"\n")[1:]


class Match:
    """Takes in what was said in a conversation, and tells whether it has every word."""

    def __init__(self):
        self.first = self.hit = None
        self.missing = set(words)

    def add(self, text, by_user):
        text = " ".join(text.split())
        if by_user and not self.first:
            self.first = text
        low = text.lower()
        self.missing -= {w for w in self.missing if w in low}
        at = low.find(" ".join(words)) if words else -1
        size = len(" ".join(words))
        if at < 0 and words and not self.hit and words[0] in low:
            at, size = low.find(words[0]), len(words[0])
        if at >= 0 and (not self.hit or size > len(self.hit[1])):
            self.hit = [("…" if at > 40 else "") + text[max(0, at - 40):at], text[at:at + size], text[at + size:at + size + 120]]

    def result(self, agent, id, title, cwd):
        if not self.first or not cwd:
            return None
        name = title or self.first[:90]
        if any(w not in name.lower() for w in self.missing):
            return None
        return {"agent": agent, "id": id, "title": name, "cwd": cwd, "exists": os.path.isdir(cwd), "snippet": self.hit or ["", "", self.first[:160]]}


def said(message, skip=("<", "[Request interrupted")):
    content = (message or {}).get("content")
    parts = [content] if isinstance(content, str) else [p.get("text", "") for p in content or [] if isinstance(p, dict) and p.get("type") in ("text", "input_text", "output_text")]
    return [text for text in parts if text and not text.lstrip().startswith(skip)]


def read_claude(path):
    folder = os.path.basename(os.path.dirname(path))
    title = cwd = None
    match = Match()
    for line in lines(path):
        if not re.search(rb'"type": ?"(user|assistant|ai-title|custom-title)"', line):
            continue
        # Most lines are tool output, which nobody said.
        if b'"tool_result"' in line:
            continue
        if words and match.first and b'-title"' not in line:
            low = line.lower()
            if not any(w in low for w in encoded):
                continue
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        kind = entry.get("type")
        if kind in ("ai-title", "custom-title"):
            if kind == "custom-title" or not (title and title[1]):
                title = (entry.get("customTitle") or entry.get("aiTitle"), kind == "custom-title")
            continue
        if kind not in ("user", "assistant"):
            continue
        if str(entry.get("entrypoint", "")).startswith("sdk"):
            return None
        here = entry.get("cwd")
        if here and (not cwd or re.sub(r"[^A-Za-z0-9]", "-", here) == folder):
            cwd = here
        if entry.get("isMeta") or entry.get("isSidechain"):
            continue
        for text in said(entry.get("message")):
            match.add(text, kind == "user")
    return match.result("claude", os.path.basename(path)[:-6], title and title[0], cwd)


def read_codex(path, title):
    meta = None
    match = Match()
    for line in lines(path):
        if meta and b'"type":"message"' not in line:
            continue
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        payload = entry.get("payload") or {}
        if not meta:
            meta = payload
            # Runs by scripts, and by other agents, whose source is an object.
            if meta.get("source") == "exec" or not isinstance(meta.get("source"), str) or re.match(r"(/private)?/(tmp|var)/", meta["cwd"]):
                return None
        elif payload.get("role") in ("user", "assistant"):
            for text in said(payload, ("<", "# AGENTS.md instructions")):
                match.add(text, payload["role"] == "user")
    return meta and match.result("codex", meta["id"], title, meta["cwd"])


def read(file):
    _, path, title = file
    return read_claude(path) if title is None else optional(read_codex, path, title)


def antigravity():
    if not os.path.exists(ANTIGRAVITY):
        return []
    db = sqlite3.connect(f"file:{ANTIGRAVITY}?mode=ro", uri=True, timeout=1)
    bodies = {}
    for id, user, agent in db.execute("SELECT conversation_id, user_body, agent_body FROM conversations_fts WHERE chunk_index >= 0 ORDER BY chunk_index"):
        bodies.setdefault(id, []).append((user or "", agent or ""))
    found = []
    # The desktop app's are listed here too, without a folder to resume them in.
    for id, title, folders, changed in db.execute("SELECT conversation_id, title, workspace_uris, strftime('%s', last_modified_time) FROM conversation_summaries WHERE app_data_dir = 'antigravity-cli' AND step_count > 0"):
        match = Match()
        for user, agent in bodies.get(id, []):
            for text in user.splitlines():
                if text.strip():
                    match.add(text, True)
            if agent.strip():
                match.add(agent, False)
        cwd = unquote(urlparse((json.loads(folders or "[]") or [""])[0]).path)
        result = match.result("antigravity", id, title, cwd)
        if result:
            found.append({**result, "at": int(changed) * 1000})
    return found


def main():
    deadline = time.time() + SECONDS
    candidates = sorted((claude_files() if os.path.isdir(CLAUDE) else []) + (optional(codex_files) or []), key=lambda c: c[0], reverse=True)
    if words and shutil.which("rg"):
        word = max(words, key=len)
        matching = containing(word)
        candidates = [c for c in candidates if c[1] in matching or word in (c[2] or "").lower()]
    results = []
    with ProcessPoolExecutor(8) as pool:
        for start in range(0, len(candidates), BATCH):
            batch = candidates[start:start + BATCH]
            for (changed, *_), found in zip(batch, pool.map(read, batch, chunksize=4)):
                if found:
                    results.append({**found, "at": int(changed * 1000)})
            if len(results) >= LIMIT or time.time() > deadline:
                break
    results += optional(antigravity) or []
    print(json.dumps(sorted(results, key=lambda r: r["at"], reverse=True)[:LIMIT]))


if __name__ == "__main__":
    main()
