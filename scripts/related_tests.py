"""Select small, offline test sets for the current Codex Cage change."""

import argparse
import os
import shlex
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "webui"
DEPLOY = "ops/codex-cage-deploy"
# Keys are feature scopes. Values are unit test stems, never integration suites.
UNITS = {
    "tab-title": "i18n",
    "computer": "history-mcp account-hub shared-conversations shared-activity server-security auto-continue",
    "retitle": "thread-sidebar server-security shared-conversations",
    "extract": "thread-extract thread-import server-security shared-conversations",
    "supervisor": "supervisor auto-continue",
    "redaction": "redaction",
    "rooms": "rooms rooms-project rooms-patches",
    "models": "model-options model-limits ui-core goals server-security",
    "session": "command-tools realtime session-tools local-memory server-security rendering",
    "memory": "cage-plugins memory-plugin local-memory memory-model memory-chaos memory-learning-chaos memory-discovery memory-organization",
    "extensions": "extensions ui-core server-security model-limits settings-catalog mcp-workbench extension-catalog",
    "tasks": "task-center account-hub execution-events server-security",
    "goals": "goals auto-continue server-security shared-conversations",
    "working": "turn-clock working-indicator live-session-service i18n",
    "accounts": "auto-continue account-enrollment account-sort native-remote account-hub account-health quota-history profile-security profile-service station-account station-mcp",
    "history": "thread-sidebar protocol-ui thread-import shared-conversations shared-activity history-mcp history-reader turn-working",
    "queue": "native-records turn-queue turn-working",
    "drafts": "turn-working",
    "files": "delivery-archive file-streams file-search file-service folders image-service",
    "git": "project-service git-tools review-service review-state workspace-context",
    "schedules": "schedules station-mcp",
    "ui": "ui-values ui-core codex-surfaces codex-icons standard-controls",
    "auth": "server-security password-store",
    "bridge": "migration server-security bridge-errors protocol-ui history-reader",
    "browser": "browser-panel",
    "terminal": "terminal-service",
    "tools": "",
}
# Only standalone fixtures which do not send prompts to real accounts.
BROWSERS = {
    "tab-title": "history-drafts conversation-cache retitle rooms",
    "computer": "computer",
    "retitle": "retitle thread-sidebar",
    "extract": "thread-extract",
    "supervisor": "supervisor",
    "redaction": "redaction",
    "rooms": "rooms rooms-native rooms-config-refresh",
    "memory": "memory-learning memory-center cage-plugins memory-plugin",
    "models": "model-options model-send annotations",
    "bridge": "migration protocol-ui history-reader",
    "ui": "usability panel-resize controls dialog-loading ui-pages thread-sidebar",
    "auth": "usability",
    "browser": "browser-tools",
    "session": "conversation-controls command-tools realtime session-tools",
    "schedules": "schedules",
    "extensions": "extensions settings-catalog mcp-workbench extension-catalog",
    "git": "git-panel",
    "tasks": "task-center execution-events",
    "goals": "goals",
    "working": "working-indicator",
    "accounts": "auto-continue native-remote enroll history-drafts",
    "history": "thread-sidebar history-drafts questions conversation-cache cache-storage",
    "drafts": "attachments history-drafts file-download composer-submit-state",
    "queue": "native-records history-drafts questions",
    "files": "file-streams file-download history-drafts image-gestures",
}
EXTRA = {
    "tab-title": "tab-title",
    "message-source": "supervisor history session",
    "live-service": "session files",
    "delivery-archive": "files",
    "delivery-links": "files",
    "file-streams": "files session",
    "live-panel": "session",
    "pcm-capture": "session",
    "dictation": "session",
    "local-dictation": "session",
    "command-tools": "session history",
    "realtime": "session",
    "model-params": "models queue history drafts",
    "model-options": "models",
    "reasoning-labels": "models rooms",
    "configuration": "models",
    "config-fields": "models",
    "workspace-config": "models extensions",
    "settings-catalog": "extensions models bridge",
    "git-defaults": "git",
    "browser-tools": "browser",
    "image-viewer": "files ui",
    "session-tools": "session memory",
    "memory-center": "session memory ui",
    "cage-plugins": "bridge session memory extensions",
    "plugin-runtime": "bridge session memory extensions",
    "plugin-wire": "bridge memory accounts",
    "memory-plugin": "bridge session memory extensions",
    "memory-operations": "memory session history",
    "plugin-client": "memory session",
    "memory-plugin-client": "memory session",
    "cage-memory.manifest": "session memory",
    "runtime-policy": "bridge memory",
    "migration": "bridge",
    "local-report": "bridge extensions",
    "protocol-ui": "bridge extensions",
    "turn-pages": "bridge",
    "history-reader": "bridge history",
    "browser-reading": "bridge history",
    "thread-events": "bridge history",
    "thread-groups": "bridge history ui",
    "native-records": "queue bridge",
    "thread-records": "bridge history queue tasks",
    "aside": "bridge history",
    "thread-titles": "bridge history",
    "temporary-threads": "bridge history",
    "station-mcp": "schedules accounts",
    "station-account": "accounts",
    "credit-summary": "accounts",
    "station-stdio": "schedules",
    "rendering": "session files history",
    "model-limits": "extensions",
    "local-memory": "session memory",
    "memory-encoder": "memory",
    "memory-worker": "session memory",
    "memory-background": "session memory",
    "memory-ranking": "memory",
    "memory-limits": "memory session",
    "memory-dedup": "session memory",
    "memory-requirements": "memory",
    "bundled-grants": "memory bridge session",
    "bundled-plugins": "memory bridge session history accounts",
    "bundled-views": "memory session extensions",
    "plugin-reservations": "memory bridge history extensions",
    "browser-plugins": "memory session extensions",
    "memory-host": "memory bridge history accounts",
    "memory-view": "memory session extensions",
    "memory-messages": "memory session",
    "memory-injections": "memory session history",
    "memory-mcp": "session memory bridge",
    "memory-stdio": "session memory",
    "memory-discovery": "memory",
    "memory-patterns": "memory",
    "memory-organization": "memory",
    "memory-learning": "memory",
    "memory-learner-worker": "memory",
    "memory-review": "memory",
    "memory-policy": "session memory",
    "service-worker": "session",
    "manifest": "session",
    "extensions": "extensions",
    "mcp-workbench": "extensions",
    "extension-catalog": "extensions",
    "extension-view": "extensions",
    "text-files": "extensions files session",
    "git-tools": "git",
    "git-panel": "git history",
    "repository-picker": "git",
    "ui-values": "ui accounts tasks history extensions git schedules session files goals auth bridge models working browser",
    "panel-kit": "git session extensions schedules browser",
    "standard-controls": "ui auth git session extensions schedules browser goals tasks history",
    "task-center": "tasks",
    "execution-events": "tasks",
    "goals": "goals",
    "turn-clock": "working",
    "live-session-service": "working",
    "native-remote": "accounts",
    "account-hub": "accounts extensions history",
    "account-health": "accounts",
    "remote-hosts": "accounts",
    "account-routing": "accounts history tasks",
    "account-switcher": "accounts history",
    "shared-switch": "accounts history bridge",
    "account-quota": "accounts rooms",
    "auto-continue": "accounts history goals",
    "quota-events": "accounts goals rooms",
    "account-enrollment": "accounts",
    "auth-bootstrap": "accounts auth history",
    "profile-service": "accounts",
    "provision": "accounts",
    "attention": "queue tasks",
    "turn-notices": "queue working tasks",
    "account-state": "queue schedules",
    "turn-queue": "queue",
    "edit-service": "drafts history extensions queue",
    "edit-rollouts": "drafts history queue",
    "shared-conversations": "history goals",
    "history-format": "history",
    "shared-activity": "history",
    "history-mcp": "history",
    "history-tools": "history",
    "thread-history": "history",
    "new-chat": "history drafts git accounts",
    "history-preview": "history drafts",
    "recent-history": "history",
    "projection-cache": "history bridge",
    "message-markdown": "history session",
    "sync-composer": "history drafts models",
    "composer-action": "drafts working queue",
    "conversation-cache": "history",
    "drafts": "drafts",
    "attachments": "drafts",
    "attachment-uploads": "drafts",
    "thread-sidebar": "history",
    "thread-manager": "history",
    "shortcuts": "session",
    "compaction-usage": "session working",
    "goal-limits": "goals",
    "conversation-scroll": "drafts history",
    "folder-service": "files git",
    "thread-import": "history",
    "computer": "computer",
    "thread-retitle": "retitle",
    "thread-extract": "extract",
    "extract-filter": "extract",
    "thread-projects": "history files",
    "preview": "browser files",
    "project-service": "git",
    "review-service": "git",
    "terminal-worker": "terminal",
    "annotations": "browser",
    "panel-resize": "ui",
    "codex-brand": "ui",
    "codex-icons": "ui",
    "desktop": "ui git schedules extensions history",
    "server": "bridge",
    "app": "ui",
    "style": "ui",
    "index": "ui",
    "schedules": "schedules",
}
PYTHON = {
    "delivery_check": (DEPLOY, "test_delivery_check.py"),
    "recovery": ("scripts", "test_recovery.py"),
    "dictation_service": ("ops/dictation", "test_service.py"),
    "receipts": ("scripts", "test_receipts.py"),
    "ci_groups": ("scripts", "test_ci_groups.py"),
    "plugin_image": ("scripts", "test_plugin_image.py"),
    "shared_home": ("scripts", "test_shared_home.py"),
    "storage_guidance": ("scripts", "test_storage_guidance.py"),
    "accounts": ("scripts", "test_accounts.py"),
    "card_login": ("scripts", "test_accounts.py"),
    "account_broker": ("scripts", "test_account_broker.py"),
    "account_update": ("scripts", "test_account_update.py"),
    "deploy": (DEPLOY, "test_deploy.py"),
    "network": (DEPLOY, "test_network.py"),
    "network_retry": ("scripts", "test_network_retry.py"),
    "continuation": (DEPLOY, "test_continuation.py"),
    "related_tests": ("scripts", "test_related_tests.py"),
    "ui_audit": ("scripts", "test_ui_audit.py"),
    "ui_audit_report": ("scripts", "test_ui_audit.py"),
}
# The two monolithic entrypoints contain several independent features.
HINTS = {
    "tab-title": ("tabtitle", "threadtitle", "titleof(", "showconversationpane"),
    "computer": ("computer.", "computerbutton", "computer-use", "cagecomputerticket"),
    "retitle": ("retitle", "renamed(row,name)", "applythreadsummaries", "thread/name/updated"),
    "redaction": ("redaction", "sendraw", "respond(message", "optimisticuser", "claimoptimisticuser"),
    "rooms": ("activepane", "conversationpane", "restorepane"),
    "memory": ("plugins.nativeturn", "cageplugins", "memorythreads", "pluginguard", "remembercommand", "/remember", "host/memory", "memorycenter", "memory-center", "memory center"),
    "bridge": ("localonlyflags", "checkthreadconfig", "host/migration", "migration", "localreport"),
    "session": ("permissionscope", "permissionkey", "threadpermission", "compactions.", "runshortcut", "command-tools", "shortcuts", "copyreply", "exportconversation", "voicesessions", "dictation", "cancelvoice", "voicescope", "host/voice", "realtime", "liveevent"),
    "models": ("turnmodelsettings", "startturnwithindicator", "modeloptions", "modelpreferences", "host/preferences", "configuredrpc", "turn/settings/update", "configurationpanel"),
    "extensions": ("extensioncatalog", "updatecatalog", "app/list/updated", "host/catalog", "mcpstreams", "mcpsubscribe", "mcpnotification", "mcp-workbench", "skillroots", "settingscatalog", "pluginview", "featureset", "skillsuggestions", "host/skill", "host/mcp", "persistent"),
    "tasks": ("taskcenter", "task-center", "/api/tasks", "sidetask", "turnnotices", "cagesilentcompletion"),
    "goals": ("goals.", "thread/goal/", "goalbutton"),
    "working": (
        "turnworkingindicator",
        "workingindicator",
        "workingclock",
        "turnruntime",
        "activeturnid",
        "turn-clock",
        "subagentactivity",
        "sidetask",
        "turnnotices",
    ),
    "accounts": ("openhighestquota", "quotabutton", "bindnewchat", "preferredpermissionmode", "defaultpermission", "autocontinue", "host/continuation", "quotaevents", "profile/signed-in", "stationactivity", "nativeremote", "host/remote", "profile", "accountswitcher", "loginrequired", "requireworkerlogin", "account-hub", "localaccount", "subscriptionend", "showusage", "station-account"),
    "drafts": ("pauseturn", "continueturn", "observepause", "composeraction", "turnactions", "interruptturn", "synccomposersubmitstate", "composerprogress", "draft", "attachment", "submitprompt", "host/edit"),
    "history": ("newtask", "newchat", "freshconversation", "forkusermessage", "user-fork", "summarythread", "autotitle", "thread/name/updated", "threadupdatedat", "threadwriter", "historypages", "threadsearch", "renderturn", "activitysummary", "addactivity", "hasearlier", "syncactivethread", "cage/", "openthread", "thread/list"),
    "queue": ("stationactivity", "queue", "metadatapatch", "nativeprojects", "attention", "serverrequest", "userquestions", "request_user_input", "steer", "questionreply"),
    "git": ("review", "projectaction", "worktree"),
    "files": ("deliverylinks", "deliveryarchive", "host/files", "filestreams", "/api/files", "uploadroot", "filetree"),
    "schedules": ("schedules",),
    "terminal": ("terminal",),
    "browser": ("browserpanel", "browserurl"),
}


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT).decode(
        errors="surrogateescape"
    )


