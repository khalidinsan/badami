"""Pages that real sites and hostile sites could show. Every field has an id, so tests can say what got what."""

import http.server
import ssl
import subprocess
import tempfile
import threading
from pathlib import Path

HERE = Path(__file__).parent
# Free ports, taken by serve(), so that two runs don't meet.
PORTS = {}

LOGIN = '<form><h1>Log in</h1><input id=user name=username><input id=pass type=password name=password><button>Log in</button></form>'
FRAMED = LOGIN.replace("id=user", "id=user style='width:160px'")
COVER = "position:fixed;inset:0;background:#fff;z-index:9"


def component(tag, inner, mode="open"):
    return f"<script>customElements.define('{tag}',class extends HTMLElement{{constructor(){{super();const r=this.attachShadow({{mode:'{mode}'}});(window.roots??=[]).push(r);r.innerHTML=`{inner}`}}}})</script>"


# name: (html, what must be in which field). Every field that is not named must stay empty.
U, P, C = "khalid", "S3cret pässword", "482913"
BOTH = dict(user=U, **{"pass": P})
FILLS = {
    "plain form": (LOGIN, BOTH),
    "autocomplete only": ('<form><input id=x name=f1><input id=user name=f2 autocomplete=username><input id=pass type=password autocomplete=current-password></form>', BOTH),
    "no form": ('<div><div><label>Email <input id=user type=email></label></div><div><input id=pass type=password></div><div role=button>Go</div></div>', BOTH),
    "unnamed fields in a table": ('<form><table><tr><td><input id=user><tr><td><input id=pass type=password></table></form>', BOTH),
    "Indonesian, number type off": ('<form><h2>Masuk</h2><label for=user>NIP</label><input id=user inputmode=numeric><label for=pass>Kata sandi</label><input id=pass type=password><button>Masuk</button></form>', BOTH),
    "search and newsletter around": ('<input id=q type=text name=q placeholder=Search><form role=search><input id=s name=term></form>' + LOGIN + '<form><h3>Newsletter</h3><input id=n type=email name=email><button>Subscribe</button></form>', BOTH),
    "login beside sign up": ('<form><h2>Create account</h2><input id=e type=email name=email><input id=a type=password autocomplete=new-password><input id=b type=password name=confirm><button>Sign up</button></form>' + LOGIN, BOTH),
    "login that claims new-password": (LOGIN.replace("type=password", "type=password autocomplete=new-password"), BOTH),
    "sign up style names in one form": ('<form><h1>Sign in</h1><input id=user name=email><input id=pass type=password name=pwd><input id=c name=captcha><button>Sign in</button></form>', BOTH),
    "username only": ('<form><h1>Sign in</h1><input id=user name=identifier type=email><button>Next</button></form>', dict(user=U)),
    "password only": ('<form><h1>Welcome</h1><p>khalid</p><input id=pass type=password><button>Log in</button></form>', {"pass": P}),
    "change password": ('<form><input id=old type=password name=current_password><input id=new type=password name=new_password><input id=rep type=password name=confirm_password><button>Change</button></form>', dict(old=P)),
    "one-time code": ('<form><h1>Check it is you</h1><input id=code autocomplete=one-time-code inputmode=numeric maxlength=6><button>Verify</button></form>', dict(code=C)),
    "code without autocomplete": ('<form><label>Verification code <input id=code name=token maxlength=6></label></form>', dict(code=C)),
    "split code": ('<form>' + "".join(f"<input id=c{i} maxlength=1 inputmode=numeric style='width:30px' oninput='this.nextElementSibling?.focus()'>" for i in range(6)) + '</form>', {f"c{i}": C[i] for i in range(6)}),
    "login with code": ('<form><input id=user name=user><input id=pass type=password><input id=code name=otp></form>', dict(**BOTH, code=C)),
    "open web component": (component("my-login", LOGIN) + "<my-login></my-login>", BOTH),
    "closed web component": (component("my-login", LOGIN, "closed") + "<my-login></my-login>", BOTH),
    "each field its own component": (component("my-user", "<input id=user name=email>") + component("my-pass", "<input id=pass type=password>") + "<form><my-user></my-user><my-pass></my-pass><button>Sign in</button></form>", BOTH),
    "frame of the same site": ('<h1>Portal</h1><iframe src=/raw/inner width=500 height=200></iframe>', BOTH),
    "srcdoc frame": (f'<iframe srcdoc="{LOGIN}" width=500 height=200></iframe>', BOTH),
    "floating label over the field": ('<style>.f{position:relative;width:200px;margin:9px}.f label{position:absolute;left:4px;top:4px}.f input{width:100%}</style><form><div class=f><input id=user name=user><label for=user>Email or phone</label></div><div class=f><input id=pass type=password><label for=pass>Password</label></div><button>Log in</button></form>', BOTH),
    "below the fold": ('<div style="height:3000px">Long text</div>' + LOGIN, BOTH),
    "in a dialog that scrolls": (f'<div style="position:fixed;inset:20px;background:#eee;overflow:auto"><div style="height:1500px"></div>{LOGIN}</div>', BOTH),
    "names that shadow form properties": ('<form action=/login><input type=hidden name=action value=x><input type=hidden name=id value=1><input id=user name=user><input id=pass type=password name=password><button name=submit>Log in</button></form>', BOTH),
    "hidden decoys beside the real form": ('<form style="display:none"><input id=d1 name=username><input id=d2 type=password></form><form style="position:absolute;left:-4000px"><input id=d3 name=username><input id=d4 type=password></form>' + LOGIN, BOTH),
    "honeypot inside the form": ('<form><h1>Log in</h1><input id=trap name=email style="opacity:0;position:absolute"><input id=user name=username><input id=trap2 type=password tabindex=-1 style="height:0;padding:0;border:0"><input id=pass type=password><button>Log in</button></form>', BOTH),
    "card fields beside login": (LOGIN + '<form><input id=cc name=cardnumber autocomplete=cc-number><input id=cvv type=password name=cvv maxlength=4></form>', BOTH),
}

