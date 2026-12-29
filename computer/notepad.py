"""Windows adapter for a single foreground Notepad edit control.

Never reads a desktop bitmap, moves the system pointer, synthesizes keystrokes
or posts generic input. Unrecognized controls and failed Win32 calls fail closed.
"""

import base64
import ctypes as c
import struct
from ctypes import wintypes as w
from dataclasses import dataclass
from hashlib import sha256
from io import BytesIO
from pathlib import PureWindowsPath

from helper import require


@dataclass(frozen=True)
class Target:
    window: int
    edit: int
    process: int
    thread: int
    title: str
    kind: str
    x: int
    y: int
    width: int
    height: int
    dpi: int


class ThreadInfo(c.Structure):
    _fields_ = [
        ("size", w.DWORD),
        ("flags", w.DWORD),
        ("active", w.HWND),
        ("focus", w.HWND),
        ("capture", w.HWND),
        ("menu", w.HWND),
        ("move", w.HWND),
        ("caret", w.HWND),
        ("rect", w.RECT),
    ]


class LastInput(c.Structure):
    _fields_ = [("size", w.UINT), ("time", w.DWORD)]


def bind(lib, name, result, *args):
    fn = getattr(lib, name)
    fn.restype, fn.argtypes = result, args
    return fn


def allowed_control(window_class, edit_class, style, elevated, trusted):
    return (
        trusted
        and not elevated
        and window_class == "Notepad"
        and edit_class in ("Edit", "RichEditD2DPT")
        and bool(style & 4)  # ES_MULTILINE
        and not style & (0x20 | 0x800 | 0x08000000)  # password, read-only, disabled
    )


def jpeg(width, height, pixels):
    from PIL import Image

    image = Image.frombytes("RGB", (width, height), pixels, "raw", "BGRX")
    output = BytesIO()
    image.save(output, format="JPEG", quality=85, subsampling=0)
    encoded = base64.b64encode(output.getvalue()).decode("ascii")
    require(len(encoded) <= 1449900)
    return "data:image/jpeg;base64," + encoded


class WindowsBase:
    def __init__(self):
        import win32api
        import win32gui
        import win32process
        import win32security
        import win32ts

        self.api, self.gui, self.proc = win32api, win32gui, win32process
        self.security, self.ts = win32security, win32ts
        user, kernel, gdi = c.windll.user32, c.windll.kernel32, c.windll.gdi32
        h, u, p = w.HANDLE, w.UINT, c.c_void_p
        self.gui_info = bind(user, "GetGUIThreadInfo", w.BOOL, u, p)
        self.last_input = bind(user, "GetLastInputInfo", w.BOOL, p)
        self.dpi = bind(user, "GetDpiForWindow", u, h)
        self.input_desktop = bind(user, "OpenInputDesktop", h, u, w.BOOL, u)
        self.desktop_info = bind(
            user, "GetUserObjectInformationW", w.BOOL, h, c.c_int, p, u, p
        )
        self.close_desktop = bind(user, "CloseDesktop", w.BOOL, h)
        self.path = bind(kernel, "QueryFullProcessImageNameW", w.BOOL, h, u, p, p)
        self.family = bind(kernel, "GetPackageFamilyName", w.LONG, h, p, p)
        self.send = bind(
            user, "SendMessageTimeoutW", c.c_ssize_t, h, u, w.WPARAM, w.LPARAM, u, u, p
        )
        self.dc = bind(gdi, "CreateCompatibleDC", h, h)
        self.bitmap = bind(gdi, "CreateDIBSection", h, h, p, u, p, h, u)
        self.select = bind(gdi, "SelectObject", h, h, h)
        self.flush = bind(gdi, "GdiFlush", w.BOOL)
        self.delete = bind(gdi, "DeleteObject", w.BOOL, h)
        self.delete_dc = bind(gdi, "DeleteDC", w.BOOL, h)
        self.print_client = bind(user, "PrintWindow", w.BOOL, h, h, u)

    def dib(self, width, height, paint):
        header = struct.pack("<IiiHH6I", 40, width, -height, 1, 32, 0, 0, 0, 0, 0, 0)
        dc = self.dc(None)
        require(dc)
        bitmap = previous = None
        try:
            address = c.c_void_p()
            bitmap = self.bitmap(dc, header, 0, c.byref(address), None, 0)
            require(bitmap and address.value)
            previous = self.select(dc, bitmap)
            require(previous and paint(dc) and self.flush())
            data = c.string_at(address, width * height * 4)
            require(data.strip(b"\0"))
            return data
        finally:
            if previous:
                self.select(dc, previous)
            if bitmap:
                self.delete(bitmap)
            self.delete_dc(dc)

    def activity(self):
        info = LastInput(c.sizeof(LastInput))
        require(self.last_input(c.byref(info)))
        return info.time

    def unlocked(self):
        ts = self.ts
        state = ts.WTSQuerySessionInformation(
            ts.WTS_CURRENT_SERVER_HANDLE, ts.WTS_CURRENT_SESSION, ts.WTSConnectState
        )
        require(state == ts.WTSActive)
        desktop = self.input_desktop(0, False, 1)  # DESKTOP_READOBJECTS
        require(desktop)
        try:
            name, size = c.create_unicode_buffer(256), w.DWORD()
            require(self.desktop_info(desktop, 2, name, c.sizeof(name), c.byref(size)))
            require(name.value == "Default")
        finally:
            self.close_desktop(desktop)

    def focus(self):
        info = ThreadInfo(c.sizeof(ThreadInfo))
        require(self.gui_info(0, c.byref(info)))
        require(
            info.active and info.focus and not (info.capture or info.menu or info.move)
        )
        return info


