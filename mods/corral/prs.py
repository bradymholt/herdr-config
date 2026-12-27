"""Finds the pull requests of sessions: those Claude made in them, and the one for their branch.
Reads [{id, conversation, folder, branch}] as its argument. Prints {id: [pull request, newest first]}."""
import glob, json, mmap, os, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

MOST = 30
SHARED = ("main", "master", "develop")
FIELDS = """number title url state isDraft reviewDecision createdAt
reviews(last: 30) { nodes { submittedAt author { login } } }
commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }"""


def made(conversation):
    """The links Claude Code noted in a conversation, with when each first was."""
    urls = {}
    for path in glob.glob(os.path.expanduser(f"~/.claude/projects/*/{conversation}.jsonl")) if conversation else []:
        with open(path, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as text:
            at = text.find(b'"type":"pr-link"')
            while at >= 0:
                line = text[text.rfind(b"\n", 0, at) + 1:text.find(b"\n", at)]
                try:
                    entry = json.loads(line)
                    if entry.get("type") == "pr-link" and re.fullmatch(r"https://github\.com/[\w.-]+/[\w.-]+/pull/\d+", entry["prUrl"]):
                        urls.setdefault(entry["prUrl"], entry["timestamp"])
                except (ValueError, KeyError):
                    pass
                at = text.find(b'"type":"pr-link"', at + 1)
    return dict(list(urls.items())[-MOST:])


def soon(created, noted):
    """Claude also notes links that a command only printed, so one it opened is told by its age."""
    age = [datetime.fromisoformat(time.replace("Z", "+00:00")) for time in (created, noted)]
    return abs((age[1] - age[0]).total_seconds()) < 600


def repo_of(folder):
    r = subprocess.run(["git", "remote", "get-url", "origin"], cwd=folder, capture_output=True, text=True) if folder and os.path.isdir(folder) else None
    found = re.search(r"github\.com[:/]([\w.-]+)/([\w.-]+?)(?:\.git)?/?$", r.stdout.strip()) if r else None
    return found and found.groups()


def shape(pr, me):
    rollup = ((pr["commits"]["nodes"] or [{}])[0].get("commit") or {}).get("statusCheckRollup") or {}
    reviews = [r["submittedAt"] for r in pr["reviews"]["nodes"] if r["submittedAt"] and (r["author"] or {}).get("login") != me]
    return {"number": pr["number"], "title": pr["title"], "url": pr["url"], "state": pr["state"], "draft": pr["isDraft"],
            "checks": rollup.get("state"), "review": pr["reviewDecision"], "reviewed": max(reviews, default=None), "created": pr["createdAt"]}


def main():
    sessions = json.loads(sys.argv[1])
    with ThreadPoolExecutor(8) as pool:
        links = list(pool.map(lambda s: made(s.get("conversation")), sessions))
        repos = list(pool.map(lambda s: repo_of(s.get("folder")) if s.get("branch") and s["branch"] not in SHARED else None, sessions))
    urls = list(dict.fromkeys(url for found in links for url in found))
    branches = list(dict.fromkeys((*repo, s["branch"]) for s, repo in zip(sessions, repos) if repo))
    if not urls and not branches:
        return print("{}")
    text = json.dumps
    query = "query { viewer { login } " + " ".join(
        [f"u{i}: resource(url: {text(url)}) {{ ... on PullRequest {{ {FIELDS} }} }}" for i, url in enumerate(urls)] +
        [f"b{i}: repository(owner: {text(o)}, name: {text(n)}) {{ pullRequests(headRefName: {text(b)}, first: 3, orderBy: {{field: CREATED_AT, direction: DESC}}) {{ nodes {{ isCrossRepository {FIELDS} }} }} }}" for i, (o, n, b) in enumerate(branches)]) + " }"
    r = subprocess.run(["gh", "api", "graphql", "-f", f"query={query}"], capture_output=True, text=True, timeout=40)
    # One that can't be read fails the command, but the others still come.
    data = json.loads(r.stdout or "{}").get("data")
    if not data or not data.get("viewer"):
        sys.exit(r.stderr.strip() or "GitHub didn't answer")
    me = data["viewer"]["login"]
    found = {}
    for session, its, repo in zip(sessions, links, repos):
        prs = {}
        if repo:
            for pr in (data.get(f"b{branches.index((*repo, session['branch']))}") or {"pullRequests": {"nodes": []}})["pullRequests"]["nodes"]:
                if not pr["isCrossRepository"]:
                    prs[pr["url"]] = {**shape(pr, me), "own": bool(session.get("linked"))}
        for url, noted in its.items():
            pr = data.get(f"u{urls.index(url)}")
            if pr and soon(pr["createdAt"], noted):
                prs[url] = {**shape(pr, me), "own": True}
        if prs:
            found[session["id"]] = sorted(prs.values(), key=lambda pr: pr["created"], reverse=True)
    print(json.dumps(found))


if __name__ == "__main__":
    main()
