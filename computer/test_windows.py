"""Offline tests. No display, native API, real account or network is used."""

import ctypes
import itertools
import json
import random
import tempfile
import threading
import unittest
from collections import deque
from dataclasses import replace
from queue import Queue
from unittest.mock import Mock, patch

from helper import Session, Stopped, Transport, Vault, origin, pair, plain, require
from notepad import Notepad, Target, allowed_control
from windows import COPY, Panel, run_device

SECRET, CONNECTION, SESSION, FRAME, OTHER = (c * 48 for c in "abcde")
TARGET = Target(1, 2, 3, 4, "Private draft", "Edit", 10, 20, 100, 80, 96)
PIXELS = "data:image/jpeg;base64,/9j/fake"


class Editor:
    def __init__(self):
        self.window = TARGET
        self.version = 1
        self.input_time = 0
        self.observations = 0
        self.inputs = []
        self.before = lambda: None

    def current(self):
        return self.window

    def activity(self):
        return self.input_time

    def observe(self, target):
        require(self.window == target)
        self.observations += 1
        return self.version, PIXELS

    def apply(self, target, stamp, kind, args, before_input):
        require(self.window == target and stamp == self.version)
        self.before()
        before_input()
        self.inputs.append(args["text"] if kind == "type" else (args["x"], args["y"]))
        self.version += 1


class Fixture:
    def __init__(self, control=True, policy="control"):
        self.now = 0
        self.editor, self.stop = Editor(), threading.Event()
        self.client = Session(
            self.post, SECRET, self.editor, self.stop, control, lambda: self.now
        )
        self.task = {"session": SESSION, "owner": "A", "mode": policy, "generation": 1}
        self.outbound = []
        self.fault = lambda _action: None
        self.count = 0
        self.client.connect()
        self.client.poll()

    def post(self, credential, **message):
        require(credential == SECRET)
        action = message["action"]
        if action not in ("connect", "revoke"):
            require(message["connection"] == CONNECTION)
        self.outbound.append(message)
        self.fault(action)
        if action == "poll":
            response = dict(self.task)
            self.task.pop("job", None)
            return response
        if action in ("claim", "result"):
            require(message["session"] == self.task["session"])
            require(message["generation"] == self.task["generation"])
            return {"approved": True} if action == "claim" else {"frame": FRAME}
        return {"connection": CONNECTION}

    def offer(self, kind="observe", **args):
        self.count += 1
        self.task["job"] = {"id": f"{self.count:048x}", "kind": kind, "args": args}
        self.client.poll()

    def approve(self):
        self.client.approve(self.client.job["id"], self.editor.activity())

    def observe(self):
        self.client.select(TARGET)
        self.offer()
        self.approve()

    def pending(self):
        self.observe()
        self.offer("type", frame=FRAME, text="once")


