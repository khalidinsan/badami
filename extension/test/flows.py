"""Pairing, locking, losing the connection, saving, the shortcut, the menu, and the mark on the icon."""

import sys
import time
from pathlib import Path
from urllib.parse import quote

import browser
from browser import Browser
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


def until(what, seconds=6):
    end = time.time() + seconds
    while time.time() < end:
        if result := what():
            return result
        browser_now.page.wait_for_timeout(50)
    return False


def url(name, host="example.test", scheme="https"):
    return f"{scheme}://{host}/{quote(name)}"


def shot(popup, name):
    if SHOTS:
        SHOTS.mkdir(parents=True, exist_ok=True)
        popup.shot(SHOTS / f"{name}.png")


serve()

# Connection

b = browser_now = Browser()
b.badami.paired = False
b.badami.item("one", "example.test", U, P, C, name="Example", favorite=True)
page = b.page
page.goto(url("login"))
good = b.host_file.read_text()

b.host_file.unlink()
popup = b.click_icon().wait("Set up Badami")
shot(popup, "not-installed")
b.host_file.write_text(good)
popup.wait("Connect to Badami")
check("notices by itself that Badami is set up", True)
shot(popup, "not-paired")
b.badami.refuse_pairing = True
popup.click("Connect")
popup.wait("Check the number")
digits = popup.js("document.querySelector('.digits').textContent")
until(lambda: b.badami.asked("pair"))
check("same six digits here and in Badami", len(digits) == 6 and digits.isdigit() and b.badami.asked("pair")[-1]["code"] == digits)
shot(popup, "pairing")
b.close_popup()
popup = b.click_icon().wait("Check the number")
check("pairing goes on when the popup closes", popup.js("document.querySelector('.digits').textContent") == digits)
b.badami.pair_gate.set()
popup.wait("You said no in Badami.")
shot(popup, "pairing-refused")
b.badami.refuse_pairing = False
popup.click("Connect")
popup.wait("Example")
check("paired", b.worker.evaluate("async () => (await chrome.storage.local.get('token')).token") == b.badami.token)
shot(popup, "ready")

b.badami.locked = True
b.badami.push("locked")
popup.wait("Badami is locked")
check("locks while the popup is open", "Example" not in popup.text())
shot(popup, "locked")
popup.click("Unlock")
popup.wait("Waiting for you in Badami")
until(lambda: b.badami.asked("unlock"))
check("tells Badami which site it is for", b.badami.asked("unlock")[-1].get("url") == url("login"))
shot(popup, "unlocking")
b.badami.unlock_gate.set()
popup.wait("Example")
check("shows logins after unlocking", True)

b.badami.quit()
popup.wait("Badami is not open")
shot(popup, "not-running")
b.badami.start()
popup.wait("Example", 12)
check("comes back when Badami does", True)

b.badami.delay["hello"] = 1.2
popup = b.click_icon().wait("Asking Badami")
shot(popup, "loading")
b.badami.delay.clear()

# The worker can stop at any time
popup.wait("Example")
b.close_popup()
workers = [t for t in b.cdp.send("Target.getTargets")["targetInfos"] if t["type"] == "service_worker"]
b.cdp.send("Target.closeTarget", {"targetId": workers[0]["targetId"]})
time.sleep(0.5)
popup = b.click_icon().wait("Example")
popup.key("Enter", 13)
check("works after the worker was stopped", until(lambda: page.input_value("#pass") == P))

b.badami.token = "other"
popup = b.click_icon().wait("Connect to Badami")
check("forgets a token that Badami removed", True)
b.stop()

# With access to all sites

b = browser_now = Browser(access=True)
page = b.page
b.pair()
b.badami.item("one", "example.test", U, P, C, name="Example")
page.goto(url("login"))
popup = b.click_icon().wait("Example")
popup.click("Settings")
popup.wait("Offer to save logins")
popup.click("Offer to save logins")
until(lambda: popup.js("document.querySelectorAll('[role=switch]')[0].checked"))
popup.click("Number on the icon")
registered = "async () => (await chrome.scripting.getRegisteredContentScripts()).length"
check("the switch puts the watching script on pages", until(lambda: b.worker.evaluate(registered) == 1))
b.close_popup()

