"""Single-connection Cage client. No desktop or network access at import time."""

import http.client
import ipaddress
import json
import os
import re
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit


class Stopped(Exception):
    """Local consent, session validity or desktop preconditions were lost."""


def require(ok):
    if not ok:
        raise Stopped()


def key(value):
    require(isinstance(value, str) and re.fullmatch(r"[0-9a-f]{48}", value))
    return value


def plain(value, limit):
    require(isinstance(value, str) and 0 < len(value) <= limit)
    require(all(c.isprintable() for c in value))
    require(len(value.encode("utf-16-le")) <= 2 * limit)
    return value


def origin(value):
    require(isinstance(value, str) and value.isascii() and len(value) <= 512)
    require(re.fullmatch(r"https?://[A-Za-z0-9.\-\[\]:]+/?", value))
    url = urlsplit(value)
    host = url.hostname
    require(host and url.port != 0 and not url.netloc.endswith(":"))
    if url.scheme == "http":
        # Use numeric addresses only. Even a changed hosts file cannot redirect HTTP.
        require(host == "localhost" or ipaddress.ip_address(host).is_loopback)
        if host == "localhost":
            return "http://127.0.0.1" + (f":{url.port}" if url.port else "")
    return value.rstrip("/")


class Transport:
    """One POST at a time. No environment proxies, redirects, cookies or retries."""

    def __init__(self, address):
        self.url = urlsplit(origin(address))

    def __call__(self, secret, **payload):
        client = (
            http.client.HTTPSConnection
            if self.url.scheme == "https"
            else http.client.HTTPConnection
        )
        connection = client(self.url.hostname, self.url.port, timeout=3)
        try:
            connection.request(
                "POST",
                "/computer/agent",
                json.dumps(payload).encode(),
                {
                    "Authorization": "Bearer " + key(secret),
                    "Content-Type": "application/json",
                    "Cache-Control": "no-store",
                },
            )
            response = connection.getresponse()
            require(response.status == 200)
            raw = response.read(8193)
            require(len(raw) <= 8192)
            reply = json.loads(raw)
            require(isinstance(reply, dict))
            return reply
        finally:
            connection.close()


class Vault:
    """DPAPI is supplied by the Windows entry point. Only save sealed records."""

    def __init__(self, directory, protect, unprotect):
        self.path = Path(directory) / "device.dat"
        self.protect = protect
        self.unprotect = unprotect

    def load(self):
        if not self.path.exists():
            return None
        data = json.loads(self.unprotect(self.path.read_bytes()))
        return origin(data["url"]), plain(data["name"], 64), key(data["credential"])

    def save(self, url, name, credential):
        data = {
            "url": origin(url),
            "name": plain(name, 64),
            "credential": key(credential),
        }
        sealed = self.protect(json.dumps(data).encode())
        require(sealed)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        # Never overwrite a pairing from another instance.
        with tempfile.NamedTemporaryFile(dir=self.path.parent, delete=False) as temp:
            tmp = Path(temp.name)
            try:
                temp.write(sealed)
                temp.flush()
                os.fsync(temp.fileno())
                temp.close()
                os.link(tmp, self.path)
            finally:
                temp.close()
                tmp.unlink(missing_ok=True)

    def forget(self):
        self.path.unlink(missing_ok=True)


def pair(post, vault, url, name, code):
    address, alias = origin(url), plain(name.strip(), 64)
    reply = post(key(code), action="pair", name=alias)
    credential = key(reply["credential"])
    try:
        vault.save(address, alias, credential)
    except Exception:
        # If local storage failed, try to invalidate this new identity at the hub.
        post(credential, action="revoke")
        raise
    return credential