class StopPanel(unittest.TestCase):
    def test_stop_removes_consent_before_pending_call_returns(self):
        for lang, button in itertools.product((0, 1), (True, False)):
            panel = Panel.__new__(Panel)
            panel.root, panel.running = Mock(), True
            panel.root.state.return_value = "normal"
            panel.display = ("type", OTHER, 0)
            panel.values = {k: Mock() for k in ("owner", "window", "status")}
            panel.labels = {k: v[lang] for k, v in COPY.items()}
            panel.buttons = {"stop": Mock()}
            panel.detail, panel.approve = Mock(), Mock()
            panel.stop, panel.updates = threading.Event(), Queue()
            panel.updates.put(
                ("type", "A", TARGET, {"args": {"text": "draft"}}, SESSION)
            )
            if button:
                panel.cancel()
            else:
                panel.stop.set()
            panel.drain()
            self.assertIsNone(panel.display)
            for field in (
                panel.detail,
                panel.approve,
                panel.values["owner"],
                panel.values["window"],
            ):
                field.set.assert_called_once_with("")
            panel.values["status"].set.assert_called_once_with(COPY["stopping"][lang])

    def test_cancel_during_hotkey_setup_never_starts_pairing(self):
        panel = Panel.__new__(Panel)
        panel.stop, panel.updates = threading.Event(), Queue()

        def registered(stop, callback, ready):
            stop.set()
            ready.set()

        with (
            patch("windows.Notepad"),
            patch("windows.Transport") as transport,
            patch("windows.listen", side_effect=registered),
        ):
            panel.worker("https://example.invalid", "Desk", SECRET, False, False)
        transport.return_value.assert_not_called()
        self.assertEqual(panel.updates.get_nowait(), ("ready",))

    def test_stop_is_normal_but_input_uncertainty_and_network_errors_take_priority(
        self,
    ):
        for manual, unknown, lost in itertools.product((False, True), repeat=3):
            panel = Panel.__new__(Panel)
            panel.saved = ("https://example.invalid", "Desk", SECRET)
            panel.stop, panel.commands, panel.updates = (
                threading.Event(),
                Queue(),
                Queue(),
            )
            session = Mock(uncertain=unknown)
            if lost:
                session.close.side_effect = TimeoutError

            def interrupt(*_args, manual=manual, panel=panel):
                if manual:
                    panel.stop.set()
                raise Stopped()

            with (
                patch("windows.Notepad"),
                patch("windows.Transport"),
                patch("windows.Session", return_value=session),
                patch(
                    "windows.listen", side_effect=lambda stop, cb, ready: ready.set()
                ),
                patch("windows.run_device", side_effect=interrupt),
            ):
                panel.worker(*panel.saved, True, False)
            session.close.assert_called_once_with()
            status = (
                "uncertain" if unknown else "ready" if manual and not lost else "failed"
            )
            self.assertEqual(panel.updates.get_nowait(), (status,))


class Flow(unittest.TestCase):
    def test_prompt_before_any_pixels_and_one_action_per_frame(self):
        f = Fixture()
        f.offer()
        f.client.select(TARGET)
        f.client.poll()
        self.assertEqual((f.editor.observations, f.editor.inputs), (0, []))
        f.approve()
        self.assertEqual(f.outbound[-1]["window"], "Notepad")
        self.assertNotIn(TARGET.title, json.dumps(f.outbound))
        self.assertEqual(f.outbound[-1]["image"], PIXELS)
        f.offer("click", frame=FRAME, x=0, y=79)
        self.assertEqual(f.editor.inputs, [])
        f.approve()
        self.assertEqual(f.editor.inputs, [(0, 79)])
        self.assertIsNone(f.client.frame)
        f.offer()
        f.approve()
        f.offer("type", frame=FRAME, text="lower · upper")
        f.approve()
        self.assertEqual(f.editor.inputs, [(0, 79), "lower · upper"])
        self.assertNotIn("lower", json.dumps(f.outbound))
        with self.assertRaises(Stopped):
            f.offer("click", frame=FRAME, x=0, y=0)
        self.assertEqual(len(f.editor.inputs), 2)

    def test_panel_round_trip_and_new_task_requires_selection(self):
        f = Fixture()
        f.client = Session(f.post, SECRET, f.editor, f.stop)
        f.task["job"] = {"id": OTHER, "kind": "observe", "args": {}}
        commands = iter([("select", SESSION, TARGET), ("approve", OTHER, 0)])
        views = []

        class UI:
            def put(self, view):
                views.append(view[0])
                if view[0] == "active":
                    f.stop.set()

            def get(self, timeout):
                if f.stop.is_set():
                    from queue import Empty

                    raise Empty
                return next(commands)

        run_device(f.client, UI(), UI())
        self.assertEqual(views, ["select", "observe", "active"])
        self.assertEqual(f.editor.observations, 1)
        self.assertTrue(
            all(zh and en and "·" not in zh + en for zh, en in COPY.values())
        )

    def test_handoff_preserves_target_but_invalidates_pixels(self):
        f = Fixture()
        f.observe()
        f.task.update(owner="B", generation=2)
        f.client.poll()
        self.assertEqual(f.client.target, TARGET)
        self.assertIsNone(f.client.frame)
        f.offer()
        f.approve()
        f.offer("type", frame=FRAME, text="new")
        f.approve()
        self.assertEqual(f.editor.inputs, ["new"])
        f.task.update(owner="A", generation=1)
        with self.assertRaises(Stopped):
            f.client.poll()
        self.assertEqual(f.editor.inputs, ["new"])

    def test_revocation_and_stop_erase_approval(self):
        for revoke in (False, True):
            f = Fixture()
            f.pending()
            prompt = f.client.job["id"]
            f.client.close(revoke)
            with self.assertRaises(Stopped):
                f.client.approve(prompt, 0)
            self.assertEqual(
                f.outbound[-1]["action"], "revoke" if revoke else "disconnect"
            )
            self.assertIsNone(f.client.frame)
            self.assertIsNone(f.client.target)
            self.assertEqual(f.editor.inputs, [])

    def test_disconnect_when_idle_or_busy_even_if_receipt_is_lost(self):
        for idle, lost in itertools.product((False, True), repeat=2):
            f = Fixture()
            if idle:
                f.task = {"session": None}
                f.client.poll()
            else:
                f.pending()

            def fail(action, lost=lost):
                if lost and action == "disconnect":
                    raise TimeoutError

            f.fault = fail
            if lost:
                with self.assertRaises(TimeoutError):
                    f.client.close()
            else:
                f.client.close()
            f.client.close()
            self.assertEqual([p["action"] for p in f.outbound].count("disconnect"), 1)
            self.assertIsNone(f.client.connection)
            self.assertIsNone(f.client.target)
            self.assertIsNone(f.client.job)
            self.assertEqual(f.editor.inputs, [])
            with self.assertRaises(Stopped):
                f.client.poll()

    def test_session_end_owner_change_and_pending_replay(self):
        for new_session in (None, OTHER):
            f = Fixture()
            f.pending()
            prompt = f.client.job["id"]
            f.task.update(session=new_session)
            f.client.poll()
            self.assertIsNone(f.client.target)
            self.assertIsNone(f.client.job)
            with self.assertRaises(Stopped):
                f.client.approve(prompt, 0)
            self.assertEqual(f.editor.inputs, [])
        f = Fixture()
        f.pending()
        f.task.update(owner="B")
        with self.assertRaises(Stopped):
            f.client.poll()
        self.assertEqual(f.editor.inputs, [])


