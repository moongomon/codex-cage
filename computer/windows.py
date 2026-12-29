"""Cage target-side companion. Run interactively as the logged-in Windows user."""

import argparse
import ctypes as c
import locale
import os
import threading
from ctypes import wintypes
from pathlib import Path
from queue import Empty, Queue

from desktop import POINTS, Desktop, WindowsDisplay
from helper import Session, Stopped, Transport, Vault, pair, require
from notepad import Notepad

COPY = {
    "title": ("Cage 电脑操作", "Cage computer access"),
    "url": ("Cage 地址", "Cage origin"),
    "name": ("设备别名", "Device alias"),
    "user": ("本机用户", "Local user"),
    "code": ("一次性配对码", "One-time pairing code"),
    "pair": ("核对以上信息后配对并连接", "Confirm details, pair and connect"),
    "connect": ("连接", "Connect"),
    "stop": ("停止并断开", "Stop and disconnect"),
    "revoke": ("撤销配对", "Revoke pairing"),
    "forget": ("仅删除本地凭据", "Forget local credential"),
    "confirm": ("要停止并撤销这台设备吗？", "Stop and revoke this device?"),
    "local": (
        "仅删除本地凭据？请另在 Cage 设置中撤销设备。",
        "Forget locally? Also revoke this device in Cage settings.",
    ),
    "screen": (
        "共享整块显示器，包含其他窗口和通知",
        "Share a whole display including other windows and notifications",
    ),
    "limited": (
        "未勾选时仅共享记事本文本区",
        "Unchecked shares only the Notepad editor",
    ),
    "input": (
        "本次允许逐次确认鼠标和键盘操作",
        "Allow individually approved pointer and keyboard actions",
    ),
    "screenTips": (
        "在所需显示器上聚焦应用，按 Ctrl+Alt+F8 添加窗口。查看前可重复添加。\nCtrl+Alt+F10 拒绝并停止。请先关闭私人窗口和通知。",
        "Focus an app on the intended display and press Ctrl+Alt+F8. Repeat to add windows before viewing.\nCtrl+Alt+F10 denies and stops. Hide private windows and notifications first.",
    ),
    "screenSelect": (
        "请聚焦目标应用并按 Ctrl+Alt+F8",
        "Focus the target app and press Ctrl+Alt+F8",
    ),
    "screenObserve": (
        "请求发送所选显示器的整屏画面，含其他窗口和通知",
        "Send this entire display, including other windows and notifications",
    ),
    "screenActive": (
        "已选择显示器，等待操作请求",
        "Display selected, waiting for a request",
    ),
    "screenClick": ("单击", "Left click"),
    "screenType": (
        "在焦点位置输入以下文字，可能替换选区",
        "Type at the focus, possibly replacing selected text",
    ),
    "move": ("移动鼠标", "Move pointer"),
    "right_click": ("右键单击", "Right click"),
    "double_click": ("双击", "Double click"),
    "key": ("按下快捷键或按键", "Press key or shortcut"),
    "scroll": ("滚动，正数向上，负数向下", "Scroll, positive up and negative down"),
    "drag": ("按住左键拖动", "Drag with left button"),
    "owner": ("执行账号", "Executing account"),
    "window": ("本地窗口", "Local window"),
    "status": ("状态", "Status"),
    "privacy": (
        "画面会发给当前模型并留在 Codex 会话记录中。共享会话或其他账号可能看到画面。请勿展示敏感信息。",
        "Images go to the current model and stay in Codex conversation history. Shared sessions or other accounts may see them. Keep sensitive data out of view.",
    ),
    "instructions": (
        "请将助手和记事本并排放置，保持记事本文本区在前台。\nCtrl+Alt+F8 选中窗口    Ctrl+Alt+F10 拒绝并停止",
        "Keep this panel beside the focused Notepad editor.\nCtrl+Alt+F8 selects it. Ctrl+Alt+F10 denies and stops.",
    ),
    "allow": (
        "核对后按 Ctrl+Alt+F9 仅批准本次，松开按键后等待。",
        "Verify and press Ctrl+Alt+F9 to approve once. Release keys and wait.",
    ),
    "observe": (
        "请求将可见的记事本文本区发送给模型",
        "Send the visible editor area to the model",
    ),
    "type": ("请求在光标处插入以下文本", "Insert this text at the caret"),
    "click": (
        "请求将光标移至以下像素坐标",
        "Place the caret at these pixel coordinates",
    ),
    "waiting": ("已连接，等待 Cage 任务", "Connected, waiting for a Cage task"),
    "select": (
        "请聚焦记事本并按 Ctrl+Alt+F8 选择",
        "Focus Notepad and press Ctrl+Alt+F8 to select",
    ),
    "active": ("已选择记事本，等待操作请求", "Notepad selected, waiting for a request"),
    "working": ("正在处理", "Working"),
    "stopping": ("正在断开连接", "Disconnecting"),
    "ready": ("未连接", "Disconnected"),
    "failed": (
        "已停止。请核对连接、权限、窗口及快捷键后重连。",
        "Stopped. Check connection, access, window and shortcuts before reconnecting.",
    ),
    "uncertain": (
        "输入结果未知。请在本机核对，切勿重复输入。",
        "Input outcome unknown. Check locally. Do not repeat.",
    ),
    "broken": (
        "无法读取凭据。请在 Cage 撤销设备后清除本地凭据。",
        "Credential unreadable. Revoke in Cage, then forget locally.",
    ),
    "revoked": ("已撤销配对", "Pairing revoked"),
    "pending": (
        "撤销未确认。请在 Cage 设置中核对设备。",
        "Revocation unconfirmed. Check the device in Cage settings.",
    ),
}