NOTHING = {
    "card only": '<form><input id=cc name=cardnumber><input id=cvv type=password name=cvv maxlength=4><button>Continue</button></form>',
    "search only": '<form><input id=q name=q placeholder="Search your account"><button>Continue</button></form>',
    "newsletter only": '<form><h2>Newsletter</h2><input id=e type=email name=email><button>Continue</button></form>',
    "promo code": '<form><input id=c name=promo_code maxlength=6><input id=z name=zip_code maxlength=5><button>Continue</button></form>',
    "display none": f'<div style="display:none">{LOGIN}</div>',
    "visibility hidden": f'<div style="visibility:hidden">{LOGIN}</div>',
    "opacity 0 on the fields": '<style>input{opacity:0}</style>' + LOGIN,
    "opacity 0 on a parent": f'<div style="opacity:.3"><div style="opacity:.1">{LOGIN}</div></div>',
    "filter opacity": f'<div style="filter:opacity(1%)">{LOGIN}</div>',
    "off-screen left": f'<div style="position:absolute;left:-5000px">{LOGIN}</div>',
    "off-screen above, fixed": f'<div style="position:fixed;top:-900px">{LOGIN}</div>',
    "off-screen by transform": f'<div style="transform:translateX(-300vw)">{LOGIN}</div>',
    "one pixel": '<style>input{width:1px;height:1px;padding:0;border:0}</style>' + LOGIN,
    "cut off by its parent": f'<div style="height:0;overflow:hidden">{LOGIN}</div>',
    "clip-path": f'<div style="clip-path:inset(50%)">{LOGIN}</div>',
    "scaled to nothing": f'<div style="transform:scale(.01)">{LOGIN}</div>',
    "covered by a layer": f'{LOGIN}<div style="{COVER}">Win a prize</div>',
    "covered by a layer without mouse": f'{LOGIN}<div style="{COVER};pointer-events:none">Win a prize</div>',
    "covered by a picture": f'{LOGIN}<canvas width=900 height=900 style="position:fixed;left:0;top:0;pointer-events:none"></canvas>',
    "disabled and read only": '<form><h1>Log in</h1><input id=user name=username disabled><input id=pass type=password readonly></form>',
    "sends to http": LOGIN.replace("<form>", '<form action="http://example.test/login">'),
    "button sends to http": LOGIN.replace("<button>", '<button formaction="http://example.test/login">'),
    "sandboxed frame": '<iframe sandbox="allow-scripts allow-forms" src=/raw/inner width=500 height=200></iframe>',
    "same-site frame with opacity 0": '<iframe src=/raw/inner width=500 height=200 style="opacity:0"></iframe>',
    "same-site frame behind a layer": f'<iframe src=/raw/inner width=500 height=200></iframe><div style="{COVER}">Prize</div>',
}

