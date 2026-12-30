"""The extension with the real host program and Badami's real link, vault and database, with a fake keychain.

Build both first: `cargo build` and `cargo test --lib --no-run` in src-tauri. Then:
`python3 real.py <target/debug/deps/badami_lib-...>`
"""

import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import quote

import browser
from browser import HERE, Browser
from pages import P, U, serve

HOST = HERE.parent.parent / "src-tauri/target/debug/badami"
failed = []


def check(name, condition, detail=""):
    print("ok  " if condition else "FAIL", name, "" if condition else detail, flush=True)
    if not condition:
        failed.append(name)


class RealBadami:
    def __init__(self, folder, items):
        env = {**os.environ, "BADAMI_TEST_APP": str(folder), "BADAMI_TEST_ITEMS": json.dumps(items)}
        self.process = subprocess.Popen(
            [sys.argv[1], "--ignored", "--exact", "--nocapture", "browser::tests::app_for_a_script"],
            env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
        )
        self.said = queue.Queue()
        self.seen = []
        threading.Thread(target=self.read, daemon=True).start()
        self.ids = {}
        for _ in items:
            item = self.event("item")
            self.ids[item["name"]] = item["id"]
        self.event("ready")

    def read(self):
        for line in self.process.stdout:
            if line.startswith("@"):
                self.said.put(json.loads(line[1:]))

    def event(self, name, seconds=15):
        end = time.time() + seconds
        while time.time() < end:
            for message in self.seen:
                if message["event"] == name and (message["value"] or name == "done"):
                    self.seen.remove(message)
                    return message["value"]
            try:
                self.seen.append(self.said.get(timeout=0.1))
            except queue.Empty:
                pass
        raise AssertionError(f"Badami never said {name}: {self.seen}")

    def tell(self, words):
        self.process.stdin.write(words + "\n")
        self.process.stdin.flush()
        return self.event("done")


def url(name, host="example.test", scheme="https"):
    return f"{scheme}://{host}/{quote(name)}"


def until(what, seconds=8):
    end = time.time() + seconds
    while time.time() < end:
        if what():
            return True
        page.wait_for_timeout(50)
    return False


folder = Path(tempfile.mkdtemp(prefix="be"))
app = RealBadami(folder, [["Example", U, P, "https://example.test", "totp"], ["Tenant", U, "other tenant", "https://me.github.io"]])
start = folder / "host"
start.write_text(f"#!/bin/sh\nBADAMI_BROWSER_FOLDER='{folder / 'browser'}' exec '{HOST}' \"$@\"\n")
start.chmod(0o755)
serve()
b = Browser(access=True, host=start)
b.store(settings=dict(offerToSave=True, showCount=True, neverSave=[]))
b.worker.evaluate("() => chrome.scripting.registerContentScripts([{id: 'watch', js: ['watch.js'], matches: ['https://*/*', 'http://*/*'], allFrames: true, runAt: 'document_idle'}])")
page = b.page
try:
    page.goto(url("login"))
    popup = b.click_icon().wait("Connect to Badami")
    popup.click("Connect")
    question = app.event("pairing")
    popup.wait("Check the number")
    check("same digits on both sides", question["code"] == popup.js("document.querySelector('.digits').textContent"), question)
    app.tell("accept")
    popup.wait("Example")
    check("pairs and lists only what fits", "Tenant" not in popup.text())

    app.tell("lock")
    popup.wait("Badami is locked")
    check("locks while the popup is open", U not in popup.text())
    popup.click("Unlock")
    asked = app.event("unlock")
    check("Badami knows which site it is for", "example.test" in json.dumps(asked), asked)
    app.tell("unlock")
    popup.wait("Example")
    popup.key("Enter", 13)
    check("unlocks and fills", until(lambda: page.input_value("#pass") == P and page.input_value("#user") == U))

    page.goto(url("one-time code"))
    b.press_shortcut()
    check("fills a real code", until(lambda: len(page.input_value("#code")) == 6 and page.input_value("#code").isdigit()), page.input_value("#code"))

    page.goto(url("login", scheme="http"))
    popup = b.click_icon().wait("No login for")
    check("nothing on http", page.input_value("#pass") == "")
    b.close_popup()

    page.goto(url("post login", "shop.test"))
    page.fill("#user", "neu@shop.test")
    page.fill("#pass", "Fresh öne 9")
    page.click("button")
    check("asks to save", until(lambda: b.badge() == "+"), b.badge())
    popup = b.click_icon().wait("Save this login?")
    popup.click("Save")
    popup.wait("neu@shop.test")
    page.goto(url("login", "shop.test"))
    b.close_popup()
    b.press_shortcut()
    check("the saved login fills again", until(lambda: page.input_value("#pass") == "Fresh öne 9"), page.input_value("#pass"))

    page.goto(url("change page", "shop.test"))
    page.fill("#old", "Fresh öne 9")
    page.fill("#new", "Changed 10")
    page.fill("#rep", "Changed 10")
    page.click("button")
    check("asks to update", until(lambda: b.badge() == "+"), b.badge())
    popup = b.click_icon().wait("Update the password?")
    popup.click("Update")
    popup.wait("Password updated in Badami.")
    page.goto(url("login", "shop.test"))
    b.close_popup()
    b.press_shortcut()
    check("the new password fills", until(lambda: page.input_value("#pass") == "Changed 10"), page.input_value("#pass"))

    registered = "async () => (await chrome.scripting.getRegisteredContentScripts()).length"
    app.tell("no-offer")
    check("Badami's switch takes the script off the pages", until(lambda: b.worker.evaluate(registered) == 0))
    page.goto(url("post login", "shop.test"))
    page.fill("#user", "off@shop.test")
    page.fill("#pass", "Off one 1")
    page.click("button")
    page.wait_for_timeout(3000)
    check("no question while it is off", b.badge() != "+", b.badge())
    app.tell("offer")
    check("Badami's switch brings the script back", until(lambda: b.worker.evaluate(registered) == 1))

    page.goto(url("login"))
    popup = b.click_icon().wait("Example")
    popup.click("Generate")
    check("generates", until(lambda: len(popup.js("document.querySelector('.made').textContent")) == 20))
    popup.key("Escape", 27)
    popup.wait("Example")

    app.tell("stop")
    popup.wait("Badami is not open")
    check("says when Badami quits", U not in popup.text())
    app.tell("start")
    popup.wait("Example", 15)
    popup.key("Enter", 13)
    check("fills after Badami returns", until(lambda: page.input_value("#pass") == P))

    until(lambda: b.popup_target() is None)
    app.tell("forget")
    popup = b.click_icon().wait("Connect to Badami")
    stored = b.worker.evaluate("async () => JSON.stringify([await chrome.storage.local.get(), await chrome.storage.session.get()])")
    check("a removed browser keeps nothing", "token" not in stored and P not in stored, stored)
finally:
    b.stop()
    app.process.stdin.write("quit\n")
    app.process.stdin.flush()
    app.process.wait(15)
    shutil.rmtree(folder, ignore_errors=True)
browser.driver.stop()
print("FAILED" if failed else "all ok", failed)
sys.exit(bool(failed))