def listen(stop, callback, ready):
    """Register three explicit shortcuts only. No keyboard hook or key recording."""
    user = c.windll.user32
    registered = []
    try:
        for number in (8, 9, 10):
            require(user.RegisterHotKey(None, number, 0x4003, 0x6F + number))
            registered.append(number)
        ready.set()
        message = wintypes.MSG()
        while not stop.wait(0.025):
            while user.PeekMessageW(c.byref(message), None, 0x312, 0x312, 1):
                if message.wParam == 10:
                    stop.set()
                elif not stop.is_set():
                    callback(message.wParam, message.time)
    except Exception:  # noqa: BLE001 - fail closed without disclosing request data
        ready.clear()
        stop.set()
    finally:
        for number in registered:
            user.UnregisterHotKey(None, number)


def aim_preview(pixels, args):
    """Show the last approved pixels at the start (and end) of a gesture."""
    from PIL import Image, ImageDraw

    points = [(args["x"], args["y"])]
    if "toX" in args:
        points.append((args["toX"], args["toY"]))
    image = Image.new("RGB", (192 * len(points), 88))
    for index, (x, y) in enumerate(points):
        crop = pixels.crop((x - 96, y - 44, x + 96, y + 44))
        draw = ImageDraw.Draw(crop)
        draw.ellipse((88, 36, 104, 52), outline="white", width=4)
        draw.ellipse((89, 37, 103, 51), outline="#c91633", width=2)
        image.paste(crop, (192 * index, 0))
    return image


def run_device(session, commands, updates):
    """Keep the hub alive while the user reads the non-modal consent panel."""
    session.connect()
    previous = None
    while not session.stop.is_set():
        session.poll()
        target = session.target
        job = session.job if target else None
        status = (
            "waiting"
            if not session.session
            else "select"
            if not target
            else job["kind"]
            if job
            else "active"
        )
        prompt = job
        if session.display and job and status != "observe":
            window, _ = session.desktop.recipient(session.frame[1], status, job["args"])
            prompt = {**job, "local_window": window.name}
            if status in POINTS:
                prompt["pixels"] = session.frame[1].pixels
        view = (status, session.owner, target, prompt, session.session)
        if view != previous:
            updates.put(view)
            previous = view
        try:
            op, value, activity = commands.get(timeout=0.65)
        except Empty:
            continue
        if (
            op == "add"
            and session.display
            and session.session == value
            and (not job or status == "observe")
        ):
            session.select(activity)
            previous = None
        elif op == "select" and not target and session.session == value:
            session.select(activity)
        elif op == "approve" and job and job["id"] == value:
            session.approve(value, activity)


