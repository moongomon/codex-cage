"""Attended sharing of one Windows display. Input stays inside the local window grants."""

import base64
import ctypes as c
import os
from ctypes import wintypes as w
from dataclasses import dataclass, replace
from io import BytesIO
from pathlib import PureWindowsPath

from helper import require
from notepad import WindowsBase, bind

CAPABILITY = "display-v1"
POINTS = {"move", "click", "double_click", "right_click", "drag", "scroll"}
SHORTCUTS = {
    "tab": 9,
    "enter": 13,
    "escape": 27,
    "space": 32,
    "left": 37,
    "right": 39,
    "up": 38,
    "down": 40,
    "home": 36,
    "end": 35,
    "pageup": 33,
    "pagedown": 34,
    "backspace": 8,
    "delete": 46,
}
CHORDS = {
    "shift+tab",
    "ctrl+a",
    "ctrl+f",
    "ctrl+s",
    "ctrl+z",
    "ctrl+y",
    "ctrl+home",
    "ctrl+end",
    "shift+left",
    "shift+right",
    "shift+up",
    "shift+down",
}


@dataclass(frozen=True)
class Window:
    handle: int
    pid: int
    created: object
    path: str
    kind: str

    @property
    def name(self):
        return PureWindowsPath(self.path).name


@dataclass(frozen=True)
class Display:
    device: str
    rect: tuple
    windows: tuple

    @property
    def title(self):
        return self.device + "\n" + "\n".join(win.name for win in self.windows)

    @property
    def size(self):
        l, t, r, b = self.rect
        require(
            0 < r - l <= 16384
            and 0 < b - t <= 16384
            and (r - l) * (b - t) <= 40_000_000
        )
        scale = min(1, 1920 / max(r - l, b - t))
        return max(1, round((r - l) * scale)), max(1, round((b - t) * scale))

    def point(self, x, y):
        width, height = self.size
        l, t, r, b = self.rect
        require(0 <= x < width and 0 <= y < height)
        return l + (2 * x + 1) * (r - l) // (2 * width), t + (2 * y + 1) * (b - t) // (
            2 * height
        )


def validate(target, kind, args):
    if kind == "key":
        require(
            set(args) == {"frame", "key"}
            and (args["key"] in SHORTCUTS or args["key"] in CHORDS)
        )
        return
    require(kind in POINTS)
    fields = {"frame", "x", "y"}
    if kind == "scroll":
        fields.add("steps")
        require(type(args.get("steps")) is int and 1 <= abs(args["steps"]) <= 10)
    if kind == "drag":
        fields.update(("toX", "toY"))
    require(set(args) == fields)
    for x, y in [("x", "y")] + ([("toX", "toY")] if kind == "drag" else []):
        require(type(args[x]) is int and type(args[y]) is int)
        target.point(args[x], args[y])


def encode(image):
    for quality in (88, 73, 55, 36):
        output = BytesIO()
        image.save(output, format="JPEG", quality=quality)
        if output.tell() <= 1087000:
            return "data:image/jpeg;base64," + base64.b64encode(
                output.getvalue()
            ).decode("ascii")
    require(False)