class Faults(unittest.TestCase):
    def test_disconnect_before_after_dispatch_and_lost_receipt(self):
        for boundary in ("claim", "result"):
            f = Fixture()
            f.pending()
            prompt = f.client.job["id"]

            def fault(action, boundary=boundary):
                if action == boundary:
                    raise TimeoutError

            f.fault = fault
            with self.assertRaises(TimeoutError):
                f.approve()
            expected = ["once"] if boundary == "result" else []
            self.assertEqual(f.editor.inputs, expected)
            self.assertEqual(f.client.uncertain, bool(expected))
            with self.assertRaises(Stopped):
                f.client.approve(prompt, 0)
            f.client.close()
            # Two failed reconnects cannot re-approve an old prompt.
            for _ in range(2):
                restarted = Session(f.post, SECRET, f.editor, threading.Event())
                f.fault = lambda action: require(action != "poll")
                restarted.connect()
                with self.assertRaises(Stopped):
                    restarted.poll()
                self.assertIsNone(restarted.target)
            f.fault = lambda _a: None
            restarted.poll()
            restarted.select(TARGET)
            with self.assertRaises(Stopped):
                restarted.approve(prompt, 0)
            self.assertEqual(f.editor.inputs, expected)

    def test_suspended_or_changed_desktop_at_each_boundary(self):
        for phase, fault in itertools.product(
            ("before", "claim", "during"), ("clock", "manual", "focus", "stop")
        ):
            with self.subTest(phase=phase, fault=fault):
                f = Fixture()
                f.pending()

                def inject(f=f, fault=fault):
                    if fault == "clock":
                        f.now += 80
                    if fault == "manual":
                        f.editor.input_time += 1
                    if fault == "focus":
                        f.editor.window = None
                    if fault == "stop":
                        f.stop.set()

                if phase == "before":
                    inject()
                elif phase == "claim":
                    f.fault = lambda action: inject() if action == "claim" else None
                else:
                    f.editor.before = inject
                with self.assertRaises(Stopped):
                    f.client.approve(f.client.job["id"], 0)
                self.assertEqual(f.editor.inputs, [])
                if phase != "before":
                    self.assertIs(f.outbound[-1]["executed"], False)

    def test_stop_during_initial_activity_query_prevents_capture(self):
        f = Fixture()
        f.client.select(TARGET)
        f.offer()
        f.editor.activity = lambda: f.stop.set() or 0
        with self.assertRaises(Stopped):
            f.client.approve(f.client.job["id"], 0)
        self.assertEqual(f.editor.observations, 0)
        self.assertEqual(f.outbound[-1]["action"], "poll")

    def test_stop_or_timeout_during_final_activity_query(self):
        for kind, reason in itertools.product(("type", "click"), ("stop", "deadline")):
            f = Fixture()
            f.observe()
            args = {"text": "once"} if kind == "type" else {"x": 0, "y": 0}
            f.offer(kind, frame=FRAME, **args)

            def activity(f=f, reason=reason):
                if f.outbound[-1]["action"] == "poll":
                    if reason == "stop":
                        f.stop.set()
                    else:
                        f.now += 3
                return 0

            f.editor.before = lambda f=f, activity=activity: setattr(
                f.editor, "activity", activity
            )
            with self.assertRaises(Stopped):
                f.approve()
            self.assertEqual(f.editor.inputs, [])
            self.assertFalse(f.client.uncertain)
            self.assertIs(f.outbound[-1]["executed"], False)

    def test_remote_stop_during_slow_desktop_check(self):
        f = Fixture()
        f.pending()
        f.editor.before = lambda: f.task.update(session=None)
        with self.assertRaises(Stopped):
            f.approve()
        self.assertEqual(f.editor.inputs, [])
        self.assertFalse(f.client.uncertain)

    def test_inflight_stop_prevents_late_observation(self):
        f = Fixture()
        f.client.select(TARGET)
        f.offer()
        entered = threading.Event()

        def wait_for_stop(action):
            if action == "claim":
                entered.set()
                self.assertTrue(f.stop.wait(2))

        f.fault = wait_for_stop
        errors = []

        def request():
            try:
                f.approve()
            except Stopped:
                errors.append("stopped")

        worker = threading.Thread(target=request)
        worker.start()
        self.assertTrue(entered.wait(2))
        f.stop.set()
        worker.join(2)
        self.assertEqual(errors, ["stopped"])
        self.assertFalse(any("image" in item for item in f.outbound))

    def test_duplicate_stale_or_malformed_request(self):
        for mode in ("duplicate", "stale", "expired", "late", "frame", "replacement"):
            f = Fixture()
            f.observe()
            if mode == "duplicate":
                f.count -= 1
            if mode == "expired":
                f.now += 60
            if mode == "stale":
                f.editor.version += 1
            with self.assertRaises(Stopped):
                f.offer("type", frame=OTHER if mode == "frame" else FRAME, text="no")
                if mode == "replacement":
                    f.offer()
                if mode == "late":
                    f.now += 55
                f.approve()
            self.assertEqual(f.editor.inputs, [])