class Panel:
    def __init__(self, root, lang, vault):
        from tkinter import BooleanVar, StringVar, ttk

        self.root, self.vault = root, vault
        self.labels = {key: pair[lang == "en"] for key, pair in COPY.items()}
        root.title(self.labels["title"])
        root.attributes("-topmost", True)
        root.resizable(False, False)
        self.updates = Queue()
        self.stop = threading.Event()
        self.display = None
        self.inputs, self.values = {}, {}
        self.control = BooleanVar()
        self.screen = BooleanVar()
        self.sharing = False
        self.running = False
        panel = ttk.Frame(root, padding=14)
        panel.pack(fill="both", expand=True)
        panel.columnconfigure(1, weight=1)

        for row, field in enumerate(
            ("url", "name", "code", "user", "owner", "window", "status")
        ):
            ttk.Label(panel, text=self.labels[field]).grid(
                row=row, column=0, sticky="nw", padx=(0, 10), pady=3
            )
            var = self.values[field] = StringVar()
            if field in ("url", "name", "code"):
                item = self.inputs[field] = ttk.Entry(
                    panel,
                    textvariable=var,
                    show="*" if field == "code" else "",
                    width=44,
                )
            else:
                item = ttk.Label(panel, textvariable=var, wraplength=340)
            item.grid(row=row, column=1, sticky="ew", pady=3)
        self.values["user"].set(os.getlogin())
        self.share = ttk.Checkbutton(
            panel,
            variable=self.screen,
            text=self.labels["screen"],
            command=self.mode_changed,
        )
        self.share.grid(row=7, columnspan=2, sticky="w")
        ttk.Label(panel, text=self.labels["limited"]).grid(
            row=8, columnspan=2, sticky="w"
        )
        self.allow = ttk.Checkbutton(
            panel, variable=self.control, text=self.labels["input"]
        )
        self.allow.grid(row=9, columnspan=2, sticky="w", pady=5)
        actions = ttk.Frame(panel)
        actions.grid(row=10, columnspan=2, sticky="w", pady=4)
        self.buttons = {}
        for label, callback in (
            ("connect", self.start),
            ("stop", self.cancel),
            ("revoke", self.revoke),
            ("forget", self.forget),
        ):
            button = self.buttons[label] = ttk.Button(
                actions, text=self.labels[label], command=callback
            )
            button.pack(side="left", padx=(0, 4))
        self.tips = StringVar()
        self.detail = StringVar()
        self.approve = StringVar()
        for row, options in enumerate(
            (
                {"textvariable": self.tips},
                {"text": self.labels["privacy"], "foreground": "#8a3218"},
                {"textvariable": self.detail},
                {"textvariable": self.approve, "foreground": "#17528a"},
            ),
            start=11,
        ):
            ttk.Label(panel, wraplength=470, **options).grid(
                row=row, columnspan=2, sticky="w", pady=5
            )
        self.preview = ttk.Label(panel)
        self.preview.grid(row=15, columnspan=2, sticky="w")
        self.refresh("ready")
        root.protocol("WM_DELETE_WINDOW", self.exit)
        root.after(45, self.drain)

    def show_preview(self, prompt=None):
        if prompt and "pixels" in prompt:
            from PIL import ImageTk

            self.aim = ImageTk.PhotoImage(aim_preview(prompt["pixels"], prompt["args"]))
            self.preview.configure(image=self.aim)
        elif getattr(self, "aim", None) is not None:
            self.preview.configure(image="")
            self.aim = None

    def mode_changed(self):
        self.tips.set(
            self.labels["screenTips" if self.screen.get() else "instructions"]
        )

    def refresh(self, status):
        self.display = None
        self.running = False
        self.show_preview()
        self.control.set(False)
        self.screen.set(False)
        self.sharing = False
        self.share.configure(state="normal")
        self.mode_changed()
        self.allow.configure(state="normal")
        self.detail.set("")
        self.approve.set("")
        for name in ("owner", "window", "code"):
            self.values[name].set("")
        try:
            self.saved = self.vault.load()
        except Exception:  # noqa: BLE001 - fail closed without disclosing request data
            self.saved, status = None, "broken"
        if self.saved:
            self.values["url"].set(self.saved[0])
            self.values["name"].set(self.saved[1])
        for item in self.inputs.values():
            item.configure(state="disabled" if self.saved else "normal")
        self.buttons["connect"].configure(
            text=self.labels["connect" if self.saved else "pair"],
            state="disabled" if status == "broken" else "normal",
        )
        self.buttons["revoke"].configure(state="normal" if self.saved else "disabled")
        self.buttons["stop"].configure(state="disabled")
        self.buttons["forget"].configure(
            state="normal" if self.vault.path.exists() else "disabled"
        )
        self.values["status"].set(self.labels[status])

    def start(self, revoke=False):
        if self.running:
            return
        self.running = True
        self.stop, self.commands = threading.Event(), Queue(maxsize=1)
        self.display = None
        self.values["status"].set(self.labels["working"])
        self.allow.configure(state="disabled")
        self.share.configure(state="disabled")
        self.sharing = bool(self.screen.get())
        for item in self.inputs.values():
            item.configure(state="disabled")
        for name, button in self.buttons.items():
            button.configure(state="normal" if name == "stop" else "disabled")
        code = self.values["code"].get().strip()
        self.values["code"].set("")
        args = (
            self.values["url"].get().strip(),
            self.values["name"].get(),
            code,
            self.control.get(),
            revoke,
        )
        threading.Thread(target=self.worker, args=args, daemon=True).start()

    def worker(self, url, name, code, control, revoke):
        session = hotkeys = None
        status = "failed"
        try:
            post = Transport(url)
            if revoke:
                status = "pending"
                post(self.saved[2], action="revoke")
                self.vault.forget()
                status = "revoked"
                return
            desktop = (
                Desktop(WindowsDisplay(self.stop))
                if getattr(self, "sharing", False)
                else Notepad()
            )
            ready = threading.Event()

            def on_key(number, tick):
                display = self.display
                if not display or self.commands.full():
                    return
                status, value, shown, session_id = display
                if (tick - shown) & 0xFFFFFFFF >= 0x80000000:
                    return
                if (
                    number == 8
                    and self.sharing
                    and status in ("select", "observe", "active")
                ):
                    chosen = desktop.choose(desktop.target)
                    if self.display is display:
                        self.display = None
                        self.commands.put_nowait(("add", session_id, chosen))
                elif number == 8 and status == "select":
                    self.commands.put_nowait(("select", value, desktop.current()))
                elif number == 9 and status in POINTS | {"observe", "type", "key"}:
                    # Allow time to release the shortcut. Any input after that
                    # invalidates the request before it reaches the editor.
                    for _ in range(60):
                        if self.stop.wait(0.025):
                            return
                        if c.windll.user32.GetAsyncKeyState(121) & 0x8000:
                            self.cancel()
                            return
                        if not any(
                            c.windll.user32.GetAsyncKeyState(k) & 0x8000
                            for k in (17, 18, 120)
                        ):
                            if self.display is not display:
                                return
                            self.display = None
                            self.commands.put_nowait(
                                ("approve", value, desktop.activity())
                            )
                            return

            hotkeys = threading.Thread(
                target=listen, args=(self.stop, on_key, ready), daemon=True
            )
            hotkeys.start()
            require(ready.wait(2))
            if self.stop.is_set():
                status = "ready"
                return
            credential = (
                self.saved[2] if self.saved else pair(post, self.vault, url, name, code)
            )
            session = Session(post, credential, desktop, self.stop, control)
            run_device(session, self.commands, self.updates)
            status = "ready"
        except Exception as exc:  # noqa: BLE001 - never expose request data
            if session and session.uncertain:
                status = "uncertain"
            elif session and isinstance(exc, Stopped) and self.stop.is_set():
                status = "ready"
        finally:
            self.stop.set()
            if session:
                try:
                    session.close()
                except Exception:  # noqa: BLE001 - fail closed without disclosing request data
                    if status != "uncertain":
                        status = "failed"
            if hotkeys:
                hotkeys.join()
                if not ready.is_set() and status == "ready":
                    status = "failed"
            self.updates.put((status,))

    def drain(self):
        try:
            while True:
                update = self.updates.get_nowait()
                if len(update) == 1:
                    self.refresh(*update)
                    if self.root.state() == "withdrawn":
                        self.root.destroy()
                        return
                    continue
                if self.stop.is_set():
                    continue
                status, owner, target, job, session = update
                self.display = None
                self.values["owner"].set(owner or "")
                self.values["window"].set(target.title if target else "")
                label = status
                if self.sharing and status in {
                    "select",
                    "observe",
                    "active",
                    "click",
                    "type",
                }:
                    label = "screen" + status.capitalize()
                self.values["status"].set(self.labels[label])
                detail = ""
                if status == "type":
                    detail = job["args"]["text"]
                elif status == "key":
                    detail = job["args"]["key"]
                elif status in POINTS:
                    args = job["args"]
                    detail = str((args["x"], args["y"]))
                    if status == "drag":
                        detail += " → " + str((args["toX"], args["toY"]))
                    if status == "scroll":
                        detail += "  " + str(args["steps"])
                if job and job.get("local_window"):
                    detail = job["local_window"] + "\n" + detail
                self.show_preview(job)
                self.detail.set(detail)
                self.approve.set(self.labels["allow"] if job else "")
                self.root.update_idletasks()
                self.display = (
                    status,
                    job["id"] if job else session,
                    c.windll.kernel32.GetTickCount(),
                    session,
                )
        except Empty:
            pass
        if self.running and self.root.state() != "normal":
            self.cancel()
        if self.running and self.stop.is_set():
            # A network call may still be in flight. Retire the consent prompt
            # on the UI thread before the worker posts its final status.
            self.display = None
            self.show_preview()
            self.detail.set("")
            self.approve.set("")
            for name in ("owner", "window"):
                self.values[name].set("")
            self.buttons["stop"].configure(state="disabled")
            self.values["status"].set(self.labels["stopping"])
        self.root.after(45, self.drain)

    def cancel(self):
        self.display = None
        self.stop.set()

    def exit(self):
        self.cancel()
        if self.running:
            # Permit a final stop acknowledgement, with a bounded wait.
            self.root.withdraw()
            self.root.after(3500, self.root.destroy)
        else:
            self.root.destroy()

    def confirm(self, label):
        from tkinter import messagebox

        return messagebox.askyesno(
            self.labels["title"], self.labels[label], default="no", parent=self.root
        )

    def revoke(self):
        if self.confirm("confirm"):
            self.start(revoke=True)

    def forget(self):
        if self.confirm("local"):
            self.vault.forget()
            self.refresh("ready")


def main():
    language = (locale.getlocale()[0] or "").lower()
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--lang",
        choices=["en", "zh"],
        default="zh" if language.startswith(("zh", "chinese")) else "en",
    )
    args = parser.parse_args()
    if os.name != "nt":
        parser.error("Windows only / 仅支持 Windows")
    import tkinter as tk

    import win32crypt

    vault = Vault(
        Path(os.environ["LOCALAPPDATA"]) / "CageComputer",
        lambda data: win32crypt.CryptProtectData(data, None, None, None, None, 1),
        lambda data: win32crypt.CryptUnprotectData(data, None, None, None, 1)[1],
    )
    require(c.windll.user32.SetProcessDpiAwarenessContext(c.c_void_p(-4)))
    root = tk.Tk()
    Panel(root, args.lang, vault)
    root.mainloop()


if __name__ == "__main__":
    main()