page.goto(url("login"))
check("one login: number on the icon", until(lambda: b.badge() == "1"), b.badge())
b.press_shortcut()
check("one login: shortcut fills", until(lambda: page.input_value("#pass") == P))
page.goto(url("one-time code"))
b.menu("fill")
check("menu fills the code", until(lambda: page.input_value("#code") == C))
page.goto(url("login", "nobody.test"))
b.press_shortcut()
popup = b.attach().wait("No login for nobody.test yet")
shot(popup, "nothing-for-this-page")
b.close_popup()
page.goto(url("ok"))
b.press_shortcut()
popup = b.attach().wait("No login fields found on this page.")
check("says when there is nothing to fill", True)
shot(popup, "no-fields")
b.close_popup()

b.badami.item("two", "example.test", "second@example.test", "Other pass 1", name="Example, second")
page.goto(url("two steps"))
check("two logins: number on the icon", until(lambda: b.badge() == "2"), b.badge())
b.press_shortcut()
popup = b.attach().wait("More than one login fits")
check("two logins: shortcut fills nothing", page.input_value("#user") == "")
shot(popup, "pick-one")
popup.key("ArrowDown", 40)
popup.key("ArrowDown", 40)
popup.key("Enter", 13)
check("arrow keys pick the second one", until(lambda: page.input_value("#user") == "second@example.test"))
until(lambda: b.popup_target() is None)
page.click("button")
page.wait_for_selector("#pass")
b.press_shortcut()
check("second step: the shortcut takes the same login", until(lambda: page.input_value("#pass") == "Other pass 1"))
page.click("button")
page.wait_for_timeout(3500)
check("known login: no question", b.badge() != "+", b.badge())
b.badami.items.pop()


def log_in(name, user, password, host="example.test", first="#user", button="button"):
    page.goto(url(name, host))
    if user is not None:
        page.fill(first, user)
    if name == "two steps":
        page.click("button")
        page.wait_for_selector("#pass")
    page.fill("#pass", password)
    page.click(button)


def asks():
    return until(lambda: b.badge() == "+", 7)


for name, button in {"post login": "button", "two steps": "button", "fetch login": "#go"}.items():
    log_in(name, "neu@shop.test", "Fresh one 9", "shop.test", button=button)
    check(f"asks to save: {name}", asks(), b.badge())
    popup = b.click_icon().wait("Save this login?")
    check(f"knows the username: {name}", popup.js("document.querySelectorAll('.ask input')[1].value") == "neu@shop.test")
    check(f"popup never holds the password: {name}", "Fresh one 9" not in popup.js("document.documentElement.outerHTML"))
    if name == "post login":
        shot(popup, "save")
    if name != "fetch login":
        popup.click("Not now")
        until(lambda: "Save this login?" not in popup.text())
        check(f"not now ends the question: {name}", until(lambda: b.badge() != "+"))
    else:
        popup.click("Save")
        popup.wait("Saved in Badami.")
        check("saved with host, name and password", b.badami.items[-1]["host"] == "shop.test" and b.badami.items[-1]["password"] == "Fresh one 9" and b.badami.items[-1]["username"] == "neu@shop.test")
    b.close_popup()

    log_in(name, "neu@shop.test", "bad password", "shop.test", button=button)
    page.wait_for_timeout(3600)
    check(f"wrong password: no question: {name}", b.badge() != "+", b.badge())

log_in("post login", U, "New password 7")
check("asks to update", asks())
popup = b.click_icon().wait("Update the password?")
shot(popup, "update")
popup.click("Update")
popup.wait("Password updated in Badami.")
check("updated the same login", b.badami.items[0]["password"] == "New password 7" and b.badami.asked("save")[-1]["itemId"] == "one")
b.close_popup()

