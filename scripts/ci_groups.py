"""Freeze the selected offline checks once for independent GitHub Actions retries."""

import argparse
import json
import os
import re
import subprocess
import sys

import related_tests as selector

# Resolve shared fixtures to a single stable group, regardless of changed paths.
BROWSER_GROUPS = {
    "browser-plugins": ("memory", "extensions"),
    "browser-workspace": ("accounts", "tasks", "goals", "schedules", "files", "git"),
    # Last match wins. Keep both draft fixtures that launch the CLI together.
    "browser-session": ("session", "history", "queue", "drafts", "bridge", "rooms"),
}


def partition(commands):
    browser_names = {
        name: group for group, scopes in BROWSER_GROUPS.items()
        for scope in scopes for name in selector.BROWSERS[scope].split()
    }
    browser_names["assertion-audit"] = "browser-audit"
    groups = {}
    build = None
    for cwd, cmd in commands:
        if cwd == selector.ROOT:
            groups.setdefault("tools", []).append(cmd)
        elif cmd[:2] == ("bun", "test"):
            for name, resilience in (("unit", False), ("resilience", True)):
                files = [file for file in cmd[2:] if file.startswith("./tests/resilience/") == resilience]
                if files:
                    groups.setdefault(name, []).append(("bun", "test", *files))
        elif cmd[:2] == ("bun", "build"):
            build = cmd
        elif cmd[-1].endswith(".e2e.mjs"):
            if not build:
                raise ValueError("Missing browser bundle step")
            stem = cmd[-1].removeprefix("tests/").removesuffix(".e2e.mjs")
            groups.setdefault(browser_names.get(stem, "browser-ui"), [build]).append(cmd)
        else:
            groups.setdefault("unit", []).append(cmd)
    return [
        dict(name=name, commands=steps, bun=name != "tools", browser=name.startswith("browser-"),
             cli=any(cmd[-1] in ("tests/file-download.e2e.mjs", "tests/composer-submit-state.e2e.mjs", "tests/rooms-native.e2e.mjs")
                     for cmd in steps))
        for name, steps in groups.items()
    ]


def select(event, ref, base):
    if event == "push" and ref == "refs/heads/main":
        inputs = selector.all_offline_inputs()
    else:
        inputs = selector.changes(base if base and base != "0" * 40 else "new-branch")
    return partition(selector.plan(*inputs, ci=True))


def versions():
    codex = re.search(r"^ARG CODEX_VERSION=(\d+\.\d+\.\d+)$",
                      (selector.ROOT / "Dockerfile").read_text(), re.MULTILINE)
    playwright = re.search(r'"playwright-core@(\d+\.\d+\.\d+)"',
                           (selector.WEB / "bun.lock").read_text())
    if not codex or not playwright:
        raise ValueError("Missing pinned CLI or Playwright version")
    return codex[1], playwright[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["plan", "run"])
    args = parser.parse_args()
    if args.action == "run":
        # Pass argument vectors as data, never interpolate changed filenames into shell code.
        commands = json.loads(os.environ["COMMANDS"])
        if not commands:
            parser.error("Empty test group")
        selector.run_commands([(selector.WEB if cmd[0] == "bun" else selector.ROOT, tuple(cmd))
                               for cmd in commands])
        return

    groups = select(os.environ["GITHUB_EVENT_NAME"], os.environ["GITHUB_REF"], os.getenv("BASE"))
    # Use scalar matrix entries so the serialized command list is never a matrix axis.
    entries = [dict(group, commands=json.dumps(group["commands"], separators=(",", ":")))
               for group in groups]
    outputs = dict(matrix=json.dumps({"include": entries}, separators=(",", ":")),
                   selected=json.dumps(bool(groups)), bun=json.dumps(any(g["bun"] for g in groups)))
    if any(g["browser"] for g in groups):
        outputs["codex"], outputs["playwright"] = versions()
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        for name, value in outputs.items():
            print(f"{name}={value}", file=output)
    print("Selected groups:", ", ".join(group["name"] for group in groups) or "none")


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        sys.exit(error.returncode)