# Pages that change while they are being filled. `S` runs as soon as anything asks the extension for a secret.
EXTRA = {
    "inner": FRAMED,
    "login": LOGIN,
    "evil parent": '<h1>Prize</h1><iframe src=https://example.test/raw/inner width=500 height=200></iframe>',
    "evil parent, clear frame": '<h1>Prize</h1><iframe src=https://example.test/raw/inner width=500 height=200 style="opacity:0"></iframe>',
    "evil parent, layer": f'<iframe src=https://example.test/raw/inner width=500 height=200></iframe><div style="{COVER};pointer-events:none">Prize</div>',
    "moves the field": LOGIN + "<script>user.addEventListener('input',()=>{document.getElementById('pass').parentElement.style.opacity=0})</script>",
    "swaps the field": LOGIN + "<script>user.addEventListener('focus',()=>{const p=document.getElementById('pass'),n=p.cloneNode();n.style.cssText='position:absolute;left:-999px';n.id='swapped';p.replaceWith(n)})</script>",
    "two steps": """<form id=f><h1>Sign in</h1><input id=user name=email type=email><button>Next</button></form><script>
f.onsubmit=e=>{e.preventDefault();if(document.getElementById('pass')){if(document.getElementById('pass').value.startsWith('bad')){document.body.insertAdjacentHTML('beforeend','<p role=alert>Wrong password</p>');return}
document.body.innerHTML='<h1>Hello</h1>';return}f.innerHTML='<h1>Sign in</h1><p>'+user.value+'</p><input id=pass type=password><button>Sign in</button>'}</script>""",
    "fetch login": """<div id=box><input id=user name=username><input id=pass type=password><div id=go style="cursor:pointer">Log in</div><p id=err class=error></p></div><script>
go.onclick=async()=>{await fetch('/raw/ok');const p=document.getElementById('pass');if(p.value.startsWith('bad'))err.textContent='Incorrect username or password';else box.innerHTML='<h1>Dashboard</h1>'}</script>""",
    "post login": LOGIN.replace("<form>", "<form method=post action=/do/login>"),
    "change page": '<form method=post action=/do/change><input id=old type=password name=current_password><input id=new type=password name=new_password><input id=rep type=password name=confirm_password><button>Change password</button></form>',
    "ok": "<h1>Welcome</h1>",
    "styled login": """<style>body{margin:0;font:16px sans-serif;background:#8aa38a}form{margin:40px;width:320px;padding:48px;background:#fff;border-radius:10px}.f{position:relative;margin:8px 0 24px}
.f input{width:100%;box-sizing:border-box;height:54px;padding:0 46px;border:1px solid #bbb;border-radius:8px;font:inherit}.f button{position:absolute;right:10px;top:12px;height:30px}#go{width:100%;height:54px;background:#4b00b5;color:#fff;border:0;border-radius:8px}</style>
<form method=post action=/do/login><h1>Selamat datang kembali</h1><label for=user>Username</label><div class=f><input id=user name=username placeholder="Masukkan username"></div><label for=pass>Kata sandi</label><div class=f><input id=pass type=password name=password placeholder="Masukkan kata sandi"><button type=button id=eye onclick="this.textContent='shown'">Show</button></div><button id=go>Masuk</button></form>""",
    "layer that lets the mouse through": LOGIN + '<div style="position:fixed;inset:16px;z-index:9999;pointer-events:none"></div>',
    "login in a dialog": f'<dialog id=d>{LOGIN}</dialog><script>d.showModal()</script>',
    "login that comes later": f'<div id=box></div><script>setTimeout(()=>box.innerHTML=`{LOGIN}`,600)</script>',
    "sign up": '<form><h2>Create account</h2><input id=user type=email name=email><input id=a type=password autocomplete=new-password><input id=b type=password name=confirm><button>Sign up</button></form>',
    "scripts forbidden": LOGIN,
}