page.goto(url("change page"))
page.fill("#old", "New password 7")
page.fill("#new", "Even newer 8")
page.fill("#rep", "Even newer 8")
page.click("button")
check("password change without a username asks to update", asks())
popup = b.click_icon().wait("Update the password?")
popup.click("Update")
popup.wait("Password updated in Badami.")
check("changed password stored", b.badami.items[0]["password"] == "Even newer 8")
b.close_popup()

b.badami.item("two", "example.test", "second@example.test", "Other pass 1", name="Example, second")
page.goto(url("change page"))
page.fill("#old", "Other pass 1")
page.fill("#new", "Second new 5")
page.click("button")
asks()
popup = b.click_icon().wait("Whose password is it?")
shot(popup, "whose")
popup.click("second@example.test")
popup.wait("Password updated in Badami.")
check("updates the login that the user picks", b.badami.items[-1]["password"] == "Second new 5" and b.badami.items[0]["password"] == "Even newer 8")
b.close_popup()

# Turned off in Badami
log_in("post login", "off@shop.test", "Off one 1", "shop.test")
check("a question is open before the switch in Badami", asks())
b.badami.switch_offer(False)
check("turned off in Badami: the open question goes away", until(lambda: b.badge() != "+"))
check("turned off in Badami: no script on new pages", until(lambda: b.worker.evaluate(registered) == 0))
popup = b.click_icon().wait("shop.test")
check("turned off in Badami: nothing left to save", "Save this login?" not in popup.text())
popup.click("Settings")
popup.wait("Turned off in the settings of Badami.")
b.close_popup()

b.badami.switch_offer(True)
until(lambda: b.worker.evaluate(registered) == 1)
page.goto(url("post login", "shop.test"))
page.fill("#user", "off@shop.test")
page.fill("#pass", "Off one 2")
b.worker.evaluate("() => { globalThis.caught = []; chrome.runtime.onMessage.addListener(m => { caught.push(m.type) }) }")
b.badami.switch_offer(False)
until(lambda: b.worker.evaluate(registered) == 0)
page.wait_for_timeout(300)
asked = len(b.badami.asked("checkLogin"))
page.click("button")
page.wait_for_timeout(2500)
caught = b.worker.evaluate("() => caught")
check("turned off in Badami: a page that was open sends nothing", "submitted" not in caught, caught)
check("turned off in Badami: no login is checked", len(b.badami.asked("checkLogin")) == asked and b.badge() != "+")
page.goto(url("login", "byhand.test"))
page.fill("#user", "me")
page.fill("#pass", "by hand 1")
popup = b.click_icon().wait("No login for byhand.test yet")
popup.click("New login")
popup.wait("For byhand.test")
popup.click("Save in Badami")
popup.wait("Saved in Badami.")
check("turned off in Badami: saving by hand works", b.badami.items[-1]["password"] == "by hand 1")
b.close_popup()

# The switch changes while Badami and the browser are not connected
b.badami.quit()
b.badami.offer = True
b.badami.start()
check("the switch is read again after Badami was closed", until(lambda: b.worker.evaluate(registered) == 1, 12))

# Locked when the question comes up
b.badami.locked = True
b.badami.unlock_gate.set()
log_in("post login", "late@shop.test", "Late one 3", "shop.test")
page.wait_for_timeout(2500)
popup = b.click_icon().wait("Unlock to save the login for shop.test")
shot(popup, "locked-save")
popup.click("Unlock")
popup.wait("Save this login?")
popup.click("Never for this site")
until(lambda: "Save this login?" not in popup.text())
settings = b.worker.evaluate("async () => JSON.stringify(await chrome.storage.local.get())")
check("never for this site is remembered, without the password", "shop.test" in settings and "Late one 3" not in settings, settings)
popup.click("Settings")
popup.wait("Never asks on")
shot(popup, "settings")
b.close_popup()
log_in("post login", "late@shop.test", "Late one 4", "shop.test")
page.wait_for_timeout(2500)
check("does not ask there again", b.badge() != "+")

