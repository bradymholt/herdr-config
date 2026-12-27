"""A browser window the person shares with their Claude sessions in Herdr. Each session has a tab of its own.

  browser.py open <url or file>   open a page in this session's tab
  browser.py show [url or file]   the same, and bring the window to the front
  browser.py <command> ...        any other playwright-cli command: snapshot, click, fill, eval, screenshot, console...
  browser.py button <tab>         for the mod
"""
import fcntl, glob, json, os, re, shutil, subprocess, sys, time, urllib.parse, urllib.request
from share import load, my_tab, remove, save

STATE = os.path.expanduser("~/.local/state/herdr-browser")
PROFILE, TABS, WORK = (os.path.join(STATE, name) for name in ("profile", "tabs", "work"))
PLAYWRIGHT = "@playwright/cli@0.1.27"
# These would leave the session's own tab, or end the browser for everyone.
REFUSED = {"attach", "detach", "close", "close-all", "kill-all", "delete-data", "tab-new", "tab-close", "tab-select", "install", "install-browser"}
FRONT = "ObjC.import('AppKit'); $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier"
ACTIVATE = "ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(%d).activateWithOptions(3)"


def script(code):
    return subprocess.run(["osascript", "-l", "JavaScript", "-e", code], capture_output=True, text=True, timeout=10).stdout.strip()


def call(port, path, method="GET"):
    request = urllib.request.Request(f"http://127.0.0.1:{port}/json/{path}", method=method)
    with urllib.request.urlopen(request, timeout=3) as r:
        return r.read().decode()


def pages(port):
    return {page["id"]: page["url"] for page in json.loads(call(port, "list")) if page["type"] == "page"}


def running():
    """The port of the shared browser, or None."""
    try:
        with open(os.path.join(PROFILE, "DevToolsActivePort")) as f:
            port = int(f.readline())
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=2) as r:
            return port if "webSocketDebuggerUrl" in json.load(r) else None
    except (OSError, ValueError):
        return None


def start():
    remove(os.path.join(PROFILE, "DevToolsActivePort"))
    r = subprocess.run(["open", "-g", "-na", "Google Chrome", "--args", f"--user-data-dir={PROFILE}", "--remote-debugging-port=0",
                        "--no-first-run", "--no-default-browser-check", "--window-size=1200,900", "about:blank"], capture_output=True, text=True)
    if r.returncode:
        sys.exit(f"Chrome didn't start: {r.stderr.strip()}")
    for _ in range(60):
        time.sleep(0.25)
        port = running()
        if port and pages(port):
            return port
    sys.exit("Chrome didn't start in time.")


def process(port):
    r = subprocess.run(["lsof", "-nP", f"-tiTCP:{port}", "-sTCP:LISTEN"], capture_output=True, text=True)
    return int(r.stdout.split()[0])


def playwright(tab, *args):
    folder = os.path.join(WORK, tab)
    config = os.path.join(folder, ".playwright", "cli.config.json")
    if not os.path.exists(config):
        save(config, {"allowUnrestrictedFileAccess": True})
    r = subprocess.run(["npx", "-y", PLAYWRIGHT, f"-s={tab}", *args], cwd=folder, capture_output=True, text=True)
    return r.returncode, (r.stdout + r.stderr).replace("](.playwright-cli/", f"]({folder}/.playwright-cli/")


def own_tab(tab):
    """Makes sure the browser runs and has a tab for this session. Returns (port, tab id, whether the tab is new)."""
    record = os.path.join(TABS, f"{tab}.json")
    port = running()
    first = not port
    port = port or start()
    known = load(record) or {}
    open_pages = pages(port)
    if known.get("port") == port and known.get("page") in open_pages:
        return port, known["page"], False
    # The blank tab Chrome starts with becomes the first session's.
    page = next(iter(open_pages)) if first else json.loads(call(port, "new?about:blank", "PUT"))["id"]
    save(record, {"port": port, "page": page})
    return port, page, True


INDEX = """async page => {
  const pages = page.context().pages();
  for (let i = 0; i < pages.length; i++) {
    const session = await page.context().newCDPSession(pages[i]);
    const { targetInfo } = await session.send('Target.getTargetInfo');
    await session.detach();
    if (targetInfo.targetId === '%s') return 'index:' + i;
  }
}"""


def attach(tab, port, page):
    """Points this session's Playwright at its own tab."""
    record = os.path.join(TABS, f"{tab}.json")
    known = load(record)
    if known.get("attached") == page and not playwright(tab, "eval", "() => 1")[0]:
        return
    playwright(tab, "detach")
    code, text = playwright(tab, "attach", f"--cdp=http://127.0.0.1:{port}", f"--session={tab}", "--idle-timeout=7200000")
    if code:
        sys.exit(f"Couldn't connect to the browser:\n{text}")
    found = re.search(r"index:(\d+)", playwright(tab, "run-code", INDEX % page)[1])
    if not found or playwright(tab, "tab-select", found[1])[0]:
        sys.exit("Couldn't find this session's tab.")
    save(record, {**known, "attached": page})


def address(value):
    path = os.path.abspath(os.path.expanduser(value))
    if os.path.exists(path):
        return "file://" + urllib.parse.quote(path)
    if re.match(r"(https?|file|about|data):", value):
        return value
    return ("http://" if re.match(r"(localhost|127\.|\[::1\])", value) else "https://") + value


def prune():
    """Forgets sessions that are gone, and closes their tabs."""
    r = subprocess.run(["herdr-app", "ls"], capture_output=True, text=True)
    if r.returncode or not r.stdout.strip():
        return
    port = running()
    for path in glob.glob(os.path.join(TABS, "*.json")):
        tab = os.path.basename(path)[:-5]
        if tab in r.stdout:
            continue
        known = load(path) or {}
        playwright(tab, "detach")
        if port and known.get("port") == port and known.get("page") in pages(port):
            call(port, f"close/{known['page']}")
        remove(path)
        shutil.rmtree(os.path.join(WORK, tab), ignore_errors=True)


def main(tab, name, rest):
    if name in REFUSED:
        sys.exit(f"{name} isn't available: each session has one tab. Use open <url> to go somewhere else.")
    os.makedirs(TABS, exist_ok=True)
    before = script(FRONT)
    with open(os.path.join(STATE, "lock"), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        port, page, new = own_tab(tab)
        if name != "button":
            attach(tab, port, page)
            if new:
                prune()
    browser = process(port)
    code, text = 0, ""
    if name in ("open", "show") and rest:
        code, text = playwright(tab, "goto", address(rest[0]))
    elif name == "open":
        sys.exit("Which page?")
    elif name not in ("show", "button"):
        code, text = playwright(tab, name, *rest)
    if name in ("show", "button"):
        call(port, f"activate/{page}")
        script(ACTIVATE % browser)
    elif before != str(browser) and script(FRONT) == str(browser):
        script(ACTIVATE % int(before))
    print(text.strip() or "Done.")
    sys.exit(code)


if __name__ == "__main__":
    os.umask(0o077)
    arguments = sys.argv[1:]
    if not arguments or arguments[0] in ("-h", "--help"):
        sys.exit(__doc__)
    if arguments[0] == "button":
        main(arguments[1], "button", [])
    mine = my_tab()
    if not mine:
        sys.exit("This session isn't in a Herdr tab.")
    main(mine, arguments[0], arguments[1:])