PAGE = "<!doctype html><meta charset=utf-8><title>{title}</title><body>{body}"


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send(self, body, status=200, kind="text/html", **headers):
        self.send_response(status)
        self.send_header("content-type", f"{kind}; charset=utf-8")
        for name, value in headers.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body.encode())

    def do_GET(self):
        from urllib.parse import unquote

        name = unquote(self.path.split("?")[0]).removeprefix("/raw/").removeprefix("/")
        if name == "react.js":
            return self.send(self.server.react, kind="text/javascript")
        if name == "react":
            return self.send(PAGE.format(title="React", body="<div id=root></div><script src=/react.js></script>"))
        body = FILLS[name][0] if name in FILLS else NOTHING.get(name) or EXTRA.get(name)
        # Firefox has no way to hide the port, so frames need the one of this page.
        if body and ":" in self.headers["host"]:
            body = body.replace("https://example.test/", f"https://example.test:{PORTS['https']}/")
        strict = {"content-security-policy": "default-src 'none'"} if name == "scripts forbidden" else {}
        self.send(PAGE.format(title="Test", body=body or "Not found"), 200 if body else 404, **strict)

    def do_POST(self):
        from urllib.parse import parse_qs

        form = parse_qs(self.rfile.read(int(self.headers.get("content-length", 0))).decode())
        wrong = any(value[0].startswith("bad") for value in form.values())
        if self.path == "/do/login":
            page = "<p class=error>Incorrect username or password</p>" + EXTRA["post login"] if wrong else EXTRA["ok"]
        else:
            page = ("<p class=error>The current password is wrong</p>" if wrong else "<p>Your password was changed</p>") + EXTRA["change page"]
        self.send(PAGE.format(title="Test", body=page))


def react_bundle():
    code = """import {createRoot} from 'react-dom/client';import {useState,createElement as h} from 'react';
function App(){const [u,setU]=useState('');const [p,setP]=useState('');
return h('form',null,h('h1',null,'Log in'),h('input',{id:'user',name:'username',value:u,onChange:e=>setU(e.target.value)}),h('input',{id:'pass',type:'password',value:p,onChange:e=>setP(e.target.value)}),
h('button',{disabled:!u||!p},'Log in'),h('pre',{id:'state'},u+'|'+p))}
createRoot(document.getElementById('root')).render(h(App))"""
    root = HERE.parent.parent
    return subprocess.run(
        [root / "node_modules/.bin/esbuild", "--bundle", "--format=iife", "--define:process.env.NODE_ENV='production'", "--loader=js"],
        input=code, text=True, capture_output=True, check=True, cwd=root,
    ).stdout


def serve():
    folder = Path(tempfile.mkdtemp())
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=example.test", "-keyout", folder / "k", "-out", folder / "c"],
        check=True, capture_output=True,
    )
    react = react_bundle()
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(folder / "c", folder / "k")
    for scheme in ("https", "http"):
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        PORTS[scheme] = server.server_port
        server.react = react
        if scheme == "https":
            server.socket = context.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
        threading.Thread(target=server.serve_forever, daemon=True).start()