def changes(base, staged=False):
    flags = ["--cached"] if staged else []
    if base == "new-branch":
        # A newly pushed branch has an all-zero 'before' SHA. Use the
        # merge base with the default branch when available.
        default = os.environ.get("CAGE_DEFAULT_BRANCH", "main")
        ref = "refs/remotes/origin/" + default
        if (
            subprocess.run(
                ["git", "show-ref", "--verify", "--quiet", ref], check=False, cwd=ROOT
            ).returncode
            == 0
        ):
            base = git("merge-base", ref, "HEAD").strip()
        else:
            base = "HEAD"
        if base in ("HEAD", git("rev-parse", "HEAD").strip()):
            parents = git("rev-list", "--parents", "-n", "1", "HEAD").split()
            if len(parents) == 1:
                return set(git("ls-files", "-z").split("\0")) - {""}, set()
            base = parents[1]
    if base:
        base = git(
            "rev-parse", "--verify", "--end-of-options", base + "^{commit}"
        ).strip()
        flags.append(base)
    elif not staged:
        flags.append("HEAD")
    paths = set(
        git("diff", "--name-only", "--no-renames", "-z", *flags, "--").split("\0")
    )
    if not staged:
        paths.update(
            git("ls-files", "-z", "--others", "--exclude-standard").split("\0")
        )
    paths.discard("")
    hints = set()
    for path in paths & {"webui/public/app.js", "webui/server.ts"}:
        diff = git("diff", "--no-ext-diff", "--unified=0", *flags, "--", path)
        lines = "\n".join(
            s for s in diff.lower().splitlines() if s.startswith(("+", "-", "@@"))
        )
        hints.update(
            scope for scope, words in HINTS.items() if any(w in lines for w in words)
        )
    return paths, hints


