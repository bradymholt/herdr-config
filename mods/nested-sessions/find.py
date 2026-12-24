"""Finds Claude Code conversations by title or by what was said. Usage: find.py [query]. Prints JSON, newest first."""
import json, os, re, shutil, subprocess, sys, time
from concurrent.futures import ProcessPoolExecutor

ROOT = os.path.expanduser("~/.claude/projects")
LIMIT, SECONDS, BATCH = 40, 6, 48
words = sys.argv[1].lower().split() if len(sys.argv) > 1 else []
encoded = [json.dumps(w, ensure_ascii=False)[1:-1].encode() for w in words]


def files():
    found = []
    for folder in os.scandir(ROOT):
        # Scratch folders hold automated runs.
        if not folder.is_dir() or re.match(r"-(private-)?(tmp|var)-", folder.name):
            continue
        found += [(f.stat().st_mtime, f.path) for f in os.scandir(folder.path) if f.name.endswith(".jsonl")]
    return sorted(found, reverse=True)


def containing(word):
    text = json.dumps(word, ensure_ascii=False)[1:-1]
    out = subprocess.run(["rg", "-l", "-i", "-F", "--no-ignore", "--hidden", "--max-depth", "2", "-g", "*.jsonl", "-e", text, ROOT], capture_output=True, text=True)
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


def said(entry):
    if entry.get("isMeta") or entry.get("isSidechain"):
        return
    content = (entry.get("message") or {}).get("content")
    parts = [content] if isinstance(content, str) else [p.get("text", "") for p in content or [] if isinstance(p, dict) and p.get("type") == "text"]
    for text in parts:
        if text and not text.lstrip().startswith(("<", "[Request interrupted")):
            yield " ".join(text.split())


def read(path):
    folder = os.path.basename(os.path.dirname(path))
    title = first = cwd = hit = None
    missing = set(words)
    for line in lines(path):
        if not re.search(rb'"type": ?"(user|assistant|ai-title|custom-title)"', line):
            continue
        # Most lines are tool output, which nobody said.
        if b'"tool_result"' in line:
            continue
        if words and first and b'-title"' not in line:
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
        for text in said(entry):
            if kind == "user" and not first:
                first = text
            low = text.lower()
            missing -= {w for w in missing if w in low}
            at = low.find(" ".join(words)) if words else -1
            size = len(" ".join(words))
            if at < 0 and words and not hit and words[0] in low:
                at, size = low.find(words[0]), len(words[0])
            if at >= 0 and (not hit or size > len(hit[1])):
                hit = [("…" if at > 40 else "") + text[max(0, at - 40):at], text[at:at + size], text[at + size:at + size + 120]]
    if not first or not cwd:
        return None
    name = title[0] if title and title[0] else first[:90]
    if any(w not in name.lower() for w in missing):
        return None
    return {"id": os.path.basename(path)[:-6], "title": name, "cwd": cwd, "exists": os.path.isdir(cwd), "snippet": hit or ["", "", first[:160]]}


def main():
    deadline = time.time() + SECONDS
    candidates = files()
    if words and shutil.which("rg"):
        matching = containing(max(words, key=len))
        candidates = [c for c in candidates if c[1] in matching]
    results = []
    with ProcessPoolExecutor(8) as pool:
        for start in range(0, len(candidates), BATCH):
            batch = candidates[start:start + BATCH]
            for (changed, _), found in zip(batch, pool.map(read, [path for _, path in batch], chunksize=4)):
                if found:
                    results.append({**found, "at": int(changed * 1000)})
            if len(results) >= LIMIT or time.time() > deadline:
                break
    print(json.dumps(results[:LIMIT]))


if __name__ == "__main__":
    main()
