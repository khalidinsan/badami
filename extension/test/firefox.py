"""The Firefox build in a real Firefox: `python3 firefox.py /path/to/firefox`. Profile and host are thrown away."""

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import quote

import pages
from browser import HERE, HOST_NAME, FakeBadami

BUILT = HERE.parent.parent / "src-tauri/resources/browser-extension/firefox"
ID = "browser@badami.app"
failed = []


def check(name, condition, detail=""):
    print("ok  " if condition else "FAIL", name, "" if condition else detail, flush=True)
    if not condition:
        failed.append(name)


class Firefox:
    """Speaks Marionette, the remote control that is part of Firefox."""

    def __init__(self, program, folder):
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        profile = folder / "profile"
        profile.mkdir()
        prefs = {
            "marionette.port": port,
            "network.dns.localDomains": "example.test,evil.test,shop.test",
            "browser.shell.checkDefaultBrowser": False,
            "datareporting.policy.dataSubmissionEnabled": False,
            "app.update.enabled": False,
            "browser.aboutwelcome.enabled": False,
            "termsofuse.bypassNotification": True,
            # Says yes to the question for site access
            "extensions.webextOptionalPermissionPrompts": False,
        }
        (profile / "user.js").write_text("".join(f"user_pref({json.dumps(k)}, {json.dumps(v)});\n" for k, v in prefs.items()))
        self.process = subprocess.Popen(
            [program, "--headless", "--marionette", "--no-remote", "--profile", str(profile)],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env={**os.environ, "MOZ_REMOTE_ALLOW_SYSTEM_ACCESS": "1"},
        )
        end = time.time() + 40
        while True:
            try:
                self.line = socket.create_connection(("127.0.0.1", port), 60)
                break
            except OSError:
                if time.time() > end:
                    raise
                time.sleep(0.2)
        self.id = 0
        self.receive()
        self.send("WebDriver:NewSession", {"acceptInsecureCerts": True})

    def receive(self):
        size = b""
        while (c := self.line.recv(1)) != b":":
            size += c
        body = b""
        while len(body) < int(size):
            body += self.line.recv(int(size) - len(body))
        return json.loads(body)

    def send(self, name, params):
        self.id += 1
        text = json.dumps([0, self.id, name, params]).encode()
        self.line.sendall(str(len(text)).encode() + b":" + text)
        _, _, error, result = self.receive()
        if error:
            raise RuntimeError(f"{error['error']}: {error['message']}")
        return result

    def js(self, code, *args, chrome=False):
        self.send("Marionette:SetContext", {"value": "chrome" if chrome else "content"})
        code = f"const done = arguments[arguments.length - 1]; (async (...args) => {{ {code} }})(...arguments).then(done, e => done('ERROR ' + e + e.stack))"
        value = self.send("WebDriver:ExecuteAsyncScript", {"script": code, "args": list(args), "sandbox": "system" if chrome else "default"})["value"]
        if isinstance(value, str) and value.startswith("ERROR "):
            raise RuntimeError(value)
        return value

    def go(self, url):
        self.send("Marionette:SetContext", {"value": "content"})
        self.send("WebDriver:Navigate", {"url": url})


GET = f"const policy = WebExtensionPolicy.getByID('{ID}'); const ext = policy.extension;"
# The popup of the toolbar icon, opened by a click on it
OPEN = GET + """
const {ExtensionParent} = ChromeUtils.importESModule('resource://gre/modules/ExtensionParent.sys.mjs');
const action = ExtensionParent.apiManager.global.browserActionFor(ext);
await action.triggerAction(window); return true"""