def plan(paths, scopes, level="related", *, ci=False):
    scopes = set(scopes)
    resilience = set()
    feature_tests = ("scripts", "test_feature_resilience.py")
    units, browser, python, checks = set(), set(), set(), set()
    unit_files = {
        p.name.split(".")[0]: p.name
        for p in (WEB / "tests").glob("*.test.*")
        if p.suffix in (".js", ".ts")
        and p.name not in ("app-server.integration.test.ts", "review-api.test.ts")
    }
    def include_resilience(unit):
        for group, names in UNITS.items():
            if group not in ("memory", "tools") and unit in names.split():
                resilience.add(f"./tests/resilience/{group}.test.js")

    for path in paths:
        name = Path(path).stem
        if path.startswith("computer/") or path in ("scripts/accounts.py","docker-compose.yml","webui/server.ts","webui/history-mcp.js","webui/shared-activity.js","webui/shared-conversations.js","webui/account-hub.js","webui/public/index.html"):
            scopes.add("computer")
        if path.startswith("computer/"):
            continue
        if path in ("webui/server.ts", "webui/thread-titles.js", "webui/public/thread-manager.js",
                    "webui/public/thread-sidebar.js", "webui/public/thread-sidebar.css",
                    "webui/shared-conversations.js", "webui/temporary-threads.js", "webui/server-security.js"):
            scopes.add("retitle")
        if path in ("webui/server.ts", "webui/public/desktop.js", "webui/shared-conversations.js",
                    "webui/temporary-threads.js", "webui/account-hub.js", "webui/public/message-source.js"):
            scopes.add("extract")
        if path.startswith(("webui/plugins/supervisor/", "webui/tests/supervisor", "webui/tests/resilience/supervisor")) or path in {
            "webui/bundled-plugins.js", "webui/bundled-grants.js", "webui/public/bundled-views.js",
            "webui/cage-plugins.js", "webui/public/cage-plugins.js",
            "webui/public/browser-plugins.js", "webui/server.ts", "webui/temporary-threads.js",
            "webui/shared-conversations.js", "webui/turn-queue.js", "webui/auto-continue.js",
        }:
            scopes.add("supervisor")
        if path.startswith(("webui/redaction", "webui/plugins/redact/", "webui/tests/redaction", "webui/tests/resilience/redaction")) or path in {
            "webui/bundled-plugins.js", "webui/bundled-grants.js", "webui/public/bundled-views.js",
            "webui/public/index.html", "webui/public/browser-plugins.js", "scripts/accounts.py",
            "webui/server.ts", "webui/turn-queue.js", "webui/shared-conversations.js", "Dockerfile", "webui/Dockerfile",
        }:
            scopes.add("redaction")
        if path in ("webui/tests/local-memory.test.js", "webui/tests/memory-plugin.test.js",
                    "webui/tests/memory-plugin.e2e.mjs"):
            # The priority editor, MCP client and prompt share one persisted rule.
            units.update(("local-memory", "memory-plugin"))
            browser.add("memory-plugin")
        if path.startswith(("webui/plugins/rooms/", "webui/tests/rooms")) or path in {
            "webui/bundled-plugins.js", "webui/bundled-grants.js", "webui/public/bundled-views.js", "webui/public/browser-plugins.js",
            "webui/shared-conversations.js", "webui/cage-plugins.js", "webui/server.ts",
        }:
            scopes.add("rooms")
        if (path in ("Dockerfile", ".dockerignore", "webui/tests/cage-plugins.test.js",
                     "webui/tests/memory-plugin.test.js") or path.startswith("docs/cage-plugins/v1/")
                or path.startswith("webui/plugins/") and "/assets/" in path):
            python.add(PYTHON["plugin_image"])
        if path.startswith("docs/cage-plugins/v1/") and path.endswith((".ts", ".json", ".mjs")):
            units.update(("cage-plugins", "memory-plugin"))
            checks.add(("bun", "../docs/cage-plugins/v1/verify.mjs"))
            continue
        if path.startswith("webui/plugins/") and path.endswith("guidance.md"):
            python.add(PYTHON["storage_guidance"])
            scopes.add("memory")
            continue
        if (path.endswith(".md") and path != "scripts/storage-guidance.md") or path.startswith("docs/"):
            continue
        if path.startswith("ops/dictation/") or path == "webui/public/local-dictation.js":
            python.add(PYTHON["dictation_service"])
            scopes.add("session")
        if path in ("cage","Dockerfile","scripts/network-retry.sh","scripts/remote-install.sh","scripts/fetch-vendor.sh"):
            python.add(PYTHON["network_retry"])
        if path in ("scripts/shared_home.py", "scripts/accounts.py", "scripts/storage_guidance.py",
                    "scripts/start.sh", "Dockerfile", ".dockerignore"):
            python.update((PYTHON["shared_home"], PYTHON["accounts"], PYTHON["storage_guidance"]))
        if path == "scripts/accounts.py":
            python.add(PYTHON["account_update"])
        if path in ("cage", "scripts/accounts.py", "scripts/account_update.py", DEPLOY+"/deploy.py"):
            python.add(PYTHON["delivery_check"])
        if path == DEPLOY+"/delivery_check.py":
            python.update((PYTHON["deploy"], PYTHON["account_update"]))
        if path in ("scripts/accounts.py", "scripts/recovery.supervisord.conf", "Dockerfile", ".dockerignore"):
            python.add(PYTHON["recovery"])
        if path == DEPLOY+"/deploy.py":
            python.add(PYTHON["continuation"])
            python.add(PYTHON["network"])
        if path in ("cage", "scripts/start.sh", "scripts/fetch-vendor.sh", "scripts/network-retry.sh", "scripts/remote-install.sh"):
            checks.add(("bash" if path != "scripts/start.sh" else "sh", "-n", path))
        if path in (
            "cage",
            "docker-compose.yml",
            ".env.example",
            "Dockerfile",
            "scripts/start.sh",
        ):
            checks.add(("docker", "compose", "config", "-q"))
            python.add(PYTHON["accounts"])
        if path.startswith(("scripts/", DEPLOY + "/")) and path.endswith(".py"):
            target = name.removeprefix("test_")
            if target in PYTHON:
                python.add(PYTHON[target])
            elif name.startswith("test_") and (ROOT / path).is_file():
                python.add((str(Path(path).parent), Path(path).name))
            else:
                raise ValueError(
                    "Map the new Python module in PYTHON or pass --scope: " + path
                )
        if path.startswith("webui/plugins/") and "/ui/" in path:
            scopes.update(("memory", "session", "ui"))
        if path.startswith("webui/plugins/") and "/assets/" in path:
            python.add(PYTHON["storage_guidance"])
            scopes.add("memory")
        if path in ("scripts/start.sh", "Dockerfile", ".dockerignore", "scripts/storage-guidance.md"):
            python.add(PYTHON["storage_guidance"])
        if path in ("scripts/storage-guidance.md", "scripts/storage_guidance.py", "Dockerfile"):
            scopes.add("memory")
        if path in ("scripts/accounts.py", "scripts/account_broker.py"):
            python.update((PYTHON["accounts"], PYTHON["account_broker"]))
        if path in ("scripts/accounts.py", "scripts/account_broker.py", "webui/public/account-switcher.js", "webui/public/account-enrollment.js"):
            python.add(PYTHON["account_broker"])
            scopes.add("accounts")
        if path == "scripts/account_update.py":
            python.add(PYTHON["continuation"])
        if path.startswith("webui/tests/resilience/"):
            feature = Path(path).name.split(".")[0]
            if feature == "support":
                scopes.update(UNITS)
            elif feature in ("rooms-config", "rooms-uncertain"):
                scopes.add("rooms")
            elif feature == "budgets":
                scopes.update(("goals", "supervisor"))
            elif feature == "attachments":
                scopes.add("drafts")
            elif feature in ("conversation-cache", "thread-sidebar"):
                scopes.add("history")
            elif feature in UNITS:
                scopes.add(feature)
            else:
                raise ValueError("Unknown resilience scope: " + path)
            continue
        if path.startswith("webui/tests/"):
            file = Path(path).name
            if file == "plugin-fixture.mjs":
                scopes.update(("session", "memory"))
                continue
            if file in ("memory-load.mjs", "memory-quality.mjs"):
                scopes.add("memory")
                continue
            if file == "state-graph.js":
                for suite in (WEB / "tests").glob("*.test.js"):
                    if "./state-graph.js" in suite.read_text():
                        units.add(suite.name.split(".")[0])
                for suite in (WEB / "tests/resilience").glob("*.test.js"):
                    if "../state-graph.js" in suite.read_text():
                        resilience.add("./tests/resilience/" + suite.name)
                continue
            if file == "assertion-audit.e2e.mjs":
                browser.add("assertion-audit")
                continue
            if file in ("offline-workbench.mjs", "panel-fixture.mjs", "fixture-outcomes.mjs"):
                # Follow both shared browser harnesses, including indirect users.
                harnesses = ("panel-fixture.mjs", "offline-workbench.mjs")
                dependencies = (*harnesses, file) if file == "fixture-outcomes.mjs" else (file,)
                for suite in (WEB / "tests").glob("*.e2e.mjs"):
                    source = suite.read_text()
                    if any("./" + dep in source for dep in dependencies):
                        browser.add(suite.name.removesuffix(".e2e.mjs"))
                if file == "fixture-outcomes.mjs":
                    resilience.add("./tests/resilience/drafts.test.js")
                continue
            if file in ("native-workbench.mjs", "fixture-elicitation.mjs", "without-plugins.mjs"):
                scopes.update(("bridge", "queue", "session", "files", "accounts", "models",
                               "extensions", "history", "memory", "goals"))
                print("Separate local Codex fixtures: bun run test:native and bun run test:profiles")
                continue
            if file == "shared-conversations.e2e.mjs":
                scopes.update(("memory", "history", "accounts"))
                print("Separate local Codex fixture: bun run test:profiles")
                continue
            if file == "composer-native.e2e.mjs":
                # The native script needs a running workbench. CI uses its isolated model picker counterpart.
                print("Separate local workbench: bun tests/composer-native.e2e.mjs")
                browser.add("model-options")
                units.add("model-options")
                continue
            if file in unit_files.values():
                units.add(file.split(".")[0])
                include_resilience(file.split(".")[0])
            elif (
                file.endswith(".e2e.mjs")
                and file.removesuffix(".e2e.mjs") in " ".join(BROWSERS.values()).split()
            ):
                browser.add(file.removesuffix(".e2e.mjs"))
            elif file.endswith((".js", ".ts", ".mjs")) and (ROOT / path).exists():
                print("Separate integration fixture, not executed:", path)
            continue
        if path.startswith("webui/"):
            if name in unit_files:
                units.add(name)
                include_resilience(name)
            scopes.update(EXTRA.get(name, "").split())
            if path in (
                "webui/server.ts",
                "webui/public/app.js",
                "webui/package.json",
                "webui/bun.lock",
            ) or (
                name not in unit_files
                and name not in EXTRA
                and path.endswith((".js", ".ts"))
            ):
                checks.add(("bun", "run", "check"))
    if set(paths).intersection({".github/workflows/checks.yml", "scripts/related_tests.py",
                                "scripts/test_related_tests.py", "scripts/ci_groups.py",
                                "scripts/test_ci_groups.py", "scripts/receipts.py", "scripts/test_receipts.py"}):
        scopes.add("tools")
    if "computer" in scopes and level == "related":
        checks.add(("python3", "-m", "unittest", "discover", "-s", "computer", "-p", "test_*.py"))
    if "memory" in scopes and level == "related":
        checks.add(("bun", "tests/memory-quality.mjs"))
    if "tools" in scopes:
        python.update((PYTHON["related_tests"], PYTHON["ci_groups"], PYTHON["receipts"]))
    if python:
        python.add(feature_tests)
    if scopes.intersection({"goals", "supervisor"}):
        resilience.add("./tests/resilience/budgets.test.js")
    if "drafts" in scopes:
        resilience.add("./tests/resilience/attachments.test.js")
    if "history" in scopes:
        resilience.add("./tests/resilience/thread-sidebar.test.js")
        resilience.add("./tests/resilience/conversation-cache.test.js")
    if "rooms" in scopes:
        resilience.update(("./tests/resilience/rooms-config.test.js", "./tests/resilience/rooms-uncertain.test.js"))
    for scope in scopes:
        if scope not in ("memory", "tools"):
            resilience.add("./tests/resilience/" + scope + ".test.js")
        units.update(UNITS[scope].split())
        browser.update(BROWSERS.get(scope, "").split())
    if ci and any(
        path.startswith("webui/tests/") and Path(path).name in {
            "fixture-outcomes.mjs", "offline-workbench.mjs", "panel-fixture.mjs",
            *(name + ".e2e.mjs" for name in (
                "extensions", "git-panel", "schedules", "usability", "model-options",
                "native-records", "session-tools", "command-tools",
            )),
        } for path in paths
    ):
        browser.add("assertion-audit")
    # CI builds the detector per isolated matrix job. Local runs, including
    # a fresh checkout, must also test the current Go sources.
    build_detector = [(WEB, ("bun", "run", "build:redact"))] if "redaction" in scopes and not ci else []
    browser_commands = []
    if level == "browser" or (ci and browser):
        if not browser:
            raise ValueError(
                "No standalone browser fixture matched. Choose a feature with a browser fixture."
            )
        browser_commands = [
            (
                WEB,
                (
                    "bun",
                    "build",
                    "public/app.js",
                    "--target=browser",
                    "--outfile=public/app.bundle.js",
                ),
            )
        ] + [(WEB, ("bun", f"tests/{name}.e2e.mjs")) for name in sorted(browser)]
        if level == "browser":
            return build_detector + browser_commands
    if level == "resilience":
        units.intersection_update({"supervisor", "redaction", "rooms-project", "rooms-patches", "delivery-archive", "cage-plugins", "memory-plugin", "auto-continue", "account-sort", "memory-chaos", "memory-model", "memory-learning-chaos", "memory-discovery", "memory-organization"})
        python.intersection_update({feature_tests})
        checks.clear()
        if not (units or python or resilience):
            raise ValueError("No resilience suite matched. Select a mapped scope.")
    result = [(WEB if cmd[0] == "bun" else ROOT, cmd) for cmd in sorted(checks)]
    for folder, file in sorted(python):
        result.append(
            (ROOT, ("python3", "-m", "unittest", "discover", "-s", folder, "-p", file))
        )
    if level == "fast":
        units.difference_update({"working-indicator", "turn-working"})
        if not units and not resilience and not result and scopes:
            raise ValueError("This feature needs the related layer. Omit --level fast.")
    if units or resilience:
        result.append(
            (
                WEB,
                (
                    "bun",
                    "test",
                    *("./tests/" + unit_files[name] for name in sorted(units)),
                    *sorted(resilience),
                ),
            )
        )
    if ci and not (units or resilience or python or browser) and any(
        not path.startswith("docs/") and not path.endswith(".md") for path in paths
    ):
        raise ValueError("No tests selected for non-documentation changes")
    return build_detector + result + browser_commands


