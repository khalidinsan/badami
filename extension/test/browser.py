"""A Chromium with the extension in it, its real toolbar popup, and a Badami made for the tests."""

import base64
import json
import os
import shutil
import socket
import stat
import sys
import tempfile
import threading
import time
from pathlib import Path

from pages import PORTS
from playwright.sync_api import sync_playwright

HERE = Path(__file__).parent
BUILT = HERE.parent.parent / "src-tauri/resources/browser-extension/chromium"
ID = "igmmgjjflcpbpalnfibdpncchgejhgkc"
HOST_NAME = "com.khalid.badami.browser"


class FakeBadami:
    """Answers like Badami does. Tests change its fields and read `log`."""

    def __init__(self, folder: Path):
        self.path = str(folder / "host.sock")
        self.token = "t" * 43
        self.paired = True
        self.locked = False
        self.offer = True
        self.refuse_pairing = False
        self.items = []
        self.log = []
        self.delay = {}
        self.unlock_gate = threading.Event()
        self.pair_gate = threading.Event()
        self.links = []
        self.server = None
        self.start()

    def item(self, id, host, username="khalid", password="S3cret pässword", code=None, name=None, scheme="https", favorite=False):
        self.items.append(dict(id=id, name=name or host, username=username, password=password, host=host, code=code, scheme=scheme, favorite=favorite))

    def start(self):
        if os.path.exists(self.path):
            os.unlink(self.path)
        self.server = socket.socket(socket.AF_UNIX)
        self.server.bind(self.path)
        self.server.listen()
        threading.Thread(target=self.accept, args=(self.server,), daemon=True).start()

    def quit(self):
        self.server.close()
        os.unlink(self.path)
        for link in self.links:
            try:
                link.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        self.links = []

    def accept(self, server):
        while True:
            try:
                link, _ = server.accept()
            except OSError:
                return
            self.links.append(link)
            threading.Thread(target=self.serve, args=(link,), daemon=True).start()

    def push(self, event):
        for link in self.links:
            link.sendall(json.dumps({"event": event}).encode() + b"\n")

    def switch_offer(self, on):
        self.offer = on
        for link in self.links:
            link.sendall(json.dumps({"event": "settings", "offerToSave": on}).encode() + b"\n")

    def serve(self, link):
        link.sendall(json.dumps({"event": "locked" if self.locked else "unlocked"}).encode() + b"\n")
        try:
            for line in link.makefile("rb"):
                request = json.loads(line)
                threading.Thread(target=self.reply, args=(link, request), daemon=True).start()
        except OSError:
            pass

    def reply(self, link, request):
        self.log.append(request)
        time.sleep(self.delay.get(request["type"], 0))
        try:
            answer = {"ok": True, **(self.answer(request) or {})}
        except Refused as error:
            answer = {"ok": False, "error": {"code": error.code, "message": error.message}}
        try:
            link.sendall(json.dumps({"id": request["id"], **answer}).encode() + b"\n")
        except OSError:
            pass

    @staticmethod
    def split(url):
        scheme, rest = url.split("://", 1)
        return scheme, rest.split("/", 1)[0]

    def fits(self, item, url):
        scheme, host = self.split(url)
        return item["host"] == host and not (item["scheme"] == "https" and scheme == "http")

    @staticmethod
    def shown(item):
        return dict(id=item["id"], name=item["name"], username=item["username"], url=f"{item['scheme']}://{item['host']}", hasTotp=bool(item["code"]), favorite=item["favorite"])

    def answer(self, r):
        kind = r["type"]
        known = self.paired and r.get("token") == self.token
        if kind == "hello":
            return dict(appVersion="1.20.0", paired=known, locked=self.locked, offerToSave=self.offer)
        if kind == "pair":
            self.pair_gate.wait(20)
            if self.refuse_pairing:
                raise Refused("denied", "You said no in Badami.")
            self.paired = True
            return dict(token=self.token)
        if not known:
            raise Refused("not_paired", "This browser is not connected.")
        if kind == "status":
            return dict(locked=self.locked, touchId=False, offerToSave=self.offer)
        if kind == "unlock":
            self.unlock_gate.wait(20)
            self.locked = False
            self.push("unlocked")
            return {}
        if kind == "checkLogin" and not self.offer:
            raise Refused("denied", "Turned off.")
        if self.locked:
            raise Refused("locked", "Badami is locked.")
        if kind == "logins":
            return dict(items=[self.shown(i) for i in self.items if self.fits(i, r["url"])])
        if kind == "search":
            q = r["query"].lower()
            return dict(items=[self.shown(i) for i in self.items if q in (i["name"] + (i["username"] or "")).lower()][:30])
        if kind == "generate":
            return dict(password="Gen-" + "x7Q!" * ((r["options"]["length"] - 4) // 4))
        if kind == "copy":
            return dict(clearsInSeconds=30)
        if kind == "open":
            return {}
        if kind == "checkLogin":
            here = [i for i in self.items if self.fits(i, r["url"])]
            mine = [i for i in here if i["username"] == r["username"]] if r["username"] else here
            if len(mine) != 1:
                return dict(result="new")
            same = mine[0]["password"] == r["password"]
            return dict(result="same" if same else "changed", itemId=mine[0]["id"], name=mine[0]["name"])
        if kind == "save":
            if r.get("itemId"):
                item = next(i for i in self.items if i["id"] == r["itemId"])
                if not self.fits(item, r["url"]):
                    raise Refused("no_match", "Not this site.")
                item["password"] = r["password"]
                return dict(itemId=item["id"])
            scheme, host = self.split(r["url"])
            self.item(f"new{len(self.items)}", host, r["username"], r["password"], name=r["name"], scheme=scheme)
            return dict(itemId=self.items[-1]["id"])
        item = next((i for i in self.items if i["id"] == r["itemId"]), None)
        if not item:
            raise Refused("not_found", "This login is gone.")
        if not self.fits(item, r["url"]):
            raise Refused("no_match", "This login does not belong to this site.")
        if kind == "fill":
            return dict(username=item["username"] or "", password=item["password"], **({"totp": item["code"]} if item["code"] else {}))
        if kind == "totp":
            if not item["code"]:
                raise Refused("not_found", "No code.")
            return dict(code=item["code"], remainingSeconds=20, period=30)
        raise Refused("bad_request", kind)

    def asked(self, kind):
        return [r for r in self.log if r["type"] == kind]


class Refused(Exception):
    def __init__(self, code, message):
        self.code, self.message = code, message


class Popup:
    """The real popup of the toolbar icon. Playwright does not see it, so this talks to it directly."""

    def __init__(self, cdp, target, dark):
        self.cdp = cdp
        self.answers = {}
        self.next = 1
        self.session = cdp.send("Target.attachToTarget", {"targetId": target, "flatten": False})["sessionId"]
        cdp.on("Target.receivedMessageFromTarget", self.receive)
        self.dark = dark

    def receive(self, event):
        if event["sessionId"] == self.session:
            message = json.loads(event["message"])
            if "id" in message:
                self.answers[message["id"]] = message

    def send(self, method, **params):
        id = self.next = self.next + 1
        self.cdp.send("Target.sendMessageToTarget", {"sessionId": self.session, "message": json.dumps(dict(id=id, method=method, params=params))})
        until = time.time() + 10
        while id not in self.answers:
            if time.time() > until:
                raise TimeoutError(method)
            self.cdp.send("Target.getTargets")
            time.sleep(0.01)
        answer = self.answers.pop(id)
        if "error" in answer:
            raise RuntimeError(answer["error"])
        return answer["result"]

    def js(self, code):
        result = self.send("Runtime.evaluate", expression=code, awaitPromise=True, returnByValue=True, userGesture=True)
        if "exceptionDetails" in result:
            raise RuntimeError(result["exceptionDetails"])
        return result["result"].get("value")

    def text(self):
        return self.js("document.body?.innerText")

    def wait(self, words, seconds=8):
        until = time.time() + seconds
        while time.time() < until:
            if words in (self.text() or ""):
                return self
            time.sleep(0.05)
        raise AssertionError(f"popup never said {words!r}, it says {self.text()!r}")

    def click(self, label):
        point = self.js(
            "(()=>{const e=[...document.querySelectorAll('button,label.switch')].find(b=>b.offsetParent&&((b.getAttribute('aria-label')||b.innerText).trim().startsWith(%s)));"
            "if(!e)return null;e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()" % json.dumps(label)
        )
        assert point, f"no button {label!r} in {self.text()!r}"
        for kind in ("mousePressed", "mouseReleased"):
            self.send("Input.dispatchMouseEvent", type=kind, x=point[0], y=point[1], button="left", clickCount=1)

    def key(self, key, code=0):
        extra = {"text": "\r"} if key == "Enter" else {}
        self.send("Input.dispatchKeyEvent", type="keyDown", key=key, code=key, windowsVirtualKeyCode=code, **extra)
        self.send("Input.dispatchKeyEvent", type="keyUp", key=key, code=key, windowsVirtualKeyCode=code)

    def type(self, text):
        self.send("Input.insertText", text=text)

    def shot(self, path):
        self.send("Emulation.setEmulatedMedia", features=[{"name": "prefers-color-scheme", "value": "dark" if self.dark else "light"}])
        time.sleep(0.25)
        Path(path).write_bytes(base64.b64decode(self.send("Page.captureScreenshot", format="png")["data"]))


driver = None


class Browser:
    """Start `pages.serve()` first. `access` gives the site permission that the browser would ask the user for."""

    def __init__(self, access=False, host=None, dark=False, headless=True):
        self.folder = Path(tempfile.mkdtemp(prefix="bx"))
        self.extension = BUILT
        if access:
            self.extension = self.folder / "extension"
            shutil.copytree(BUILT, self.extension)
            path = self.extension / "manifest.json"
            manifest = json.loads(path.read_text())
            manifest["host_permissions"] = manifest.pop("optional_host_permissions")
            path.write_text(json.dumps(manifest))
        profile = self.folder / "profile"
        hosts = profile / "NativeMessagingHosts"
        hosts.mkdir(parents=True)
        self.badami = None
        self.host_file = hosts / f"{HOST_NAME}.json"
        if host is None:
            self.badami = FakeBadami(self.folder)
            start = self.folder / "host"
            start.write_text(f"#!/bin/sh\nBADAMI_TEST_SOCKET='{self.badami.path}' exec '{sys.executable}' '{HERE / 'host.py'}'\n")
            start.chmod(start.stat().st_mode | stat.S_IXUSR)
            host = start
        self.host_file.write_text(json.dumps(dict(name=HOST_NAME, description="test", path=str(host), type="stdio", allowed_origins=[f"chrome-extension://{ID}/"])))
        self.dark = dark
        global driver
        driver = driver or sync_playwright().start()
        self.context = driver.chromium.launch_persistent_context(
            str(profile),
            channel="chromium",
            headless=headless,
            ignore_https_errors=True,
            color_scheme="dark" if dark else "light",
            args=[
                f"--load-extension={self.extension}",
                f"--disable-extensions-except={self.extension}",
                "--enable-unsafe-extension-debugging",
                "--ignore-certificate-errors",
                f"--host-resolver-rules=MAP *.test:443 127.0.0.1:{PORTS['https']}, MAP *.test:80 127.0.0.1:{PORTS['http']}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
            ],
        )
        self.worker = self.context.service_workers[0] if self.context.service_workers else self.context.wait_for_event("serviceworker")
        self.cdp = self.context.browser.new_browser_cdp_session()
        self.page = self.context.pages[0]

    def store(self, **values):
        self.worker.evaluate("v => chrome.storage.local.set(v)", values)

    def pair(self):
        self.store(token=self.badami.token)

    def popup_target(self):
        for target in self.cdp.send("Target.getTargets")["targetInfos"]:
            if target["url"].startswith(f"chrome-extension://{ID}/popup.html"):
                return target["targetId"]

    def attach(self, seconds=5):
        until = time.time() + seconds
        while time.time() < until:
            if target := self.popup_target():
                return Popup(self.cdp, target, self.dark)
            time.sleep(0.05)
        raise AssertionError("the popup did not open")

    def click_icon(self, page=None):
        """The same as the user's click: opens the popup and gives access to this tab."""
        page = page or self.page
        page.bring_to_front()
        if self.popup_target():
            self.close_popup()
        tabs = self.cdp.send("Target.getTargets", {"filter": [{"type": "tab"}]})["targetInfos"]
        tab = next(t for t in tabs if t["url"] == page.url)
        self.cdp.send("Extensions.triggerAction", {"id": ID, "targetId": tab["targetId"]})
        return self.attach()

    def close_popup(self):
        self.cdp.send("Target.closeTarget", {"targetId": self.popup_target()})
        while self.popup_target():
            time.sleep(0.02)

    def press_shortcut(self):
        self.worker.evaluate("async () => { const [tab] = await chrome.tabs.query({active: true}); chrome.commands.onCommand.dispatch('fill', tab) }")

    def menu(self, item, frame=0):
        self.worker.evaluate(
            "async ([item, frameId]) => { const [tab] = await chrome.tabs.query({active: true}); chrome.contextMenus.onClicked.dispatch({menuItemId: item, frameId, editable: true}, tab) }",
            [item, frame],
        )

    def badge(self):
        return self.worker.evaluate("async () => { const [tab] = await chrome.tabs.query({active: true}); return chrome.action.getBadgeText({tabId: tab.id}) }")

    def stop(self):
        self.context.close()
        if self.badami and self.badami.server.fileno() >= 0:
            self.badami.quit()
        shutil.rmtree(self.folder, ignore_errors=True)
