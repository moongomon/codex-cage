"""Synthetic display and app windows. No physical display, input or socket required."""

import itertools
import random
import threading
import unittest
from dataclasses import replace
from unittest.mock import Mock, patch

from desktop import (
    CHORDS,
    SHORTCUTS,
    Desktop,
    Display,
    Window,
    WindowsDisplay,
    keyboard_events,
    validate,
)
from helper import Stopped
from test_windows import FRAME, Fixture

A = Window(1, 20, 1, "Alpha.exe", "Sheet")
B = Window(2, 21, 1, "Beta.exe", "Canvas")
C = Window(3, 22, 1, "Beta.exe", "Canvas")
RECT = (-32, 80, 0, 112)


class Bitmap:
    def __init__(self, version):
        self.version = version

    def resize(self, dimensions):
        assert dimensions == (32, 32)
        return self

    def crop(self, area):
        return self

    def tobytes(self):
        return str(self.version).encode()


class Board:
    """A mock compositor. B overlaps the right half of A. C can occlude both."""

    def __init__(self):
        self.front = A
        self.visible = {w.handle: w for w in (A, B, C)}
        self.blocked = False
        self.inputs = []
        self.captures = 0
        self.revision = 0
        self.screen = RECT
        self.overlay = None
        self.time = 0

    def unlocked(self):
        if self.blocked:
            raise Stopped()

    def activity(self):
        return self.time

    def active(self):
        return self.front

    def window(self, handle):
        return self.visible[handle]

    def focus_handle(self):
        return self.front.handle

    def monitor(self, _handle):
        return ("Test display", self.screen)

    def rect(self, handle):
        return RECT if handle == 1 else (-16, 80, 0, 112)

    def check_field(self, window, focus, screen):
        if self.front != window or focus != window.handle or screen != RECT:
            raise Stopped()

    def capture(self, rect):
        assert rect == RECT
        self.captures += 1
        return Bitmap(self.revision)

    def at(self, point):
        if self.overlay == point:
            return C
        return B if point[0] >= -16 else A

    def hit(self, point):
        return self.at(point).handle

    def dispatch(self, window, kind, args, path, before_input, verify):
        before_input(verify)
        self.inputs.append(
            (window.handle, kind, args.get("text") or args.get("key") or path[-1])
        )
        if kind in ("click", "double_click", "right_click"):
            self.front = window
        self.revision += 1


def setup(control=True, policy="control"):
    f = Fixture(control, policy)
    board = Board()
    desktop = Desktop(board)
    f.client.desktop = desktop
    f.client.display = True
    f.client.select(desktop.choose(None))
    return f, board


def observe(f):
    f.offer()
    with patch("desktop.encode", return_value="data:image/jpeg;base64,/9j/YQ=="):
        f.approve()


