# Cage Windows companion

[中文](README.md) | [Project](../README.en.md)

This Windows preview runs in your visible, signed-in session. Start with non-sensitive sample data in view-only mode. The automated checks use simulated windows and input. Native Windows focus, capture and rendering still need device testing.

**Approving a display image sends the visible monitor to the current model, including notifications and other applications.** The helper masks its own window, not the rest of the desktop. Images and input can remain in native Codex history, potentially visible in shared conversations or to other accounts. Hide personal information, credentials and production data first. The helper does not read the clipboard, transfer files or open an inbound port.

## Setup and pairing

1. As a regular Windows user, install 64-bit Python 3.11 or later with Tk. Open PowerShell in the repository’s `computer` directory and run the following commands.

   ```powershell
   py -3 -m pip install -r requirements.txt
   py -3 windows.py --lang en
   ```

2. In a password-protected Cage instance with computer access enabled, generate a one-time code under Settings → Computer use.
3. Enter your Cage HTTPS origin (for example, `https://cage.example`, with an optional port and no path), device alias and pairing code in the companion. HTTP is available only on loopback. Verify the origin, device and Windows user before confirming. Redirects are disabled.
4. Windows DPAPI protects the pairing record for the current user at `%LOCALAPPDATA%\CageComputer\device.dat`. Connect manually next time. Previous windows and actions are discarded. Renaming a device in Cage leaves the original local alias unchanged.

## Share one display

1. **Before connecting**, select whole-display sharing in the helper. Leave input disabled for a first trial. To allow input, check the local input box and enable **Allow input** on this device in Cage. Changing the global policy ends any current task. Reconnect to change the local mode. An older gateway cannot accept the display mode.
2. Open the sample apps side by side on one monitor. Keep the helper visible but clear of the target area. In a new Cage chat, select an image-capable model and choose the PC before the first message.
3. Wait for the helper to show the executing account. Focus the first window and press **Ctrl+Alt+F8**. This selects its monitor. Repeat in any other required windows before approving an observation. You can select up to eight windows. Adding a window invalidates the last observation. Another window of the same app needs its own approval.
4. Check the monitor, executing account, windows and proposed action. **Ctrl+Alt+F9** approves only the displayed request. Release the keys and leave the mouse and keyboard alone until the action finishes. Pointer prompts include a local crop of the last frame with the target marked. A drag shows its start and end. **Ctrl+Alt+F10** refuses and disconnects.
5. Each action needs a fresh observation. After a confirmed automatic account handoff, check the new account and approve a fresh image. The grant lasts at most ten minutes within the first turn. A new task needs a new local selection.

The model receives a JPEG (long side up to 1920 pixels), image dimensions, approximate selected window bounds and which one is active. These extra fields contain no window titles or executable paths. A title visible on screen can still appear in the JPEG. The helper maps image pixels to monitor coordinates and checks the live target again before input.

| Action | Limits |
|---|---|
| Move, click, double-click, right-click | Only visible parts of selected windows. Click another selected window to switch. |
| Drag and scroll | Straight left-button drag inside one window. Scroll 1–10 wheel steps in the active window. |
| Text | Single-line Unicode, up to 300 UTF-16 units. May replace the selection. |
| Keys | Arrows, Tab, Shift+Tab, Enter, Escape, Space, Home, End, Page Up/Down, Backspace, Delete, Shift+arrows and Ctrl with A, F, S, Z, Y, Home or End. |

Only regular user windows are supported. The helper does not launch apps or automate a locked desktop. System surfaces, elevated windows, common terminals and recognized password edit controls have restrictions. Menus, popups, custom controls and graphics-accelerated apps may not work. Review all actions including typing, Enter and Ctrl+S. The helper cannot detect every sensitive field or prevent a confirmed action from saving or submitting data.

## Notepad only

Leave whole-display sharing unchecked to share just the system Notepad editor. Select the focused editor with Ctrl+Alt+F8. Only single-line insertions without a selection and caret placement in classic Edit controls are supported. This mode never falls back to a desktop image. Older helpers retain these restrictions.

## Stopping and recovery

- Moving, resizing, covering or switching windows, locking Windows, losing the connection or timing out can invalidate a request. If selection fails, check shortcut conflicts, window size and Notepad version. Use a non-administrator account.
- Use the stop shortcut to deny an action or if the image appears blank or incorrect. Reconnect, select again and observe. If the outcome is unknown, check the document locally before deciding how to proceed. Avoid resending the same input.
- When the gateway receives a disconnect it marks the device offline and cancels pending requests, preserving the pairing. After a network loss the device goes offline ten seconds after its last heartbeat.
- Stop and disconnect before choosing **Revoke pairing**. If pairing or revocation is unconfirmed, check Cage settings and revoke the old device. **Forget local credential** only clears the local record.
- Local activity or a remote stop can race with a single edit already in progress. Check the document and wait for confirmation. Unattended operation is unsupported.

## Offline tests

Run `python3 -m unittest discover -s computer -p 'test_*.py'` from the repository root. Tests use a simulated editor, transport and credential store. They require neither Windows, Pillow, pywin32 nor a real device. They do not verify native Windows APIs or model image interpretation.
