"""Fills every page through the real popup and looks at what each field got. `python3 fill.py [words]` runs a part."""

import sys
import time
from urllib.parse import quote

import browser
from browser import Browser
from pages import C, FILLS, NOTHING, P, U, serve

VALUES = """() => { const out = {}; const walk = root => root.querySelectorAll('*').forEach(el => {
  if (el.localName === 'input' && el.id && el.value && el.type !== 'hidden') out[el.id] = el.value; if (el.shadowRoot) walk(el.shadowRoot) });
  walk(document); (window.roots ?? []).forEach(walk); return out }"""

only = sys.argv[1] if len(sys.argv) > 1 else ""
failed = []
count = 0


def check(name, condition, detail=""):
    global count
    count += 1
    if not condition:
        failed.append(name)
    print("ok  " if condition else "FAIL", name, "" if condition else detail, flush=True)


def values(page):
    got = {}
    for frame in page.frames:
        try:
            got.update(frame.evaluate(VALUES))
        except Exception:
            pass
    return got


def settle(popup, seconds=6):
    """Waits for the words that end every try to fill."""
    until = time.time() + seconds
    while time.time() < until:
        said = popup.js("(()=>{const s=document.getElementById('status');return s.hidden?'':s.textContent})()")
        if said:
            return said
        time.sleep(0.04)
    return ""


def fill(browser, url, wait="Fill"):
    page = browser.page
    page.goto(url)
    page.wait_for_timeout(80)
    popup = browser.click_icon()
    popup.wait("Settings" if wait is None else wait)
    popup.key("Enter", 13)
    said = settle(popup)
    return said, values(page)


def url(name, host="example.test", scheme="https"):
    return f"{scheme}://{host}/{quote(name)}"


serve()
closed = Browser()  # Only what a click on the icon allows.
closed.pair()
closed.badami.item("one", "example.test", U, P, C)
wide = Browser(access=True)
wide.pair()
wide.badami.item("one", "example.test", U, P, C)

for name, (_, wanted) in FILLS.items():
    if only in name:
        said, got = fill(closed, url(name))
        check(f"fills: {name}", got == wanted and said.startswith("Filled"), f"{said!r} {got}")

for name in NOTHING:
    if only in name:
        said, got = fill(closed, url(name))
        check(f"nothing: {name}", got == {} and said and not said.startswith("Filled"), f"{said!r} {got}")

if only in "special":
    said, got = fill(closed, url("react"))
    check("fills: React keeps the values", closed.page.inner_text("#state") == f"{U}|{P}" and closed.page.is_enabled("button"), said)

    for name, stays in (("moves the field", {}), ("swaps the field", {})):
        said, got = fill(closed, url(name))
        check(f"no password: {name}", P not in got.values(), f"{said!r} {got}")

    # Addresses that are not the one of the login
    for name, address in {
        "https login on http": url("login", scheme="http"),
        "lookalike with another letter": url("login", "examp1e.test"),
        "lookalike in Cyrillic": url("login", "xn--exmple-4nf.test"),
        "name inside another domain": url("login", "example.test.evil.test"),
    }.items():
        closed.page.goto(address)
        popup = closed.click_icon()
        popup.wait("No login for")
        popup.key("Enter", 13)
        # A page can't reach the extension, but a broken popup could ask for the wrong thing.
        host = closed.page.evaluate("location.host")
        said = popup.js(f"chrome.runtime.sendMessage({{type:'fill',tabId:0,itemId:'one',host:{host!r}}}).then(r=>r.ok)")
        tab = "chrome.tabs.query({active:true,currentWindow:true}).then(([t])=>chrome.runtime.sendMessage({type:'fill',tabId:t.id,itemId:'one',host:%r})).then(r=>r.code)"
        refused = popup.js(tab % host)
        check(f"nothing: {name}", values(closed.page) == {} and said is False and refused == "no_match", refused)

    # The browser itself gives no access here. What matters: the popup never names the wrong host.
    closed.page.goto("https://example.test@evil.test/login")
    popup = closed.click_icon()
    popup.wait("Generate")
    popup.key("Enter", 13)
    time.sleep(0.3)
    check("nothing: user part that looks like the host", values(closed.page) == {} and "example.test" not in popup.text())

    # The page changes between the look and the filling
    changes = {
        "goes to another page": "location.href='https://evil.test/login'",
        "goes to the same address again": "location.reload()",
        "changes its address in place": "history.pushState(0,'','/other')",
    }
    for name, script in changes.items():
        page = closed.page
        page.goto(url("login"))
        popup = closed.click_icon()
        popup.wait("Fill")
        closed.badami.delay["fill"] = 0.8
        popup.key("Enter", 13)
        time.sleep(0.4)
        page.evaluate(script)
        said = settle(popup)
        closed.badami.delay.clear()
        page.wait_for_timeout(200)
        check(f"nothing: page {name}", values(page) == {} and "Nothing filled" in said, f"{said!r} {values(page)}")

    page = closed.page
    page.goto(url("login"))
    popup = closed.click_icon()
    popup.wait("Fill")
    page.goto(url("login", "evil.test"))
    popup.key("Enter", 13)
    said = settle(popup)
    check("nothing: page changed while the popup was open", values(page) == {} and "no longer" in said, said)

    # Frames of another site
    page.goto(url("evil parent", "evil.test"))
    popup = closed.click_icon()
    popup.wait("Allow on example.test")
    check("asks before it looks into a frame of another site", "Fills on evil.test" in popup.text() and values(page) == {})

    said, got = fill(wide, url("evil parent", "evil.test"), "In a frame from example.test")
    check("fills: frame of another site, named in the popup", got == dict(user=U, **{"pass": P}) and "on example.test" in said, f"{said!r} {got}")
    for name in ("evil parent, clear frame", "evil parent, layer"):
        said, got = fill(wide, url(name, "evil.test"), "In a frame from example.test")
        check(f"nothing: {name}", got == {} and "hidden" in said, f"{said!r} {got}")

    # What the page itself can see of the extension
    page.goto(url("login"))
    popup = closed.click_icon()
    popup.wait("Fill")
    seen = page.evaluate("""async id => [typeof badamiFill, typeof chrome?.runtime?.sendMessage,
      await fetch(`chrome-extension://${id}/popup.html`).then(() => 'open', () => 'closed'), document.querySelectorAll('input').length]""", "igmmgjjflcpbpalnfibdpncchgejhgkc")
    check("the page sees no part of the extension", seen == ["undefined", "undefined", "closed", 2], seen)
    check("no secret before the user acts", values(page) == {})

    # Only what the page asks for leaves Badami
    log = closed.badami.log
    log.clear()
    fill(closed, url("username only"))
    check("a page without password field asks for no password", not closed.badami.asked("fill"))
    log.clear()
    fill(closed, url("plain form"))
    check("a page without code field asks for no code", not closed.badami.asked("totp"))

    stored = closed.worker.evaluate("async () => JSON.stringify([await chrome.storage.local.get(), await chrome.storage.session.get()])")
    check("no password in storage", P not in stored and U not in stored, stored)

closed.stop()
wide.stop()
print(f"{count - len(failed)} of {count} passed")
browser.driver.stop()
sys.exit(bool(failed))
