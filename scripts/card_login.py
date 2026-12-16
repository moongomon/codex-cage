"""Sign a ChatGPT account in from an account card, inside its workstation.

The card is one line of three `----` separated fields: the account email, its
password and the base32 secret of its authenticator. A card never carries a
mailbox endpoint, because code providers answer in their own shapes: when the
page wants an emailed code, or a phone number, this run stops and the rest
belongs to the person at the browser.

Signing in happens in a throwaway Chromium joined to the workstation's network
namespace, because the OAuth callback points at 127.0.0.1:1455 of that
namespace. Nothing is written to disk: the card lives in memory for the run,
and the workstation keeps its own `~/.codex/auth.json` once Codex reports
`profile/signed-in`.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import os
import struct
import subprocess
import tempfile
import time

SEPARATOR = '----'
IMAGE = os.environ.get('CAGE_CARD_BROWSER', 'selenium/standalone-chrome:latest')
CALLBACK = '127.0.0.1:1455'

DRIVER = r"""
import json, sys, time, urllib.request
BASE = "http://127.0.0.1:4444/wd/hub"
NOTE = "/tmp/_cage_session"
def call(method, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(BASE + path, data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as response:
        return json.loads(response.read() or b"{}").get("value")
def sid():
    with open(NOTE) as handle:
        return handle.read().strip()
def run(script, *args):
    return call("POST", "/session/" + sid() + "/execute/sync", {"script": script, "args": list(args)})
cmd = sys.argv[1]
if cmd == "ready":
    with urllib.request.urlopen(BASE + "/status", timeout=8) as response:
        if not json.loads(response.read()).get("value", {}).get("ready"):
            raise SystemExit(1)
elif cmd == "new":
    value = call("POST", "/session", {"capabilities": {"alwaysMatch": {
        "browserName": "chrome",
        "goog:chromeOptions": {"args": ["--no-sandbox", "--disable-dev-shm-usage"]}}}})
    session = value.get("sessionId") or value.get("capabilities", {}).get("sessionId")
    with open(NOTE, "w") as handle:
        handle.write(session)
    call("POST", "/session/" + session + "/url", {"url": sys.argv[2]})
elif cmd == "url":
    print(call("GET", "/session/" + sid() + "/url"))
elif cmd == "waitfor":
    for _ in range(int(sys.argv[3]) if len(sys.argv) > 3 else 120):
        if run("return !!document.querySelector(arguments[0])", sys.argv[2]):
            print("found")
            break
        time.sleep(0.5)
    else:
        raise SystemExit("missing " + sys.argv[2])
elif cmd == "has":
    print("found" if run("return !!document.querySelector(arguments[0])", sys.argv[2]) else "missing")
elif cmd == "fill":
    js = ("const el=document.querySelector(arguments[0]);"
          "if(!el) throw new Error('missing '+arguments[0]);"
          "const proto=Object.getPrototypeOf(el);"
          "Object.getOwnPropertyDescriptor(proto,'value').set.call(el,arguments[1]);"
          "el.dispatchEvent(new Event('input',{bubbles:true}));"
          "el.dispatchEvent(new Event('change',{bubbles:true}));")
    run(js, sys.argv[2], sys.argv[3])
elif cmd == "clicktext":
    js = ("const wanted=arguments[0].toLowerCase();"
          "const button=[...document.querySelectorAll('button')]"
          ".find(el=>((el.innerText||'').trim().toLowerCase()===wanted))"
          "|| [...document.querySelectorAll('button')]"
          ".find(el=>((el.innerText||'').toLowerCase().includes(wanted)));"
          "if(!button) throw new Error('missing button '+arguments[0]);"
          "button.click();")
    run(js, sys.argv[2])
elif cmd == "text":
    print(json.dumps(run("return {url:location.href,body:(document.body.innerText||'').slice(0,600)}"),
                     ensure_ascii=False))
elif cmd == "quit":
    call("DELETE", "/session/" + sid())
"""


def parse_card(text: str) -> dict:
    """Return the account, its password and the authenticator secret."""
    fields = [field.strip() for field in str(text).split(SEPARATOR)]
    if len(fields) != 3:
        raise ValueError('卡密是三段，用 ---- 分隔：账号----密码----验证器密钥')
    email, password, secret = fields
    if '@' not in email or not password:
        raise ValueError('卡密的前两段需要账号邮箱和密码。')
    if not secret:
        raise ValueError('卡密缺少验证器密钥。')
    try:
        base64.b32decode(secret.replace(' ', '').upper())
    except (binascii.Error, ValueError) as error:
        raise ValueError('验证器密钥不是有效的 base32。') from error
    return {'email': email, 'password': password, 'secret': secret}


def totp(secret: str, at: float | None = None) -> str:
    """Return the authenticator code the secret produces in this thirty-second step."""
    key = base64.b32decode(secret.replace(' ', '').upper())
    step = int((at or time.time()) // 30)
    digest = hmac.new(key, struct.pack('>Q', step), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    return f"{(struct.unpack('>I', digest[offset:offset + 4])[0] & 0x7FFFFFFF) % 1000000:06d}"


def docker(*args: str, timeout: int = 60) -> str:
    result = subprocess.run(['docker', *args], check=False, capture_output=True, text=True, timeout=timeout)
    if result.returncode != 0:
        raise RuntimeError((result.stderr or result.stdout).strip()[:300])
    return result.stdout.strip()


class Browser:
    """Drives a throwaway Chromium inside the workstation's network namespace."""

    def __init__(self, worker: str):
        self.worker = worker
        self.container = f'cage-card-{worker.split("-", 1)[-1]}'

    def run(self, command: str, *args: str) -> str:
        with tempfile.NamedTemporaryFile('w', suffix='.py', delete=False) as handle:
            handle.write(DRIVER)
            local = handle.name
        # docker cp keeps the mode; the workstation runs as the unprivileged dev user.
        os.chmod(local, 0o644)
        try:
            docker('cp', local, f'{self.worker}:/tmp/_cage_card_driver.py')
            return docker('exec', self.worker, 'python3', '/tmp/_cage_card_driver.py', command, *args,
                          timeout=240)
        finally:
            os.unlink(local)

    def start(self, timeout: float = 180) -> None:
        docker('rm', '-f', self.container, timeout=30) if self.container in docker('ps', '--format', '') else None
        docker('run', '-d', '--name', self.container, '--network', f'container:{self.worker}',
               '--shm-size', '1g', IMAGE)
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                self.run('ready')
                return
            except RuntimeError:
                time.sleep(2)
        raise RuntimeError('临时浏览器未能启动。')

    def stop(self) -> None:
        try:
            docker('exec', '-u', '0', self.worker, 'rm', '-f', '/tmp/_cage_card_driver.py', '/tmp/_cage_session')
        except RuntimeError:
            pass
        try:
            docker('rm', '-f', self.container, timeout=30)
        except RuntimeError:
            pass

    def url(self) -> str:
        return self.run('url').strip().strip('"')

    def page(self) -> tuple[str, str]:
        data = json.loads(self.run('text'))
        return str(data.get('url', '')), str(data.get('body', ''))


def handoff(reason: str) -> RuntimeError:
    """A card carries no mailbox, so an emailed code returns to the person."""
    return RuntimeError(f'该账号{reason}，卡密只有账号、密码和验证器密钥，请在浏览器里手动完成这一步。')


def sign_in(worker: str, card: dict, timeout: float = 300) -> None:
    """Sign the waiting workstation in, or hand the rest back to the person."""
    browser = Browser(worker)
    try:
        browser.start()
        url = os.environ.get('CAGE_CARD_URL') or ''
        if not url:
            raise RuntimeError('缺少授权链接。')
        browser.run('new', url)
        browser.run('waitfor', 'input[name=email]', '120')
        browser.run('fill', 'input[name=email]', card['email'])
        browser.run('clicktext', 'Continue')
        browser.run('waitfor', 'input[name=current-password]', '120')
        browser.run('fill', 'input[name=current-password]', card['password'])
        browser.run('clicktext', 'Continue')
        deadline = time.time() + timeout
        while time.time() < deadline:
            page_url, body = browser.page()
            if CALLBACK in page_url:
                return
            if '/add-phone' in page_url or 'Phone number' in body:
                raise handoff('要求手机号验证')
            if browser.run('has', 'input[name=code]').strip() == 'found':
                if 'authenticator' not in body.lower() and 'authentication code' not in body.lower() \
                        and '6-digit' not in body.lower() and '6 digit' not in body.lower():
                    raise handoff('要求邮箱验证码')
                browser.run('fill', 'input[name=code]', totp(card['secret']))
                browser.run('clicktext', 'Continue')
                break
            time.sleep(2)
        while time.time() < deadline:
            if CALLBACK in browser.url():
                return
            page_url, body = browser.page()
            if '/add-phone' in page_url or 'Phone number' in body:
                raise handoff('要求手机号验证')
            time.sleep(2)
        page_url, body = browser.page()
        raise RuntimeError('登录未到达回调：' + (page_url or body[:120]))
    finally:
        browser.stop()