class Session:
    """A connection is never resumed after an exception or after local stop.

    The caller serializes polls and confirmations on one worker. The UI may set
    the stop event from any thread. A newly connected client invalidates any
    previous hub task, including an input whose receipt was lost.
    """

    def __init__(
        self, post, credential, desktop, stop, control=False, clock=time.monotonic
    ):
        self.post, self.credential = post, key(credential)
        self.desktop, self.stop, self.control, self.clock = (
            desktop,
            stop,
            control,
            clock,
        )
        self.display = getattr(desktop, "capability", None) == "display-v1"
        self.connection = None
        self.uncertain = False
        self.release()

    def release(self):
        self.target = self.session = self.owner = self.generation = self.mode = None
        self.job = self.frame = None
        self.seen = set()
        if self.display:
            self.desktop.target = None

    def connect(self):
        require(not self.connection and not self.stop.is_set())
        params = (
            {"capability": "display-v1", "input": self.control} if self.display else {}
        )
        response = self.post(self.credential, action="connect", **params)
        self.connection = key(response["connection"])
        if self.display:
            require(response.get("capability") == "display-v1")

    def send(self, action, **params):
        require(self.connection)
        return self.post(
            self.credential, action=action, connection=self.connection, **params
        )

    def close(self, revoke=False):
        self.stop.set()
        self.release()
        connection, self.connection = self.connection, None
        if revoke:
            self.post(self.credential, action="revoke")
        elif connection:
            # A task may have been bound since the last poll. Retire the
            # entire connection once, even if the response is lost.
            self.post(self.credential, action="disconnect", connection=connection)

    def select(self, target):
        require(self.session and target and not self.stop.is_set())
        if self.display:
            require(not self.job or self.job["kind"] == "observe")
            self.desktop.target = target
            self.frame = None
        else:
            require(not self.target)
        self.target = target
        self.check()

    def check(self, deadline=None):
        require(not self.stop.is_set())
        if self.target:
            require(self.desktop.current() == self.target)
        require(
            not self.stop.is_set() and (deadline is None or self.clock() < deadline)
        )

    def poll(self):
        self.check()
        started = self.clock()
        message = self.send("poll")
        self.check(started + 4)
        if message["session"] is None:
            require("job" not in message)
            if self.session:
                self.release()
            return
        session, owner = key(message["session"]), plain(message["owner"], 254)
        mode, generation = message["mode"], message["generation"]
        require(
            mode in ("view", "control") and type(generation) is int and generation > 0
        )
        if self.session and session != self.session:
            self.release()
        if self.session:
            require(mode == self.mode)
            require(generation >= self.generation)
            if generation == self.generation:
                require(owner == self.owner)
            else:
                require(not self.job)
                self.frame = None
        self.session, self.owner, self.generation, self.mode = (
            session,
            owner,
            generation,
            mode,
        )
        if "job" in message:
            job = message["job"]
            job_id = key(job["id"])
            require(not self.job and job_id not in self.seen and len(self.seen) < 100)
            self.seen.add(job_id)
            self.validate(job)
            self.job = job
            self.job_until = started + 55
        if self.job:
            self.check(self.job_until)

    def validate(self, job):
        kind, args = job["kind"], job["args"]
        require(type(args) is dict)
        if kind == "observe":
            require(not args)
            return
        require(self.mode == "control" and self.control and self.target and self.frame)
        token, _stamp, expiry = self.frame
        require(key(args["frame"]) == token and self.clock() < expiry)
        if kind == "type":
            require(set(args) == {"frame", "text"})
            plain(args["text"], 300)
        elif self.display:
            from desktop import validate

            validate(self.target, kind, args)
        elif kind == "click":
            require(set(args) == {"frame", "x", "y"})
            for axis, limit in (("x", self.target.width), ("y", self.target.height)):
                require(type(args[axis]) is int and 0 <= args[axis] < limit)
        else:
            raise Stopped()

    def approve(self, prompt, activity):
        """Only called once for a visible prompt explicitly approved on this PC."""
        require(self.target and self.job and self.job["id"] == prompt)
        job, self.job = self.job, None
        self.validate(job)
        identity = {
            "session": self.session,
            "generation": self.generation,
            "job": prompt,
        }

        def check_activity(deadline):
            self.check(deadline)
            require(self.desktop.activity() == activity)
            # Native activity queries may themselves block past a stop or timeout.
            require(self.clock() < deadline and not self.stop.is_set())

        check_activity(self.job_until)
        # Build and validate locally before the final claim. Never upload pixels
        # or dispatch an input if the hub rejects, stalls or changes ownership.
        if job["kind"] == "observe":
            stamp, image = self.desktop.observe(self.target)
            if self.display:
                width, height = self.target.size
                result = {
                    "window": "Desktop",
                    "image": image,
                    "size": {"width": width, "height": height},
                    "regions": stamp.regions(),
                }
            else:
                result = {"window": "Notepad", "image": image}
        else:
            _, stamp, expires = self.frame
            self.job_until = min(self.job_until, expires)
            result = {}
        self.frame = None
        self.check(self.job_until)
        until = min(self.job_until, self.clock() + 3)
        require(self.send("claim", **identity).get("approved") is True)
        try:
            check_activity(until)
            if job["kind"] != "observe":

                def before_input(verify=None):
                    self.check(until)
                    # Desktop validation can block. After it returns, fence a
                    # remote takeover, revocation or handoff before dispatch.
                    live = self.send("poll")
                    require(
                        live.get("session") == self.session
                        and live.get("generation") == self.generation
                    )
                    require(
                        live.get("mode") == self.mode
                        and live.get("owner") == self.owner
                        and "job" not in live
                    )
                    if verify:
                        verify()
                    check_activity(until)
                    self.uncertain = True

                self.desktop.apply(
                    self.target, stamp, job["kind"], job["args"], before_input
                )
            self.check(until)
        except Exception:
            self.send("result", **identity, ok=False, executed=self.uncertain)
            raise
        reply = self.send("result", **identity, ok=True, **result)
        self.uncertain = False
        if job["kind"] == "observe":
            self.frame = (key(reply["frame"]), stamp, until + 52)