# Generator and new login
page.goto(url("login beside sign up"))
page.click("#a")
b.menu("generate")
check("menu fills a new password twice", until(lambda: page.input_value("#a").startswith("Gen-") and page.input_value("#a") == page.input_value("#b")))
popup = b.click_icon().wait("Example")
popup.click("Generate")
popup.wait("Gen-")
shot(popup, "generator")
popup.click("Copy")
popup.wait("Password copied. Clears in 30 seconds.")
check("Badami copies, not the browser", b.badami.asked("copy")[-1].get("value", "").startswith("Gen-"))
popup.key("Escape", 27)
popup.wait("For example.test")
popup.click("Password")
popup.wait("Password copied.")
check("copies by field", b.badami.asked("copy")[-1].get("field") == "password")
shot(popup, "copied")
popup.js("document.querySelector('.search input').focus()")
popup.type("shop")
popup.wait("Open website")
check("search finds other sites, without Fill", popup.js("[...document.querySelectorAll('.does')].map(e=>e.innerText).join()") == "Open website")
shot(popup, "search")
popup.type("zzz")
popup.wait("Nothing found")
shot(popup, "search-empty")
b.close_popup()

page.goto(url("login", "fresh.test"))
page.fill("#user", "me")
page.fill("#pass", "typed by hand")
popup = b.click_icon().wait("No login for fresh.test yet")
shot(popup, "empty")
popup.click("New login")
popup.wait("For fresh.test")
shot(popup, "new-login")
popup.click("Save in Badami")
popup.wait("Saved in Badami.")
check("new login takes what was typed on the page", b.badami.items[-1]["password"] == "typed by hand" and b.badami.items[-1]["username"] == "me")
b.close_popup()

page.goto(url("login", scheme="http"))
popup = b.click_icon().wait("not encrypted")
shot(popup, "http")
b.close_popup()
page.goto(url("sends to http"))
popup = b.click_icon().wait("Fill")
popup.key("Enter", 13)
popup.wait("without encryption")
shot(popup, "refused")
b.close_popup()

page.goto(url("evil parent", "evil.test"))
popup = b.click_icon().wait("In a frame from example.test")
check("names the frame's host as the place it fills", "Fills on example.test" in popup.text())
shot(popup, "frame")

b.close_popup()
page.goto(url("evil parent", "evil.test"))
b.press_shortcut()
popup = b.attach().wait("The login fields belong to example.test")
check("shortcut never fills a frame of another site by itself", page.frames[1].input_value("#pass") == "")
shot(popup, "frame-shortcut")

everything = b.worker.evaluate("async () => JSON.stringify([await chrome.storage.local.get(), await chrome.storage.session.get()])")
check("no secret in storage", not any(i["password"] in everything for i in b.badami.items), everything)
b.stop()

if SHOTS:
    b = browser_now = Browser(dark=True)
    b.pair()
    b.badami.item("one", "example.test", U, P, C, name="Example", favorite=True)
    b.badami.item("two", "example.test", "second@example.test", P, name="Example, second")
    b.page.goto(url("login"))
    popup = b.click_icon().wait("second@")
    shot(popup, "dark-ready")
    popup.click("Generate")
    popup.wait("Gen-")
    shot(popup, "dark-generator")
    popup.key("Escape", 27)
    popup.click("Settings")
    popup.wait("Offer to save")
    shot(popup, "dark-settings")
    b.badami.locked = True
    b.badami.push("locked")
    popup.wait("Badami is locked")
    shot(popup, "dark-locked")
    b.close_popup()
    b.badami.locked = False
    b.page.goto(url("evil parent", "evil.test"))
    popup = b.click_icon().wait("Allow on example.test")
    shot(popup, "dark-allow-frame")
    b.stop()

browser.driver.stop()
print(f"{count - len(failed)} of {count} passed")
sys.exit(bool(failed))
