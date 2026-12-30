"""The button in login fields and the menu under it, also on pages that try to trick the user."""

import re
import sys
import time
from pathlib import Path
from urllib.parse import quote

import browser
from browser import ID, Browser
from pages import C, P, U, serve

SHOTS = Path(sys.argv[1]) if len(sys.argv) > 1 else None
failed = []
count = 0


def check(name, condition, detail=""):
    global count
    count += 1
    if not condition:
        failed.append(name)
    print("ok  " if condition else "FAIL", name, "" if condition else detail, flush=True)


def until(what, seconds=5):
    end = time.time() + seconds
    while time.time() < end:
        if result := what():
            return result
        page.wait_for_timeout(50)
    return False


def shot(name):
    if SHOTS:
        SHOTS.mkdir(parents=True, exist_ok=True)
        page.wait_for_timeout(200)
        page.screenshot(path=SHOTS / f"{name}.png")


def visit(name, host="example.test"):
    page.goto(f"https://{host}/{quote(name)}")
    page.wait_for_timeout(500)


# The page can't see the button, so this counts what the script put beside the page.
HOSTS = "[...document.querySelectorAll('html > div, dialog > div')].filter(e => getComputedStyle(e).zIndex === '2147483647')"
hosts = lambda: page.evaluate(HOSTS + ".length")


def spot(field, step=0):
    """Where the button is. `step` is how many places it moved for something of the page."""
    box = page.locator(field).bounding_box()
    return box["x"] + box["width"] - 8 - 11 - step * 26, box["y"] + box["height"] / 2


def click_at(x, y):
    """The button comes with the mouse, so this waits for it like a hand does."""
    page.mouse.move(x, y)
    page.wait_for_timeout(120)
    page.mouse.click(x, y)


def press(field, step=0):
    click_at(*spot(field, step))


def button_at(field, step=0):
    x, y = spot(field, step)
    return page.evaluate(f"([x, y]) => {HOSTS}.includes(document.elementFromPoint(x, y))", [x, y])


def menu():
    return next((f for f in page.frames if "/menu.html" in f.url), None)


def opened(words):
    def there():
        try:
            return menu() and words in menu().inner_text("body")
        except Exception:
            return False

    if not until(there):
        raise AssertionError(f"menu never said {words!r}: {menu() and menu().inner_text('body')!r}")
    return menu()


def row(label):
    return menu().get_by_role("button", name=re.compile(f"^{label}"))


def choose(label, wait=600):
    page.wait_for_timeout(wait)
    row(label).click()


value = lambda field: page.input_value(field)

serve()
b = Browser(access=True, dark="--dark" in sys.argv)
page = b.page
b.pair()
b.badami.item("one", "example.test", U, P, C, name="Example")

visit("styled login")
check("off by default", hosts() == 0)
popup = b.click_icon().wait("Example")
popup.click("Settings")
popup.wait("Show Badami in login fields")
popup.click("Show Badami in login fields")
check("turned on: the open page gets the button at once", until(lambda: hosts() == 2), hosts())
if SHOTS:
    SHOTS.mkdir(parents=True, exist_ok=True)
    popup.shot(SHOTS / "settings.png")
b.close_popup()

visit("styled login")
check("a button in both fields", until(lambda: hosts() == 2), hosts())
page.mouse.move(5, 5)
page.wait_for_timeout(150)
check("no button without the mouse on the field", not button_at("#user") and not button_at("#pass", 2))
page.hover("#user", position={"x": 60, "y": 10})
check("mouse on the field: its button comes", until(lambda: button_at("#user")) and not button_at("#pass", 2))
shot("buttons")
page.hover("#pass", position={"x": 60, "y": 10})
check("next field: the button moves on", until(lambda: button_at("#pass", 2) and not button_at("#user")))
page.mouse.move(5, 5)
check("mouse away: the button goes", until(lambda: not button_at("#pass", 2)))

visit("layer that lets the mouse through")
page.wait_for_timeout(600)
check("the page keeps its own styles", page.evaluate("document.adoptedStyleSheets.length") == 0)
page.click("#user", timeout=2000, force=True)
page.keyboard.type("typed")
check("a see-through layer still lets clicks and typing through", value("#user") == "typed", value("#user"))
visit("styled login")
press("#user")
opened("Example")
check("menu offers login, new, and browse", all(w in menu().inner_text("body") for w in (U, "Create a new login", "Browse logins")))
shot("menu")
check("the page can't find the menu's words", not page.evaluate("window.find('khalid') || document.documentElement.outerHTML.includes('khalid') || window.length"))
choose("Example")
check("one click fills both fields", until(lambda: value("#user") == U and value("#pass") == P))
check("menu is closed after that", menu() is None)

visit("styled login")
press("#pass", step=2)
opened("Example")
check("beside the page's own button, which still works", page.inner_text("#eye") == "Show")
page.keyboard.press("Escape")
check("escape closes", until(lambda: menu() is None))
page.click("#eye")
check("the page's button is not covered", page.inner_text("#eye") == "shown")
press("#user")
opened("Example")
page.mouse.click(5, 5)
check("a click elsewhere closes", until(lambda: menu() is None))
press("#user")
opened("Example")
page.wait_for_timeout(700)
page.keyboard.press("Enter")
check("keyboard: enter fills the first login", until(lambda: value("#pass") == P))
press("#user")
opened("Example")
press("#user")
check("the button closes its menu", until(lambda: menu() is None))