@dataclass(frozen=True)
class Frame:
    display: Display
    active: Window
    focus: int
    layout: tuple
    pixels: object

    def regions(self):
        # Hints only. Rectangles can overlap or be partly obscured, so every
        # input still requires a live local hit test.
        l, t, r, b = self.display.rect
        width, height = self.display.size
        boxes = []
        for window, (x, y, u, v) in zip(self.display.windows, self.layout, strict=True):
            left = max(0, (x - l) * width // (r - l))
            top = max(0, (y - t) * height // (b - t))
            right = min(width, -(-(u - l) * width // (r - l)))
            bottom = min(height, -(-(v - t) * height // (b - t)))
            if left < right and top < bottom:
                boxes.append(
                    {
                        "left": left,
                        "top": top,
                        "right": right,
                        "bottom": bottom,
                        "active": window == self.active,
                    }
                )
        require(any(box["active"] for box in boxes))
        return boxes


def trajectory(start, end):
    x, y = start
    dx, dy = end[0] - x, end[1] - y
    count = max(1, abs(dx), abs(dy))
    for i in range(count + 1):
        yield x + round(i * dx / count), y + round(i * dy / count)


class Desktop:
    capability = CAPABILITY

    def __init__(self, native):
        self.native = native
        self.target = None

    def choose(self, previous):
        win = self.native.active()
        device, rect = self.native.monitor(win.handle)
        if previous is None:
            return Display(device, rect, (win,))
        require((device, rect) == (previous.device, previous.rect))
        if win in previous.windows:
            return previous
        require(len(previous.windows) < 8)
        return replace(previous, windows=previous.windows + (win,))

    def current(self):
        self.native.unlocked()
        target = self.target
        require(
            target
            and self.native.monitor(target.windows[0].handle)
            == (target.device, target.rect)
        )
        return target

    def activity(self):
        return self.native.activity()

    def scene(self, target):
        require(self.current() == target)
        active = self.native.active()
        require(active in target.windows)
        layout = []
        for window in target.windows:
            require(self.native.window(window.handle) == window)
            layout.append(self.native.rect(window.handle))
        return active, self.native.focus_handle(), tuple(layout)

    def observe(self, target):
        size = target.size
        scene = self.scene(target)
        image = self.native.capture(target.rect)
        require(self.scene(target) == scene)
        # Local resizing also defines the coordinate system given to the model.
        image = image.resize(size)
        return Frame(target, *scene, image), encode(image)

    def recipient(self, stamp, kind, args):
        target = stamp.display
        require(self.scene(target) == (stamp.active, stamp.focus, stamp.layout))
        if kind not in POINTS:
            self.native.check_field(stamp.active, stamp.focus, target.rect)
            return stamp.active, []
        start = target.point(args["x"], args["y"])
        window = self.native.at(start)
        require(window in target.windows)
        path = [start]
        if kind == "drag":
            end = target.point(args["toX"], args["toY"])
            path = list(trajectory(start, end))
            for point in path:
                require(self.native.hit(point) == window.handle)
        if kind == "scroll":
            require(window == stamp.active)
        return window, path

    def apply(self, target, stamp, kind, args, before_input):
        require(target == stamp.display)
        window, path = self.recipient(stamp, kind, args)

        def verify():
            # The final gateway poll can take seconds. Recheck pixels, display
            # geometry, window identity and hit targets after that round trip.
            if path:
                current = self.native.capture(target.rect).resize(target.size)
                points = [(args["x"], args["y"])]
                if kind == "drag":
                    points.append((args["toX"], args["toY"]))
                for x, y in points:
                    area = (x - 12, y - 12, x + 13, y + 13)
                    require(
                        stamp.pixels.crop(area).tobytes()
                        == current.crop(area).tobytes()
                    )
            require(self.recipient(stamp, kind, args) == (window, path))

        self.native.dispatch(window, kind, args, path, before_input, verify)


class Mouse(c.Structure):
    _fields_ = [
        ("x", w.LONG),
        ("y", w.LONG),
        ("data", w.DWORD),
        ("flags", w.DWORD),
        ("time", w.DWORD),
        ("extra", c.c_size_t),
    ]


class Keyboard(c.Structure):
    _fields_ = [
        ("key", w.WORD),
        ("scan", w.WORD),
        ("flags", w.DWORD),
        ("time", w.DWORD),
        ("extra", c.c_size_t),
    ]


class Payload(c.Union):
    _fields_ = [("mouse", Mouse), ("keyboard", Keyboard)]


class Input(c.Structure):
    _fields_ = [("kind", w.DWORD), ("payload", Payload)]


def keyboard_events(kind, args):
    # Use UTF-16 packets. No clipboard, command parser or arbitrary key codes.
    if kind == "type":
        text = args["text"].encode("utf-16-le")
        return [
            (0, int.from_bytes(text[i : i + 2], "little"), flag)
            for i in range(0, len(text), 2)
            for flag in (4, 6)
        ]
    key = args["key"]
    require(key in SHORTCUTS or key in CHORDS)
    modifier, _, key = key.rpartition("+")
    vk = SHORTCUTS[key] if key in SHORTCUTS else ord(key.upper())
    keys = ([16 if modifier == "shift" else 17] if modifier else []) + [vk]
    return [
        (k, 0, up | int(33 <= k <= 40 or k == 46))
        for sequence, up in ((keys, 0), (reversed(keys), 2))
        for k in sequence
    ]


class WindowsDisplay(WindowsBase):
    def __init__(self, stop):
        super().__init__()
        self.stop = stop
        user = c.windll.user32
        h, i = w.HANDLE, c.c_int
        self.blit = bind(
            c.windll.gdi32, "BitBlt", w.BOOL, h, i, i, i, i, h, i, i, w.DWORD
        )
        self.send_input = bind(
            user, "SendInput", w.UINT, w.UINT, c.POINTER(Input), c.c_int
        )
        self.key_state = bind(user, "GetAsyncKeyState", c.c_short, c.c_int)

    def monitor(self, hwnd):
        info = self.api.GetMonitorInfo(self.api.MonitorFromWindow(hwnd, 0))
        return info["Device"], tuple(info["Monitor"])

    def window(self, hwnd):
        gui = self.gui
        require(hwnd and gui.IsWindowVisible(hwnd) and not gui.IsIconic(hwnd))
        _, pid = self.proc.GetWindowThreadProcessId(hwnd)
        require(pid != os.getpid())
        process = self.api.OpenProcess(0x1000, False, pid)
        token = self.security.OpenProcessToken(process, 8)
        require(
            not self.security.GetTokenInformation(token, self.security.TokenElevation)
        )
        path, size = c.create_unicode_buffer(32768), w.DWORD(32768)
        require(self.path(int(process), 0, path, c.byref(size)))
        kind = gui.GetClassName(hwnd)
        require(
            kind
            not in (
                "Shell_TrayWnd",
                "Progman",
                "WorkerW",
                "ConsoleWindowClass",
                "CASCADIA_HOSTING_WINDOW_CLASS",
            )
        )
        require(
            PureWindowsPath(path.value).name.lower()
            not in (
                "cmd.exe",
                "powershell.exe",
                "pwsh.exe",
                "windowsterminal.exe",
                "conhost.exe",
                "credentialuibroker.exe",
                "consent.exe",
                "logonui.exe",
                "taskmgr.exe",
                "regedit.exe",
            )
        )
        return Window(
            hwnd,
            pid,
            self.proc.GetProcessTimes(process)["CreationTime"],
            path.value,
            kind,
        )

    def active(self):
        self.unlocked()
        return self.window(self.gui.GetForegroundWindow())

    def focus_handle(self):
        return self.focus().focus

    def rect(self, hwnd):
        return self.gui.GetWindowRect(hwnd)

    def hit(self, point):
        child = self.gui.WindowFromPoint(point)
        require(child)
        return self.gui.GetAncestor(child, 2)

    def at(self, point):
        return self.window(self.hit(point))

    def check_field(self, window, focus, screen):
        require(focus and self.gui.GetAncestor(focus, 2) == window.handle)
        require(self.gui.IsWindowEnabled(focus) and self.gui.IsWindowVisible(focus))
        if "edit" in self.gui.GetClassName(focus).lower():
            require(not self.gui.GetWindowLong(focus, -16) & 0x20)
        l, t, r, b = screen
        x, y, u, v = self.rect(focus)
        if not (l <= x < u <= r and t <= y < v <= b):
            # Maximized windows may have invisible resize borders beyond
            # the monitor. Their actual client area still must fit.
            _, _, width, height = self.gui.GetClientRect(focus)
            x, y = self.gui.ClientToScreen(focus, (0, 0))
            require(l <= x < x + width <= r and t <= y < y + height <= b)

    def capture(self, rect):
        from PIL import Image, ImageDraw

        # Copy just the selected monitor. Cover the local helper and any
        # other windows owned by this process before encoding.
        x, y, r, b = rect
        width, height = r - x, b - y
        self.unlocked()
        require(not self.stop.is_set())

        def exclusions():
            masks = []

            def visit(hwnd, _):
                if (
                    self.gui.IsWindowVisible(hwnd)
                    and self.proc.GetWindowThreadProcessId(hwnd)[1] == os.getpid()
                ):
                    masks.append(self.rect(hwnd))
                return True

            self.gui.EnumWindows(visit, None)
            return masks

        masks = exclusions()
        source = self.gui.GetDC(0)
        require(source)
        try:

            def paint(dc):
                return not self.stop.is_set() and self.blit(
                    dc, 0, 0, width, height, source, x, y, 0x40CC0020
                )

            pixels = self.dib(width, height, paint)
        finally:
            self.gui.ReleaseDC(0, source)
        image = Image.frombytes("RGB", (width, height), pixels, "raw", "BGRX")
        for l, t, u, v in masks + exclusions():
            ImageDraw.Draw(image).rectangle(
                (l - x - 4, t - y - 4, u - x + 4, v - y + 4), fill="#303039"
            )
        require(not self.stop.is_set())
        return image

    def events(self, kind, args, path, geometry):
        if kind in ("key", "type"):
            return [
                Input(1, Payload(keyboard=Keyboard(*event)))
                for event in keyboard_events(kind, args)
            ]

        def mouse(flags, x=0, y=0, data=0):
            return Input(0, Payload(mouse=Mouse(x, y, data, flags)))

        l, t, width, height = geometry

        def absolute(offset, extent):
            # Use the center where possible. On very wide desktops rounding
            # down can land on a neighbour. Reject unrepresentable pixels.
            value = (offset * 65536 + max(extent - 1, 32768)) // extent
            require(0 <= value < 65536 and value * extent // 65536 == offset)
            return value

        def move(point):
            x, y = point
            require(l <= x < l + width and t <= y < t + height)
            return mouse(0xC001, absolute(x - l, width), absolute(y - t, height))

        events = [move(path[0])]
        if kind == "drag":
            events.append(mouse(2))
            events.extend(move(p) for p in path[1 :: max(1, len(path) // 48)])
            events.extend((move(path[-1]), mouse(4)))
        elif kind == "scroll":
            events.append(mouse(0x800, data=args["steps"] * 120))
        elif kind != "move":
            down, up = (8, 16) if kind == "right_click" else (2, 4)
            events.extend(
                [mouse(down), mouse(up)] * (2 if kind == "double_click" else 1)
            )
        return events

    def dispatch(self, window, kind, args, path, before_input, verify):
        def metrics():
            return tuple(self.api.GetSystemMetrics(i) for i in (76, 77, 78, 79))

        original = metrics()
        events = self.events(kind, args, path, original)
        batch = (Input * len(events))(*events)

        def final_check():
            verify()
            require(metrics() == original)
            require(
                not any(
                    self.key_state(k) & 0x8000 for k in (1, 2, 4, 16, 17, 18, 91, 92)
                )
            )

        before_input(final_check)
        require(metrics() == original and not self.stop.is_set())
        sent = self.send_input(len(batch), batch, c.sizeof(Input))
        if 0 < sent < len(batch):
            # On partial delivery only release keys/buttons already pressed.
            held = {}
            for event in events[:sent]:
                if event.kind == 1:
                    k = event.payload.keyboard
                    identity = (k.key, k.scan)
                    if k.flags & 2:
                        held.pop(identity, None)
                    else:
                        held[identity] = Input(
                            1, Payload(keyboard=Keyboard(k.key, k.scan, k.flags | 2))
                        )
                else:
                    flag = event.payload.mouse.flags
                    if flag in (2, 8):
                        held[flag] = Input(0, Payload(mouse=Mouse(0, 0, 0, flag * 2)))
                    elif flag in (4, 16):
                        held.pop(flag // 2, None)
            if held:
                releases = (Input * len(held))(*reversed(held.values()))
                self.send_input(len(held), releases, c.sizeof(Input))
        require(sent == len(batch))
