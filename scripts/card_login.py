"""Sign a ChatGPT account in from an account card, inside its workstation.

The card is one line of two `----` separated fields: the account email and
its password. A card never carries a verification code: as soon as the page
asks for a code or a phone number, this run stops and the rest belongs to the
person at the browser.

Signing in happens in a throwaway Chromium joined to the workstation's network
namespace, because the OAuth callback points at 127.0.0.1:1455 of that
namespace. Nothing is written to disk: the card lives in memory for the run,
and the workstation keeps its own `~/.codex/auth.json` once Codex reports
`profile/signed-in`.
"""

from __future__ import annotations

import json
import os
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
    """Return the account and password a card carries."""
    fields = [field.strip() for field in str(text).split(SEPARATOR)]
    if len(fields) != 2 or not all(fields):
        raise ValueError('卡密只有两段，用 ---- 分隔：账号----密码')
    email, password = fields
    if '@' not in email:
        raise ValueError('卡密的第一段需要账号邮箱。')
    return {'email': email, 'password': password}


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
    """A card carries no verification code, so anything past it returns to the person."""
    return RuntimeError(f'该账号{reason}，卡密只有账号和密码，请在浏览器里手动完成这一步。')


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
                raise handoff('需要验证码二次验证')
            time.sleep(2)
        page_url, body = browser.page()
        raise RuntimeError('登录未到达回调：' + (page_url or body[:120]))
    finally:
        browser.stop()