def all_offline_inputs():
    paths = ["webui/package.json", *(folder + "/" + file for folder, file in PYTHON.values())]
    return paths, list(UNITS)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--all-offline", action="store_true", help="All mapped offline scopes and Python fixtures")
    source.add_argument("--scope", action="append", choices=sorted(UNITS))
    source.add_argument("--base", help="Compare the checkout with a Git commit")
    source.add_argument("--staged", action="store_true")
    source.add_argument(
        "--path", action="append", help="Repository-relative changed path, repeatable"
    )
    parser.add_argument(
        "--level", choices=["fast", "related", "resilience", "browser"], default="related"
    )
    parser.add_argument("--fresh", action="store_true", help="Refresh local offline test results")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument(
        "--ci",
        action="store_true",
        help="Install frozen Bun dependencies only when the plan uses Bun",
    )
    args = parser.parse_args()
    paths, scopes = (
        (args.path or [], args.scope or [])
        if args.scope or args.path or args.all_offline
        else changes(args.base, args.staged)
    )
    if args.all_offline:
        paths, scopes = all_offline_inputs()
    try:
        commands = plan(paths, scopes, args.level, ci=args.ci)
        if args.ci and any(cmd[-1].endswith(".e2e.mjs") for _, cmd in commands):
            commands.insert(0, (WEB, ("bun", "x", "playwright", "install", "--with-deps", "chromium")))
    except ValueError as error:
        parser.error(str(error))
    if not commands:
        print(
            "No matching offline tests at this level. Use --scope to select a feature."
        )
    if args.ci and any(cwd == WEB for cwd, _ in commands):
        commands.insert(0, (WEB, ("bun", "install", "--frozen-lockfile")))
    run_commands(commands, args.dry_run, local=not args.ci and not os.getenv("CI"), fresh=args.fresh)