class Policy(unittest.TestCase):
    def test_permission_truth_table(self):
        # The local choice and server policy must both allow edits.
        cases = itertools.product(
            (False, True),
            ("view", "control"),
            ("observe", "click", "type", "send"),
            (False, True),
        )
        for local, policy, operation, observed in cases:
            f = Fixture(local, policy)
            if observed:
                f.observe()
            else:
                f.client.select(TARGET)
            args = {
                "observe": {},
                "click": {"frame": FRAME, "x": 0, "y": 0},
                "type": {"frame": FRAME, "text": "test"},
                "send": {"frame": FRAME},
            }
            expected = operation == "observe" or (
                local
                and observed
                and policy == "control"
                and operation in ("click", "type")
            )
            try:
                f.offer(operation, **args[operation])
                f.approve()
                accepted = True
            except Stopped:
                accepted = False
            self.assertEqual(accepted, expected, (local, policy, operation, observed))
            self.assertEqual(
                len(f.editor.inputs), int(expected and operation != "observe")
            )

    def test_control_truth_table(self):
        cases = itertools.product(
            ("Notepad", "Other"),
            ("Edit", "RichEditD2DPT", "Other"),
            (4, 0, 4 | 32, 4 | 2048, 4 | 0x08000000),
            (True, False),
            (True, False),
        )
        for window, edit, style, elevated, trusted in cases:
            allowed = (
                window == "Notepad"
                and edit != "Other"
                and style == 4
                and trusted
                and not elevated
            )
            self.assertEqual(
                allowed_control(window, edit, style, elevated, trusted), allowed
            )

    def test_generated_text_and_coordinate_bounds(self):
        rng = random.Random(2762)
        text = ["", "a", "x" * 300, "x" * 301, "🖊" * 151, "zero\u200bwidth"]
        text.extend(
            "x" + chr(rng.choice([*range(32), 127, 0x202A, 0x2066, 0xD800]))
            for _ in range(150)
        )
        for i, value in enumerate(text):
            if i in (1, 2):
                self.assertEqual(plain(value, 300), value)
            else:
                with self.assertRaises(Stopped):
                    plain(value, 300)
        points = [True, None, 0, -1, 79, 80, 99, 100, 2**64, 0.0]
        points.extend(rng.randrange(-200, 200) for _ in range(15))
        for x, y in itertools.product(points, repeat=2):
            f = Fixture()
            f.observe()
            expected = (
                type(x) is int and type(y) is int and x in range(100) and y in range(80)
            )
            try:
                f.offer("click", frame=FRAME, x=x, y=y)
                f.approve()
            except Stopped:
                pass
            self.assertEqual(
                f.editor.inputs, [(x, y)] if expected else [], (2762, x, y)
            )

    def test_adjacent_transitions(self):
        # Six reachable grant states. Each arc and its successor are exercised.
        # A new task clears all grants. Protocol errors terminate the connection.
        rules = {
            "initial": {"select": "selected", "read": "waiting"},
            "waiting": {"select": "read"},
            "selected": {"read": "read"},
            "read": {"approve": "seen"},
            "seen": {"edit": "write", "read": "read"},
            "write": {"approve": "selected"},
        }
        actions = (
            "select",
            "read",
            "edit",
            "approve",
            "idle",
            "end",
            "deny",
            "invalid",
        )

        def transition(state, action):
            if state == "off" or action == "deny":
                return "off"
            if action == "end":
                return "initial"
            if action == "idle":
                return state
            return rules[state].get(action, "off")

        prefixes = {"initial": []}
        pending = deque(prefixes)
        while pending:
            state = pending.popleft()
            for action in actions:
                dest = transition(state, action)
                if dest not in prefixes:
                    prefixes[dest] = [*prefixes[state], action]
                    pending.append(dest)
        self.assertEqual(set(prefixes), set(rules) | {"off"})
        paths = 0
        for prefix, first, second in itertools.product(
            prefixes.values(), actions, actions
        ):
            paths += 1
            state = "initial"
            f = Fixture()
            reads, edits = 0, 0
            for act in [*prefix, first, second]:
                expected = transition(state, act)
                reads += int(state == "read" and act == "approve")
                edits += int(state == "write" and act == "approve")
                try:
                    if act == "select":
                        f.client.select(TARGET)
                    elif act == "read":
                        f.offer()
                    elif act in ("edit", "invalid"):
                        f.offer(
                            "type" if act == "edit" else "command",
                            frame=FRAME,
                            text="x",
                        )
                    elif act == "approve":
                        f.client.approve((f.client.job or {}).get("id"), 0)
                    elif act == "idle":
                        f.client.poll()
                    elif act == "end":
                        f.task["session"] = None
                        f.client.poll()
                        f.task["session"] = SESSION
                        f.client.poll()
                    else:
                        f.client.close()
                except Stopped:
                    f.client.close()
                if f.stop.is_set():
                    actual = "off"
                elif not f.client.target:
                    actual = "waiting" if f.client.job else "initial"
                elif f.client.job:
                    actual = "read" if f.client.job["kind"] == "observe" else "write"
                else:
                    actual = "seen" if f.client.frame else "selected"
                self.assertEqual(
                    (actual, f.editor.observations, len(f.editor.inputs)),
                    (expected, reads, edits),
                    (prefix, first, second),
                )
                state = expected
        self.assertEqual(paths, 448)