class DisplayTests(unittest.TestCase):
    def test_cross_window_and_menu_actions(self):
        f, b = setup()
        b.front = B
        f.client.select(f.client.desktop.choose(f.client.target))
        for kind, args in (
            ("click", {"x": 0, "y": 0}),
            ("key", {"key": "ctrl+f"}),
            ("type", {"text": "合计"}),
            ("move", {"x": 12, "y": 5}),
            ("scroll", {"x": 11, "y": 8, "steps": -10}),
            ("double_click", {"x": 31, "y": 31}),
            ("drag", {"x": 18, "y": 1, "toX": 31, "toY": 9}),
            ("right_click", {"x": 24, "y": 1}),
        ):
            observe(f)
            self.assertEqual(f.outbound[-1]["size"], {"width": 32, "height": 32})
            self.assertEqual(f.outbound[-1]["window"], "Desktop")
            self.assertEqual(
                f.outbound[-1]["regions"],
                [
                    {
                        "left": 0,
                        "top": 0,
                        "right": 32,
                        "bottom": 32,
                        "active": b.front == A,
                    },
                    {
                        "left": 16,
                        "top": 0,
                        "right": 32,
                        "bottom": 32,
                        "active": b.front == B,
                    },
                ],
            )
            self.assertNotIn(".exe", str(f.outbound))
            f.offer(kind, frame=FRAME, **args)
            f.approve()
            self.assertIsNone(f.client.frame)
        self.assertEqual(
            b.inputs,
            [
                (1, "click", (-32, 80)),
                (1, "key", "ctrl+f"),
                (1, "type", "合计"),
                (1, "move", (-20, 85)),
                (1, "scroll", (-21, 88)),
                (2, "double_click", (-1, 111)),
                (2, "drag", (-1, 89)),
                (2, "right_click", (-8, 81)),
            ],
        )

    def test_rule_table_for_authorized_target_at_delivery(self):
        for local, policy, add_b, hit_b, blocked in itertools.product(
            (False, True),
            ("view", "control"),
            (False, True),
            (False, True),
            (False, True),
        ):
            f, b = setup(local, policy)
            if add_b:
                b.front = B
                f.client.select(f.client.desktop.choose(f.client.target))
            observe(f)
            b.blocked = blocked
            with self.subTest(
                local=local, mode=policy, b=add_b, hit_b=hit_b, locked=blocked
            ):
                try:
                    f.offer("click", frame=FRAME, x=25 if hit_b else 0, y=0)
                    f.approve()
                except Stopped:
                    pass
                self.assertEqual(
                    len(b.inputs),
                    int(
                        local
                        and policy == "control"
                        and (add_b or not hit_b)
                        and not blocked
                    ),
                )

    def test_faults_during_final_poll(self):
        for change in (
            "swap",
            "overlay",
            "move",
            "stop",
            "focus",
            "monitor",
            "pixels",
            "locked",
        ):
            f, b = setup()
            observe(f)
            f.offer("drag", frame=FRAME, x=0, y=0, toX=12, toY=0)

            def disturb(action, b=b, change=change, f=f):
                if action != "poll":
                    return
                if change == "swap":
                    b.visible[1] = replace(A, created=2)
                if change == "overlay":
                    b.overlay = (-25, 80)
                if change == "move":
                    b.time += 1
                if change == "stop":
                    f.stop.set()
                if change == "focus":
                    b.front = C
                if change == "monitor":
                    b.screen = (10, 10, 42, 42)
                if change == "pixels":
                    b.revision += 1
                if change == "locked":
                    b.blocked = True

            f.fault = disturb
            with self.subTest(change=change), self.assertRaises(Stopped):
                f.approve()
            self.assertFalse(f.client.uncertain)
            self.assertEqual(b.inputs, [])
            self.assertIs(f.outbound[-1]["executed"], False)

    def test_generated_image_mapping_and_bounds(self):
        randomizer = random.Random(173627)
        for i in range(600):
            x, y = (randomizer.randint(-9000, 9000) for _ in range(2))
            w, h = randomizer.randint(1, 7680), randomizer.randint(1, 4320)
            d = Display("T", (x, y, x + w, y + h), (A,))
            width, height = d.size
            px, py = randomizer.randrange(width), randomizer.randrange(height)
            with self.subTest(seed=173627, i=i):
                u, v = d.point(px, py)
                self.assertTrue(x <= u < x + w and y <= v < y + h)
                self.assertLessEqual(
                    abs((u - x + 0.5) * width / w - (px + 0.5)), 0.500001
                )
                self.assertLessEqual(
                    abs((v - y + 0.5) * height / h - (py + 0.5)), 0.500001
                )
                for sx, sy in (
                    (width, py),
                    (-1, py),
                    (px, height),
                    (px, -1),
                    (False, 0),
                ):
                    with self.assertRaises(Stopped):
                        validate(d, "click", {"frame": FRAME, "x": sx, "y": sy})

    def test_key_chords_and_unicode_are_balanced(self):
        d = Display("Test", RECT, (A,))
        for key in set(SHORTCUTS) | CHORDS:
            args = {"frame": FRAME, "key": key}
            validate(d, "key", args)
            events = keyboard_events("key", args)
            self.assertEqual(
                [k for k, _, flag in events if not flag & 2],
                [k for k, _, flag in reversed(events) if flag & 2],
            )
        for key in ("win+r", "alt+tab", "ctrl+alt+delete", "ctrl+v", "", "a\nb"):
            with self.assertRaises(Stopped):
                validate(d, "key", {"frame": FRAME, "key": key})
        text = "测试📊"
        events = keyboard_events("type", {"text": text})
        self.assertEqual(
            b"".join(
                scan.to_bytes(2, "little") for _, scan, flag in events if flag == 4
            ),
            text.encode("utf-16-le"),
        )

    def test_extreme_virtual_display_widths_never_round_into_another_window(self):
        n = WindowsDisplay.__new__(WindowsDisplay)
        for width in (1920, 38400, 65536, 100000):
            for x in (0, 1, 15419 % width, width - 1):
                with self.subTest(width=width, x=x):
                    try:
                        event = n.events(
                            "click", {}, [(x - 15360, 12)], (-15360, 0, width, 96)
                        )[0]
                    except Stopped:
                        self.assertGreater(width, 65536)
                    else:
                        self.assertEqual(event.payload.mouse.x * width // 65536, x)

    def test_virtual_desktop_change_and_partial_delivery(self):
        for kind, args, path in (
            ("drag", {}, [(0, 0), (1, 1)]),
            ("key", {"key": "ctrl+f"}, []),
        ):
            for fault in ("unplug", "partial"):
                n = WindowsDisplay.__new__(WindowsDisplay)
                metrics = [0, 0, 100, 100]
                n.api = Mock()
                n.api.GetSystemMetrics.side_effect = lambda i, m=metrics: m[i - 76]
                n.stop = threading.Event()
                n.key_state = lambda k: 0
                n.send_input = Mock(side_effect=[2, 2])

                def grant(verify, m=metrics, f=fault):
                    if f == "unplug":
                        m[0] = -100
                    verify()

                with self.assertRaises(Stopped):
                    n.dispatch(A, kind, args, path, grant, lambda: None)
                if fault == "unplug":
                    n.send_input.assert_not_called()
                else:
                    self.assertEqual(n.send_input.call_count, 2)
                    count, batch, _ = n.send_input.call_args.args
                    if kind == "drag":
                        self.assertEqual((count, batch[0].payload.mouse.flags), (1, 4))
                    else:
                        self.assertEqual(count, 2)
                        self.assertTrue(
                            all(event.payload.keyboard.flags & 2 for event in batch)
                        )
