"""Sign a ChatGPT account in from an account card, inside its workstation.

The card is one line of three or four `----` separated fields: 邮箱、密码----验证器密钥、取码接口。
The mailbox field is optional when the account has an authenticator app.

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
import urllib.error
import urllib.request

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
    """Return the four card fields; the mailbox field may be empty."""
    fields = [field.strip() for field in str(text).split(SEPARATOR)]
    if len(fields) not in (3, 4):
        raise ValueError('卡密需要三段或四段，用 ---- 分隔：邮箱----密码----验证器密钥[----取码接口]')
    email, password, secret = fields[:3]
    mailbox = fields[3] if len(fields) == 4 else ''
    if '@' not in email or not password:
        raise ValueError('卡密的前两段需要邮箱和密码----。')
    if not secret and not mailbox:
        raise ValueError('卡密缺少验证器密钥或取码接口，无法完成二次验证。')
    if secret:
        try:
            base64.b32decode(secret.replace(' ', '').upper())
        except (binascii.Error, ValueError) as error:
            raise ValueError('验证器密钥不是有效的 base32。') from error
    if mailbox and not mailbox.startswith(('https://', 'http://')):
        raise ValueError('取码接口需要是 http 或 https 地址。')
    return {'email': email, 'password': password, 'secret': secret or None, 'mailbox': mailbox or None}


def docker(*args: str, timeout: int = 60) -> str:
    result = subprocess.run(['docker', *args], check=False, capture_output=True, text=True, timeout=timeout)
    if result.returncode != 0:
        raise RuntimeError((result.stderr or result.stdout).strip()[:300])
    return result.stdout.strip()


def totp(secret: str, at: float | None = None) -> str:
    key = base64.b32decode(secret.replace(' ', '').upper())
    step = int((at or time.time()) // 30)
    digest = hmac.new(key, struct.pack('>Q', step), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    return f"{(struct.unpack('>I', digest[offset:offset + 4])[0] & 0x7FFFFFFF) % 1000000:06d}"


def mailbox_code(api: str | None, timeout: float) -> str | None:
    if not api:
        return None
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(api, timeout=20) as response:
                payload = json.loads(response.read() or b'{}')
        except (urllib.error.URLError, OSError, json.JSONDecodeError):
            pass
        else:
            code = str(payload.get('code') or '').strip()
            if code:
                return code
        time.sleep(5)
    return None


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


def sign_in(worker: str, card: dict, timeout: float = 300) -> None:
    """Complete the OAuth sign-in for the workstation that is waiting for it."""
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
        # Poll instead of waiting for the code box alone: an account that demands a
        # phone number never shows one, and must fail before the user waits a minute.
        deadline_code = time.time() + 90
        while True:
            page_url, body = browser.page()
            if CALLBACK in page_url:
                return
            if '/add-phone' in page_url or 'Phone number' in body:
                raise RuntimeError('该账号要求手机号验证，自动登录做不到，请人工补上手机号后再试。')
            if browser.run('has', 'input[name=code]').strip() == 'found':
                break
            if time.time() >= deadline_code:
                raise RuntimeError('没有等到验证码输入框：' + (page_url or body[:120]))
            time.sleep(2)
        lowered = body.lower()
        if 'authenticator' in lowered or 'two-factor' in lowered or '6-digit' in lowered:
            if not card['secret']:
                raise RuntimeError('该账号要求验证器口令，卡密里没有验证器密钥。')
            browser.run('fill', 'input[name=code]', totp(card['secret']))
        else:
            code = mailbox_code(card['mailbox'], 180)
            if not code:
                raise RuntimeError('邮箱验证码没有到达，请检查取码接口。')
            browser.run('fill', 'input[name=code]', code)
        browser.run('clicktext', 'Continue')
        deadline = time.time() + timeout
        while time.time() < deadline:
            if CALLBACK in browser.url():
                return
            time.sleep(2)
        page_url, body = browser.page()
        raise RuntimeError('登录未到达回调：' + (page_url or body[:120]))
    finally:
        browser.stop()