class StorageAndTransport(unittest.TestCase):
    def test_encrypted_record_reopen_other_user_and_write_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            records = {}

            def seal(payload):
                records[b"user-bound envelope"] = payload
                return b"user-bound envelope"

            vault = Vault(directory, seal, records.__getitem__)
            server = Mock(return_value={"credential": SECRET})
            self.assertEqual(
                pair(server, vault, "https://cage.example", "Desk", OTHER), SECRET
            )
            self.assertNotIn(SECRET.encode(), vault.path.read_bytes())
            reopened = Vault(directory, seal, records.__getitem__)
            self.assertEqual(reopened.load(), ("https://cage.example", "Desk", SECRET))
            with self.assertRaises(KeyError):
                Vault(directory, seal, {}.__getitem__).load()
            vault.forget()
            self.assertIsNone(reopened.load())
            for boundary in ("os.fsync", "os.link"):
                with patch(boundary, side_effect=OSError), self.assertRaises(OSError):
                    pair(server, vault, "https://cage.example", "Desk", OTHER)
                self.assertEqual(server.call_args.kwargs["action"], "revoke")
                self.assertEqual(list(vault.path.parent.iterdir()), [])
            pair(server, vault, "https://cage.example", "Desk", OTHER)
            vault.path.write_bytes(b"corrupt")
            with self.assertRaises(KeyError):
                vault.load()

    def test_exclusive_storage_preserves_first_pairing(self):
        with tempfile.TemporaryDirectory() as directory:
            vault = Vault(directory, lambda data: data[::-1], lambda data: data[::-1])
            vault.save("https://cage.example", "first", SECRET)
            with self.assertRaises(FileExistsError):
                vault.save("https://other.example", "second", OTHER)
            self.assertEqual(vault.load(), ("https://cage.example", "first", SECRET))

    def test_origin_rules_and_no_redirects(self):
        for valid in ("https://cage.example", "http://127.0.0.1:8080", "http://[::1]"):
            self.assertEqual(origin(valid + "/"), valid)
        self.assertEqual(origin("http://localhost"), "http://127.0.0.1")
        for invalid in (
            "https://user@cage.example",
            "https://cage.example/path",
            "https://cage.example:0",
            "http://cage.example",
            "http://127.0.0.1.example",
            "https://cage.example?foo",
            "http://192.0.2.40",
            "http://localhost:99999",
            "https://x\r\ny",
            "file:///fixture",
            "https://test#fragment",
        ):
            with self.assertRaises((ValueError, Stopped)):
                origin(invalid)
        for code, body in (
            (307, b"{}"),
            (401, b"{}"),
            (200, b"[]"),
            (200, b"x" * 8193),
        ):
            with patch("http.client.HTTPSConnection") as constructor:
                connection = constructor.return_value
                reply = connection.getresponse.return_value
                reply.status, reply.read.return_value = code, body
                with self.assertRaises(Stopped):
                    Transport("https://cage.example")(SECRET, action="connect")
                self.assertEqual(connection.request.call_count, 1)
                self.assertNotIn(SECRET, repr(connection.request.call_args.args[:3]))
                connection.close.assert_called_once()