def main(program):
    pages.serve()
    folder = Path(tempfile.mkdtemp(prefix="bf"))
    badami = FakeBadami(folder)
    badami.item("one", f"example.test:{pages.PORTS['https']}", pages.U, pages.P, pages.C, name="Example")
    start = folder / "host"
    start.write_text(f"#!/bin/sh\nBADAMI_TEST_SOCKET='{badami.path}' exec '{sys.executable}' '{HERE / 'host.py'}'\n")
    start.chmod(0o755)
    hosts = folder / ("NativeMessagingHosts" if sys.platform == "darwin" else "native-messaging-hosts")
    hosts.mkdir()
    (hosts / f"{HOST_NAME}.json").write_text(json.dumps(dict(name=HOST_NAME, description="test", path=str(start), type="stdio", allowed_extensions=[ID])))

    fox = Firefox(program, folder)
    try:
        # Without this it would look in the user's own folder.
        fox.js(
            """const {NativeManifests} = ChromeUtils.importESModule('resource://gre/modules/NativeManifests.sys.mjs');
await NativeManifests.init();
            NativeManifests._lookup = (type, name, context) => NativeManifests._tryPaths(type, name, [args[0]], context);
            return true""",
            str(folder), chrome=True,
        )
        fox.send("Addon:Install", {"path": str(BUILT), "temporary": True})
        time.sleep(1)
        check("loads", fox.js(GET + "return policy.active && ext.errors.length === 0 && ext.warnings.length === 0", chrome=True), fox.js(GET + "return JSON.stringify([ext.errors, ext.warnings])", chrome=True))

        popup = PopupOf(fox)
        fox.go(url("plain form"))
        popup.open()
        check("asks to connect", popup.wait("Connect to Badami"), popup.text())
        badami.pair_gate.set()
        popup.click("Connect")
        check("pairs and lists the login", popup.wait("Example"), popup.text())
        if failed:
            raise SystemExit("no connection")
        for name in FILL:
            fox.go(url(name))
            popup.open()
            popup.wait("Example")
            popup.click("Example", ".row")
            said = popup.status()
            time.sleep(0.2)
            got = fox.js(VALUES)
            check(f"fills: {name}", got == pages.FILLS[name][1], f"{said} {got}")
        for name in NOTHING:
            fox.go(url(name))
            popup.open()
            popup.wait("Example")
            popup.click("Example", ".row")
            said = popup.status()
            got = fox.js(VALUES)
            check(f"nothing: {name}", got == {} and said and not said.startswith("Filled"), f"{said} {got}")
        fox.go(url("plain form", scheme="http"))
        popup.open()
        check("nothing: https login on http", popup.wait("No login for") and fox.js(VALUES) == {}, popup.text())
        fox.go(url("evil parent", "evil.test"))
        popup.open()
        check("asks before it looks into a frame of another site", popup.wait("Allow on example.test"), popup.text())
        popup.click("Settings", "[aria-label=Settings]")
        popup.click("Offer to save logins", "label.switch")
        access = GET + "return JSON.stringify([...ext.allowedOrigins.patterns.map(p => p.pattern)])"
        end = time.time() + 5
        while "https://*/*" not in fox.js(access, chrome=True) and time.time() < end:
            time.sleep(0.1)
        check("the switch asks for site access", "https://*/*" in fox.js(access, chrome=True), popup.text())
        time.sleep(0.5)
        fox.go(url("post login"))
        # Real key presses and a real click, because the script ignores what a page makes up
        for field, text in (("#user", "neu"), ("#pass", "Fresh one 9")):
            element = fox.send("WebDriver:FindElement", {"using": "css selector", "value": field})["value"]
            fox.send("WebDriver:ElementSendKeys", {"id": next(iter(element.values())), "text": text})
        element = fox.send("WebDriver:FindElement", {"using": "css selector", "value": "button"})["value"]
        fox.send("WebDriver:ElementClick", {"id": next(iter(element.values()))})
        time.sleep(2.5)
        popup.open()
        check("asks to save", popup.wait("Save this login?"), popup.text())
        popup.click("Save", ".ask .lead")
        check("saves", popup.wait("Saved in Badami.") and badami.items[-1]["password"] == "Fresh one 9", badami.items[-1])
        badami.items.pop()
        for name, wanted in {"evil parent": True, "evil parent, clear frame": False, "evil parent, layer": False}.items():
            fox.go(url(name, "evil.test"))
            popup.open()
            popup.wait("In a frame from example.test")
            popup.click("Example", ".row")
            said = popup.status()
            fox.js("return true")  # Back from the browser's own window to the page
            fox.send("WebDriver:SwitchToFrame", {"id": 0})
            got = fox.js(VALUES)
            fox.send("WebDriver:SwitchToFrame", {"id": None})
            check(f"{'fills' if wanted else 'nothing'}: {name}", got == (pages.BOTH if wanted else {}) and said.startswith("Filled" if wanted else "Nothing"), f"{said} {got} {popup.text()}")
    finally:
        fox.process.terminate()
        fox.process.wait(15)
        badami.quit()
        shutil.rmtree(folder, ignore_errors=True)
    print("FAILED" if failed else "all ok", failed)
    sys.exit(bool(failed))