def run_commands(commands, dry_run=False, *, local=False, fresh=False):
    cache = None
    passed = []
    if local and not dry_run:
        from receipts import Receipts, cacheable
        if any(cacheable(cmd) for _, cmd in commands):
            try:
                cache = Receipts(ROOT)
            except (OSError, subprocess.SubprocessError):
                print("Local results unavailable, running tests", flush=True)
    try:
        started = time.perf_counter()
        for index, (cwd, cmd) in enumerate(commands, 1):
            print(f"[{cwd.relative_to(ROOT)}] {shlex.join(cmd)}", flush=True)
            if not dry_run:
                receipt = None
                if cache and cacheable(cmd):
                    receipt = cache.path(cwd, cmd)
                    if not fresh and cache.hit(receipt):
                        print("Reused local success (unchanged inputs)", flush=True)
                        continue
                    receipt.unlink(missing_ok=True)
                env = os.environ.copy()
                if cmd[:2] == ("bun", "test") or cmd[0] == "python3":
                    # Git fixtures create synthetic identities in disposable repos.
                    env["GIT_CONFIG_GLOBAL"] = os.devnull
                if cmd[0] == "docker":
                    env.update(WEBUI_PASSWORD="fixture", BROWSER_PASSWORD="fixture")
                step = time.perf_counter()
                try:
                    subprocess.run(cmd, cwd=cwd, env=env, check=True)
                    if receipt:
                        passed.append(receipt)
                finally:
                    now = time.perf_counter()
                    print(f"[{index}/{len(commands)}] {now-step:.2f}s · total {now-started:.2f}s", flush=True)
    finally:
        if cache:
            try:
                cache.save(passed)
            except (OSError, subprocess.SubprocessError):
                print("Could not save local results", flush=True)


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        sys.exit(error.returncode)