class NativeAdapter(unittest.TestCase):
    def test_edit_messages_are_limited_to_this_caret(self):
        # Exercise the real adapter with a virtual editor, including repeat
        # verification. Neither ctypes.windll nor a Windows process is opened.
        adapter = object.__new__(Notepad)
        adapter.current = lambda: TARGET
        adapter.pixels = lambda _target: b"visible editor"
        adapter.gui = Mock()
        adapter.gui.WindowFromPoint.return_value = TARGET.edit
        selection = [0]
        text = ["draft"]

        def send(target, message, a=0, b=0):
            self.assertEqual(target.edit, TARGET.edit)
            if message == 0xB0:
                return selection[0]
            if message == 0x0E:
                return len(text[0])
            if message == 0xD7:
                return 2
            if message == 0xB1:
                self.assertEqual(a, b)
                selection[0] = a << 16 | a
            elif message == 0xC2:
                index = selection[0] >> 16
                text[0] = text[0][:index] + ctypes.wstring_at(b) + text[0][index:]
            else:
                self.fail(message)
            return 0

        adapter.message = send

        def apply(kind, **args):
            stamp, _ = adapter.snapshot(TARGET)
            adapter.apply(TARGET, stamp, kind, args, lambda: None)

        apply("click", x=17, y=9)
        self.assertEqual(selection[0], 2 << 16 | 2)
        apply("type", text="x")
        self.assertEqual(text[0], "drxaft")
        selection[0] = 2 << 16 | 1
        with self.assertRaises(Stopped):
            apply("type", text="never")
        self.assertEqual(text[0], "drxaft")

    def test_stale_frame_overlay_and_rich_edit_click_fail_closed(self):
        adapter = object.__new__(Notepad)
        adapter.gui = Mock()
        adapter.gui.WindowFromPoint.return_value = 42
        adapter.message = Mock()
        adapter.snapshot = lambda _target: (("changed", 0), b"")
        with self.assertRaises(Stopped):
            adapter.apply(TARGET, ("old", 0), "type", {"text": "bad"}, Mock())
        for target in (TARGET, replace(TARGET, kind="RichEditD2DPT")):
            with self.assertRaises(Stopped):
                adapter.apply(target, ("changed", 0), "click", {"x": 1, "y": 2}, Mock())
        adapter.message.assert_not_called()

    def test_editor_must_be_visible_and_unobstructed(self):
        adapter = object.__new__(Notepad)
        gui = adapter.gui = Mock()
        api = adapter.api = Mock()
        adapter.proc = Mock()
        adapter.proc.GetWindowThreadProcessId.return_value = (4, 3)
        adapter.identity = lambda _pid: (False, True)
        adapter.focus = lambda: Mock(active=1, focus=2)
        adapter.dpi = lambda _edit: 96
        adapter.unlocked = lambda: None
        api.GetMonitorInfo.return_value = {"Monitor": (0, 0, 640, 480)}
        gui.GetForegroundWindow.return_value = gui.GetAncestor.return_value = 1
        gui.IsIconic.return_value = False
        gui.GetClassName.side_effect = lambda hwnd: "Notepad" if hwnd == 1 else "Edit"
        gui.GetClientRect.return_value = (0, 0, 100, 80)
        gui.ClientToScreen.return_value = (10, 20)
        gui.GetWindowLong.return_value = 4
        gui.GetWindow.return_value = 0
        gui.WindowFromPoint.return_value = 2
        gui.GetWindowText.return_value = "*Private draft"
        self.assertEqual(adapter.current(), TARGET)
        gui.GetWindow.side_effect = [3, 0]
        gui.GetWindowRect.return_value = (30, 30, 60, 60)
        with self.assertRaises(Stopped):
            adapter.current()
        gui.GetWindow.side_effect = None
        gui.ClientToScreen.return_value = (-2, 10)
        with self.assertRaises(Stopped):
            adapter.current()

    def test_memory_dc_always_released(self):
        for failure in ("dc", "bitmap", "select", "print", None):
            calls = []
            pixels = ctypes.create_string_buffer(b"abcd")
            adapter = object.__new__(Notepad)
            target = replace(TARGET, width=1, height=1)

            def bitmap(
                _dc,
                _header,
                _kind,
                address,
                _file,
                _offset,
                pixels=pixels,
                failure=failure,
            ):
                ctypes.cast(address, ctypes.POINTER(ctypes.c_void_p))[0] = (
                    ctypes.addressof(pixels)
                )
                return None if failure == "bitmap" else 5

            adapter.dc = lambda _, failure=failure: None if failure == "dc" else 4
            adapter.bitmap = bitmap
            adapter.select = lambda *_, failure=failure: (
                None if failure == "select" else 6
            )
            adapter.print_client = lambda *_, failure=failure: failure != "print"
            adapter.flush = lambda: True
            adapter.delete = calls.append
            adapter.delete_dc = calls.append
            if failure:
                with self.assertRaises(Stopped):
                    adapter.pixels(target)
            else:
                self.assertEqual(adapter.pixels(target), b"abcd")
            self.assertEqual(calls, {"dc": [], "bitmap": [4]}.get(failure, [5, 4]))