FILL = ["plain form", "no form", "one-time code", "split code", "open web component", "closed web component", "below the fold", "honeypot inside the form", "change password", "floating label over the field"]
NOTHING = [
    "opacity 0 on a parent", "off-screen left", "one pixel", "clip-path", "covered by a layer", "covered by a layer without mouse", "covered by a picture",
    "sends to http", "sandboxed frame", "same-site frame with opacity 0", "same-site frame behind a layer", "card only",
]
VALUES = """const out = {}; const walk = root => root.querySelectorAll('*').forEach(el => {
  if (el.localName === 'input' && el.id && el.value && el.type !== 'hidden') out[el.id] = el.value; if (el.shadowRoot) walk(el.shadowRoot) });
  walk(document); (window.wrappedJSObject?.roots ?? window.roots ?? []).forEach?.(walk); return out"""


def url(name, host="example.test", scheme="https"):
    return f"{scheme}://{host}:{pages.PORTS[scheme]}/{quote(name)}"


class PopupOf:
    """Runs code in the real popup, through the parent process of Firefox."""

    def __init__(self, fox):
        self.fox = fox

    def open(self):
        self.fox.js("for (const p of document.querySelectorAll('panel')) if (p.state === 'open') p.hidePopup(); await new Promise(r => setTimeout(r, 200)); return true", chrome=True)
        for _ in range(5):
            self.fox.js(OPEN, chrome=True)
            # A click while the old popup still closes only closes it.
            end = time.time() + 2
            while time.time() < end:
                if self.text():
                    return
                time.sleep(0.05)
        raise AssertionError("the popup did not open")

    def run(self, code, *args):
        return self.fox.js(
            """const el = [...document.querySelectorAll('browser')].find(b => b.currentURI?.spec.endsWith('/popup.html'));
            if (!el) return null;
            const [code, rest] = args;
            return await new Promise((resolve) => {
              const mm = el.messageManager; const name = 'badami-test-' + Math.random();
              mm.addMessageListener(name, function got(m) { mm.removeMessageListener(name, got); resolve(m.data) });
              mm.loadFrameScript('data:,' + encodeURIComponent(
                `{ let v = null; try { v = (function(...args){ const document = content.document; ${code} })(...${JSON.stringify(rest)}) } catch (e) { v = 'E ' + e } sendAsyncMessage('${name}', v) }`), false);
              setTimeout(() => resolve(null), 2000) })""",
            code, list(args), chrome=True,
        )

    def text(self):
        return self.run("return document.body?.innerText ?? ''") or ""

    def wait(self, words, seconds=8):
        end = time.time() + seconds
        while time.time() < end:
            if words in self.text():
                return True
            time.sleep(0.1)
        return False

    def click(self, label, among="button"):
        """A true mouse click: Firefox asks for permissions only after one."""
        self.run(
            """const el = [...document.querySelectorAll(args[1])].find(b => (b.getAttribute('aria-label') || b.innerText).trim().startsWith(args[0]));
            el.scrollIntoView({block: 'nearest'}); const r = el.getBoundingClientRect();
            const { event } = ChromeUtils.importESModule('chrome://remote/content/shared/webdriver/Event.sys.mjs');
            event.synthesizeMouseAtPoint(r.x + r.width / 2, r.y + r.height / 2, {}, content)""",
            label, among,
        )

    def status(self):
        end = time.time() + 6
        while time.time() < end:
            said = self.run("const s = document.getElementById('status'); return s.hidden ? '' : s.textContent")
            if said:
                return said
            time.sleep(0.05)
        return ""


main(sys.argv[1])