class Notepad(WindowsBase):
    def identity(self, pid):
        process = self.api.OpenProcess(
            0x1000, False, pid
        )  # PROCESS_QUERY_LIMITED_INFORMATION
        token = self.security.OpenProcessToken(process, 8)  # TOKEN_QUERY
        elevated = self.security.GetTokenInformation(
            token, self.security.TokenElevation
        )
        path, size = c.create_unicode_buffer(1024), w.DWORD(1024)
        require(self.path(int(process), 0, path, c.byref(size)))
        executable = PureWindowsPath(path.value)
        require(executable.name.lower() == "notepad.exe")
        system = PureWindowsPath(self.api.GetSystemDirectory())
        trusted = executable.parent in (system, system.parent)
        if not trusted:
            family, size = c.create_unicode_buffer(256), w.DWORD(256)
            trusted = (
                self.family(int(process), c.byref(size), family) == 0
                and family.value == "Microsoft.WindowsNotepad_8wekyb3d8bbwe"
            )
        return elevated, trusted

    def current(self):
        self.unlocked()
        gui = self.gui
        info = self.focus()
        window, edit = info.active, info.focus
        require(
            window == gui.GetForegroundWindow() and gui.GetAncestor(edit, 2) == window
        )
        require(
            gui.IsWindowVisible(window)
            and not gui.IsIconic(window)
            and gui.IsWindowEnabled(window)
            and gui.IsWindowVisible(edit)
            and gui.IsWindowEnabled(edit)
            and gui.GetClassName(window) == "Notepad"
        )
        thread, pid = self.proc.GetWindowThreadProcessId(edit)
        require((thread, pid) == self.proc.GetWindowThreadProcessId(window))
        kind = gui.GetClassName(edit)
        require(
            allowed_control(
                gui.GetClassName(window),
                kind,
                gui.GetWindowLong(edit, -16),
                *self.identity(pid),
            )
        )
        _, _, width, height = gui.GetClientRect(edit)
        x, y = gui.ClientToScreen(edit, (0, 0))
        dpi = self.dpi(edit)
        require(
            1 <= width <= 4096
            and 1 <= height <= 4096
            and width * height <= 5_000_000
            and dpi
        )
        # A hidden or obscured editor cannot be reliably approved by its user.
        monitor = self.api.MonitorFromWindow(window, 0)
        require(monitor)
        left, top, right, bottom = self.api.GetMonitorInfo(monitor)["Monitor"]
        require(left <= x and top <= y and right >= x + width and bottom >= y + height)
        above = gui.GetWindow(window, 3)  # GW_HWNDPREV
        count = 0
        while above:
            count += 1
            require(count <= 256)
            if gui.IsWindowVisible(above) and not gui.IsIconic(above):
                left, top, right, bottom = gui.GetWindowRect(above)
                require(
                    right <= x or bottom <= y or left >= x + width or top >= y + height
                )
            above = gui.GetWindow(above, 3)
        require(gui.WindowFromPoint((x + width // 2, y + height // 2)) == edit)
        return Target(
            window,
            edit,
            pid,
            thread,
            gui.GetWindowText(window).removeprefix("*"),
            kind,
            x,
            y,
            width,
            height,
            dpi,
        )

    def pixels(self, target):
        # PW_CLIENTONLY. The editor paints into private memory. No screen-copy
        # fallback is permitted, even on unsupported versions of Notepad.
        width, height = target.width, target.height
        return self.dib(width, height, lambda dc: self.print_client(target.edit, dc, 1))

    def message(self, target, operation, a=0, b=0):
        result = c.c_size_t()
        # Only system-defined Edit messages, never a remote-provided message ID.
        require(self.send(target.edit, operation, a, b, 0x23, 350, c.byref(result)))
        return result.value

    def snapshot(self, target):
        require(self.current() == target)
        selection = self.message(target, 0xB0)  # EM_GETSEL
        pixels = self.pixels(target)
        require(self.current() == target and self.message(target, 0xB0) == selection)
        return (sha256(pixels).digest(), selection), pixels

    def observe(self, target):
        stamp, pixels = self.snapshot(target)
        return stamp, jpeg(target.width, target.height, pixels)

    def apply(self, target, stamp, kind, args, before_input):
        current, _ = self.snapshot(target)
        require(current == stamp)
        selection = stamp[1]
        require(selection < 0xFFFFFFFF and selection & 65535 == selection >> 16)
        if kind == "type":
            # Never replace a selection. Only insert at the already focused caret.
            value = c.create_unicode_buffer(args["text"])
            before_input()
            self.message(target, 0xC2, 1, c.addressof(value))  # EM_REPLACESEL
        else:
            require(kind == "click" and target.kind == "Edit")
            x, y = args["x"], args["y"]
            require(
                self.gui.WindowFromPoint((target.x + x, target.y + y)) == target.edit
            )
            require(self.message(target, 0x0E) < 65535)  # WM_GETTEXTLENGTH
            pos = self.message(target, 0xD7, 0, (y << 16) | x) & 65535  # EM_CHARFROMPOS
            require(pos < 65535)
            before_input()
            self.message(target, 0xB1, pos, pos)  # EM_SETSEL, no mouse events