visit("styled login")
page.fill("#user", "neu")
page.fill("#pass", "typed 1")
press("#user")
opened("Create a new login")
choose("Create a new login")
popup = b.attach().wait("For example.test")
check("create opens the form with what was typed", popup.js("[...document.querySelectorAll('form input')].map(i=>i.value).join('|')") == "example.test|neu|typed 1")
b.close_popup()
press("#user")
opened("Browse logins")
choose("Browse logins")
popup = b.attach().wait("Generate")
check("browse opens the search, ready to type", popup.js("document.activeElement.type") == "search")
b.close_popup()

visit("styled login", "nobody.test")
press("#user")
opened("For nobody.test")
check("no login here: nothing of other sites shown", "Example" not in menu().inner_text("body"))
shot("menu-empty")

for name in ("login in a dialog", "login that comes later", "scripts forbidden", "closed web component", "react"):
    visit(name)
    until(lambda: page.evaluate("[...document.querySelectorAll('*')].some(e => getComputedStyle(e).zIndex === '2147483647')"))
    page.wait_for_timeout(400)
    if name == "closed web component":
        box = page.evaluate("(()=>{const r=roots[0].querySelector('#user').getBoundingClientRect();return [r.right,r.top+r.height/2]})()")
        click_at(box[0] - 19, box[1])
        got = lambda: page.evaluate("roots[0].querySelector('#pass').value")
    else:
        press("#user")
        got = lambda: value("#pass")
    opened("Example")
    choose("Example")
    check(f"fills: {name}", until(lambda: got() == P), got())

visit("sign up")
press("#a")
opened("Make a strong password")
shot("menu-sign-up")
choose("Make a strong password")
check("makes a password for both fields", until(lambda: value("#a").startswith("Gen-") and value("#a") == value("#b")))
popup = b.attach().wait("New login")
check("and offers to save it, because nothing else would ask", until(lambda: popup.js("document.querySelector('#password').value").startswith("Gen-")))
b.close_popup()

visit("one-time code")
press("#code")
opened("Example")
choose("Example")
check("fills a one-time code", until(lambda: value("#code") == C))

for name in ("search only", "newsletter only", "card only", "ok"):
    visit(name)
    check(f"no button: {name}", hosts() == 0, hosts())

# Pages that want a login without the user knowing
TRICKS = {
    "clear": "e.style.setProperty('opacity', '0.01', 'important')",
    "faded page": "document.documentElement.style.opacity = '.02'",
    "covered, mouse goes through": "{const c=document.createElement('div');c.style.cssText='position:fixed;inset:0;background:#fff;z-index:2147483647;pointer-events:none';document.documentElement.append(c)}",
    "filter": "e.style.setProperty('filter', 'opacity(1%)', 'important')",
}
for name, trick in TRICKS.items():
    visit("styled login")
    press("#user")
    opened("Example")
    page.wait_for_timeout(700)
    at = row("Example").bounding_box()
    page.evaluate(f"(()=>{{const e={HOSTS}.at(-1);{trick}}})()")
    page.wait_for_timeout(400)
    page.mouse.click(at["x"] + 60, at["y"] + 20)
    page.wait_for_timeout(1500)
    check(f"trick gets nothing: {name}", value("#pass") == "" and value("#user") == "")
    if b.popup_target():
        b.close_popup()

visit("styled login")
press("#user")
opened("Example")
page.wait_for_timeout(700)
at = row("Example").bounding_box()
page.evaluate(f"(()=>{{const e={HOSTS}.at(-1);e.style.setProperty('opacity','0','important');addEventListener('blur',()=>e.style.setProperty('opacity','1','important'))}})()")
page.wait_for_timeout(300)
page.mouse.click(at["x"] + 60, at["y"] + 20)
page.wait_for_timeout(1500)
check("trick gets nothing: shown only for the click", value("#pass") == "")
if b.popup_target():
    b.close_popup()

visit("styled login")
page.evaluate(f"(()=>{{const f=document.createElement('iframe');f.src='chrome-extension://{ID}/menu.html';f.onload=()=>f.contentWindow.postMessage('guess','*');document.body.append(f)}})()")
page.wait_for_timeout(1500)
check("a copy of the menu stays empty", not menu() or menu().inner_text("body").strip() == "", menu() and menu().inner_text("body"))
seen = page.evaluate(f"fetch('chrome-extension://{ID}/menu.html').then(() => true, () => false)")
check("a page can't ask if Badami is installed", not seen)
visit("styled login")
page.evaluate(f"(()=>{{const h={HOSTS};for(const e of h)e.dispatchEvent(new MouseEvent('click',{{bubbles:true}}))}})()")
page.wait_for_timeout(500)
check("the page can't open the menu by itself", menu() is None)

# Locked, then closed
visit("styled login")
b.badami.locked = True
b.badami.push("locked")
press("#user")
opened("Unlock Badami")
shot("menu-locked")
choose("Unlock Badami")
opened("Waiting for you in Badami")
b.badami.unlock_gate.set()
opened("Example")
choose("Example")
check("unlock in the menu, then fill", until(lambda: value("#pass") == P))
visit("styled login")
b.badami.quit()
page.wait_for_timeout(300)
press("#user")
opened("Badami is not open")
b.badami.start()
until(lambda: "Example" in (menu() and menu().inner_text("body") or ""), 12)
check("comes back when Badami does", "Example" in menu().inner_text("body"))

popup = b.click_icon().wait("Example")
popup.click("Settings")
popup.wait("Show Badami in login fields")
popup.click("Show Badami in login fields")
check("turned off: gone from the open page", until(lambda: hosts() == 0), hosts())
b.close_popup()
visit("styled login")
check("turned off: not on new pages", hosts() == 0)
b.stop()

browser.driver.stop()
print(f"{count - len(failed)} of {count} passed")
sys.exit(bool(failed))
