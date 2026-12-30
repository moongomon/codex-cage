import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import related_tests as selector


class Selection(unittest.TestCase):
    def test_ci_requires_real_tests(self):
        for path in ("unknown.sh", "webui/unmapped.ts", "webui/tests/unmapped.e2e.mjs"):
            with self.assertRaises(ValueError):
                selector.plan([path, "README.md"], [], ci=True)
        self.assertEqual(selector.plan(["README.md"], [], ci=True), [])
        for path in ("enroll.e2e.mjs", "offline-workbench.mjs"):
            plan = selector.plan(["webui/tests/" + path], [], ci=True)
            self.assertTrue(any(cmd[-1].endswith(".e2e.mjs") for _, cmd in plan))

    def commands(self, *paths, scopes=(), level="related"):
        return [" ".join(cmd) for _, cmd in selector.plan(paths, scopes, level)]

    def test_redaction_engine_runs_in_all_three_matrix_groups(self):
        import ci_groups
        for path in ("webui/plugins/redact/engine/models.go", "webui/redaction-gateway.js",
                     "webui/public/browser-plugins.js", "webui/public/index.html", "scripts/accounts.py",
                     "webui/redaction-history.js", "webui/redaction-fields.js",
                     "webui/tests/redaction.test.js", "webui/tests/resilience/redaction.test.js"):
            for level in ("related", "browser", "resilience"):
                self.assertEqual(self.commands(path, level=level)[0], "bun run build:redact")
            jobs = ci_groups.partition(selector.plan([path], [], ci=True))
            matched = {j["name"] for j in jobs if "redaction." in json.dumps(j["commands"])}
            self.assertEqual(matched, {"unit", "resilience", "browser-ui"})

    def test_computer_selection(self):
        for path in ("computer/windows.py", "computer/helper.py", "computer/desktop.py", "computer/test_desktop.py",
                     "webui/computer.js", "webui/public/computer.css",
                     "webui/public/computer.js", "webui/history-mcp.js", "webui/shared-activity.js",
                     "webui/tests/resilience/computer.test.js"):
            args = [arg for _, cmd in selector.plan([path], [], ci=True) for arg in cmd]
            for suite in ("./tests/resilience/computer.test.js", "./tests/history-mcp.test.js",
                          "./tests/auto-continue.test.js", "tests/computer.e2e.mjs", "test_*.py"):
                self.assertEqual(args.count(suite), 1, (path, suite))

    def test_tab_title_selection(self):
        plan = selector.plan(["webui/public/tab-title.js"], [], ci=True)
        args = [arg for _, cmd in plan for arg in cmd]
        self.assertIn("./tests/resilience/tab-title.test.js", args)
        for suite in ("retitle", "rooms", "history-drafts", "conversation-cache"):
            self.assertEqual(args.count(f"tests/{suite}.e2e.mjs"), 1)

    def test_retitle_selection(self):
        for path in ("public/thread-retitle.js", "thread-retitle.js", "public/thread-manager.js",
                     "thread-titles.js", "shared-conversations.js", "temporary-threads.js"):
            plan = selector.plan(["webui/" + path], [], ci=True)
            args = [arg for _, cmd in plan for arg in cmd]
            self.assertEqual(args.count("./tests/resilience/retitle.test.js"), 1)
            self.assertEqual(args.count("tests/retitle.e2e.mjs"), 1)

    def test_feature_extraction_selection(self):
        for path in ("public/extract-filter.js", "public/thread-extract.js", "public/thread-extract.css",
                     "thread-extract.js", "public/desktop.js", "account-hub.js", "shared-conversations.js",
                     "temporary-threads.js", "tests/resilience/extract.test.js"):
            plan = selector.plan(["webui/" + path], [], ci=True)
            args = [arg for _, cmd in plan for arg in cmd]
            for suite in ("./tests/thread-extract.test.js", "./tests/resilience/extract.test.js",
                          "tests/thread-extract.e2e.mjs"):
                self.assertEqual(args.count(suite), 1, (path, suite))

    def test_shared_history_windows(self):
        for path in ("shared-conversations.js", "public/history-reader.js", "public/command-tools.js"):
            plan = selector.plan(["webui/" + path], [], ci=True)
            args = [arg for _, cmd in plan for arg in cmd]
            for suite in ("./tests/history-reader.test.js", "./tests/resilience/history.test.js",
                          "tests/conversation-cache.e2e.mjs"):
                self.assertEqual(args.count(suite), 1)
        self.assertIn("activitysummary", selector.HINTS["history"])

    def test_new_chat_quota_selection(self):
        for path in ("new-chat", "account-switcher", "account-quota", "git-panel"):
            args = [arg for _, cmd in selector.plan(["webui/public/" + path + ".js"], [], ci=True)
                    for arg in cmd]
            self.assertEqual(args.count("tests/history-drafts.e2e.mjs"), 1)
            if path != "git-panel":
                self.assertIn("./tests/account-sort.test.js", args)

    def test_cached_history(self):
        for path in ("public/auth-bootstrap.js", "public/conversation-scroll.js",
                     "public/conversation-cache.js", "public/history-preview.js", "public/new-chat.js",
                     "tests/resilience/conversation-cache.test.js", "account-hub.js"):
            plan = selector.plan(["webui/" + path], [], ci=True)
            args = [arg for _, cmd in plan for arg in cmd]
            self.assertIn("./tests/resilience/conversation-cache.test.js", args)
            for name in ("history-drafts", "cache-storage", "conversation-cache"):
                self.assertIn("tests/" + name + ".e2e.mjs", args)

    def test_room_coordinator_and_task_editor(self):
        for path in ("webui/plugins/rooms/execution-access.js", "webui/plugins/rooms/models.js", "webui/public/reasoning-labels.js",
                     "webui/plugins/rooms/routing.js", "webui/public/account-quota.js", "webui/quota-events.js",
                     "webui/plugins/rooms/editor.js", "webui/tests/resilience/rooms-config.test.js",
                     "webui/shared-conversations.js", "webui/public/browser-plugins.js",
                     "webui/tests/rooms-native.e2e.mjs", "webui/tests/rooms-config-refresh.e2e.mjs",
                     "webui/tests/resilience/rooms-uncertain.test.js"):
            with self.subTest(path=path):
                files = [arg for _, cmd in selector.plan([path], [], ci=True) for arg in cmd]
                for name in ("rooms.test.js", "rooms-patches.test.js", "resilience/rooms.test.js",
                             "resilience/rooms-config.test.js", "resilience/rooms-uncertain.test.js"):
                    self.assertEqual(files.count("./tests/" + name), 1)
                for name in ("rooms", "rooms-native", "rooms-config-refresh"):
                    self.assertIn("tests/" + name + ".e2e.mjs", files)
        resilience = " ".join(self.commands(scopes=["rooms"], level="resilience"))
        self.assertIn("rooms-patches.test.js", resilience)
        self.assertIn("rooms-config.test.js", resilience)

    def test_direct_memory_commands(self):
        plan = " ".join(self.commands("webui/public/session-tools.js", level="browser"))
        for name in ("session-tools", "command-tools", "memory-learning"):
            self.assertIn(name + ".e2e.mjs", plan)
        self.assertIn("remembercommand", selector.HINTS["memory"])

    def test_plugin_catalog_and_managed_entry_points(self):
        for path in ("webui/cage-plugins.js", "webui/public/cage-plugins.js",
                     "webui/plugins/memory/ui/cage-memory.manifest.json", "webui/plugins/memory/ui/memory-injections.js",
                     "webui/plugins/memory/ui/memory-limits.js",
                     "webui/tests/plugin-fixture.mjs"):
            with self.subTest(path=path):
                plan = " ".join(" ".join(cmd) for _, cmd in selector.plan([path], [], ci=True))
                for file in ("memory-plugin.test.js", "memory-plugin.e2e.mjs", "cage-plugins.test.js", "local-memory.test.js", "cage-plugins.e2e.mjs",
                             "memory-center.e2e.mjs", "command-tools.e2e.mjs"):
                    self.assertIn(file, plan)
                if path.endswith("/cage-plugins.js"):
                    for file in ("supervisor.test.js", "resilience/supervisor.test.js", "supervisor.e2e.mjs"):
                        self.assertIn(file, plan)
        self.assertIn("cage-plugins.test.js", " ".join(self.commands("webui/cage-plugins.js", level="resilience")))
        self.assertIn("mcp-workbench.e2e.mjs", " ".join(self.commands("webui/cage-plugins.js", level="browser")))

    def test_priority_controls_cross_client_coverage(self):
        for name in ("local-memory.test.js", "memory-plugin.test.js", "memory-plugin.e2e.mjs"):
            plan = selector.plan(["webui/tests/" + name], [], ci=True)
            files = [arg for _, cmd in plan for arg in cmd]
            for suite in ("./tests/local-memory.test.js", "./tests/memory-plugin.test.js", "tests/memory-plugin.e2e.mjs"):
                self.assertEqual(files.count(suite), 1)

    def test_memory_center(self):
        path = "webui/plugins/memory/ui/memory-center.js"
        browser = " ".join(self.commands(path, level="browser"))
        for stem in ("memory-center", "memory-learning", "session-tools", "controls"):
            self.assertIn(stem + ".e2e.mjs", browser)
        for stem in ("local-memory", "memory-learning-chaos", "session-tools"):
            self.assertIn(stem + ".test.js", " ".join(self.commands(path)))

    def test_local_retrieval_dependencies(self):
        for file in ("memory-dedup.js", "memory-worker.js", "memory-background.js", "memory-ranking.js", "memory-encoder.js", "memory-encoder.py", "memory-requirements.txt"):
            self.assertIn("local-memory.test.js", " ".join(self.commands("webui/plugins/memory/"+("assets/" if file.endswith((".py",".txt")) else "")+file)))

    def test_memory_guidance_includes_tool_and_storage_checks(self):
        for path in ("scripts/storage-guidance.md", "scripts/storage_guidance.py", "webui/plugins/memory/guidance.md"):
            commands = " ".join(self.commands(path))
            for suite in ("test_storage_guidance.py", "local-memory.test.js", "memory-model.test.js", "memory-chaos.test.js"):
                self.assertIn(suite, commands)

    def test_card_login_selects_account_tests(self):
        self.assertIn("test_accounts.py", " ".join(self.commands("scripts/card_login.py")))

    def test_executable_plugin_examples(self):
        for name in ("clock.ts", "verify.mjs", "request.schema.json"):
            plan = " ".join(self.commands("docs/cage-plugins/v1/" + name))
            self.assertIn("verify.mjs", plan)
            self.assertIn("memory-plugin.test.js", plan)

    def test_docs_do_not_launch_anything(self):
        self.assertEqual(self.commands("docs/accounts.md", "README.md"), [])

    def test_native_workspace_routes(self):
        for module, test in [
            ("live-service", "realtime"), ("native-remote", "native-remote"),
            ("file-streams", "file-streams"), ("migration", "migration"),
            ("native-records", "native-records"), ("command-tools", "command-tools"),
            ("local-report", "migration"), ("runtime-policy", "memory-chaos"),
        ]:
            path = "webui/" + module + ".js"
            with self.subTest(path=path):
                self.assertIn(test + ".test.", " ".join(self.commands(path)))
                if test != "memory-chaos":
                    self.assertIn(test + ".e2e.mjs", " ".join(self.commands(path, level="browser")))
        browser = self.commands("webui/tests/offline-workbench.mjs", level="browser")
        self.assertIn("bun tests/command-tools.e2e.mjs", browser)
        self.assertNotIn("bun tests/native-workbench.mjs", browser)

    def test_browser_assertion_audit_runs_in_ci(self):
        path = "webui/tests/assertion-audit.e2e.mjs"
        expected = ("bun", "tests/assertion-audit.e2e.mjs")
        for changed in (path, "webui/tests/fixture-outcomes.mjs", "webui/tests/usability.e2e.mjs"):
            with self.subTest(changed=changed):
                self.assertIn((selector.WEB, expected), selector.plan([changed], [], ci=True))

    def test_native_model_picker_selects_isolated_coverage(self):
        commands = selector.plan(["webui/tests/composer-native.e2e.mjs"], [], ci=True)
        self.assertIn((selector.WEB, ("bun", "tests/model-options.e2e.mjs")), commands)
        self.assertNotIn((selector.WEB, ("bun", "tests/composer-native.e2e.mjs")), commands)

    def test_browser_fixtures_select_consumers(self):
        panel = set(self.commands("webui/tests/panel-fixture.mjs", level="browser"))
        offline = set(self.commands("webui/tests/offline-workbench.mjs", level="browser"))
        shared = set(self.commands("webui/tests/fixture-outcomes.mjs", level="browser"))
        self.assertIn("bun tests/usability.e2e.mjs", panel)
        self.assertIn("bun tests/model-options.e2e.mjs", offline)
        self.assertEqual(panel | offline, shared)
        self.assertNotIn("bun tests/shared-conversations.e2e.mjs", shared)

    def test_isolated_workbench_scripts(self):
        scripts = json.loads((selector.WEB / "package.json").read_text())["scripts"]
        for scope, files in selector.UNITS.items():
            for stem in files.split():
                with self.subTest(scope=scope, stem=stem):
                    self.assertIn("tests/" + stem + ".test.", scripts["test:unit"])
        for files in selector.BROWSERS.values():
            for stem in files.split():
                self.assertIn("tests/" + stem + ".e2e.mjs", scripts["test:browser"])
        for fixture in ("native-workbench", "fixture-elicitation"):
            selected = " ".join(self.commands("webui/tests/" + fixture + ".mjs"))
            for name in ["model-options", "mcp-workbench", "shared-conversations", "memory-chaos"]:
                self.assertIn(name + ".test.", selected)
        for name in ("shared-conversations", "account-switch"):
            self.assertNotIn(name + ".e2e.mjs", scripts["test:browser"])
        self.assertIn("native-workbench.mjs --profiles", scripts["test:profiles"])
        for entry in ("history-preview", "app"):
            self.assertIn(f"--outfile=public/{entry}.bundle.js", scripts["test:profiles"])

    def test_shared_switch_checks_worker_routing_and_history(self):
        path = "webui/public/shared-switch.js"
        selected = " ".join(self.commands(path))
        for group in ("accounts", "history", "bridge"):
            self.assertIn(f"resilience/{group}.test.js", selected)
        self.assertIn("bun tests/conversation-cache.e2e.mjs", self.commands(path, level="browser"))

    def test_account_enrollment_across_controller_and_browser(self):
        for path in ("scripts/account_broker.py", "webui/public/account-switcher.js", "webui/public/account-enrollment.js"):
            related = " ".join(self.commands(path))
            self.assertIn("test_account_broker.py", related)
            self.assertIn("resilience/accounts.test.js", related)
            self.assertIn("account-enrollment.test.js", related)
            self.assertIn("bun tests/enroll.e2e.mjs", self.commands(path, level="browser"))

    def test_state_graph_only_selects_its_consumers(self):
        commands = self.commands("webui/tests/state-graph.js",level="resilience")
        self.assertEqual(len(commands),1)
        for group in ("accounts","bridge","extensions","files","history","models","queue","session","tasks"):
            self.assertIn(f"resilience/{group}.test.js",commands[0])
        fast = json.loads((selector.WEB / "package.json").read_text())["scripts"]["test:states"]
        self.assertEqual(set(commands[0].split()[2:]), {p for p in fast.split() if p.endswith(".test.js")})
        self.assertIn("./tests/account-sort.test.js",commands[0])
        self.assertIn("./tests/auto-continue.test.js",commands[0])
        self.assertIn("test_enrollment_state_graph",fast)
        self.assertNotIn("turn-working.test.js",commands[0])
        self.assertNotIn("resilience/terminal.test.js",commands[0])

    def test_side_task_notices(self):
        path = "webui/public/turn-notices.js"
        related = " ".join(self.commands(path))
        for suite in ("resilience/queue", "turn-queue", "task-center", "working-indicator"):
            self.assertIn(suite + ".test.js", related)
        self.assertIn("bun tests/working-indicator.e2e.mjs", self.commands(path, level="browser"))

    def test_task_center_layers(self):
        for path in ("webui/task-center.js", "webui/public/task-center.js"):
            related = self.commands(path)
            self.assertIn("task-center.test.js", related[0])
            self.assertNotIn("goals.test.js", related[0])
            browser = self.commands(path, level="browser")
            self.assertEqual(browser[1:], ["bun tests/execution-events.e2e.mjs", "bun tests/task-center.e2e.mjs"])

    def test_resilience_excludes_unrelated_dom_and_build_steps(self):
        commands = self.commands(scopes=['queue', 'schedules', 'memory'], level='resilience')
        self.assertEqual(len(commands), 1)
        for name in ('resilience/queue', 'resilience/schedules', 'memory-chaos', 'memory-model'):
            self.assertIn(name + '.test.js', commands[0])
        self.assertNotIn('turn-working', commands[0])
        self.assertIn('test_feature_resilience.py', self.commands(scopes=['tools'], level='resilience')[0])

    def test_memory_faults_and_model_run_with_backend(self):
        for name in ('memory-policy','memory-mcp','local-memory','memory-stdio'):
            commands = ' '.join(self.commands('webui/plugins/memory/' + name + '.js'))
            for suite in ('local-memory','memory-chaos','memory-model'):
                self.assertIn(suite + '.test.js', commands)

    def test_native_memory_keys_cover_plugin_and_thread_policy(self):
        self.assertIn("plugins.nativeturn", selector.HINTS["memory"])
        for path in ("cage-plugins", "plugins/memory/memory-mcp", "plugins/memory/memory-host", "runtime-policy"):
            plan = " ".join(self.commands("webui/" + path + ".js", level="resilience"))
            for suite in ("cage-plugins.test.js", "resilience/bridge.test.js"):
                self.assertIn(suite, plan)

    def test_composer_actions(self):
        path = "webui/public/composer-action.js"
        units = " ".join(self.commands(path))
        for suite in ("working-indicator", "resilience/queue", "turn-working"):
            self.assertIn(suite + ".test.js", units)
        browser = self.commands(path, level="browser")
        for suite in ("composer-submit-state", "history-drafts", "working-indicator"):
            self.assertIn("bun tests/" + suite + ".e2e.mjs", browser)

    def test_local_dictation(self):
        for path in ("webui/public/local-dictation.js", "ops/dictation/service.py", "ops/dictation/nginx.conf"):
            units = " ".join(self.commands(path))
            self.assertIn("test_service.py", units)
            self.assertIn("resilience/session.test.js", units)
            self.assertIn("bun tests/session-tools.e2e.mjs", self.commands(path, level="browser"))

    def test_working_layers(self):
        fast = self.commands("webui/public/turn-clock.js", level="fast")
        self.assertEqual(len(fast), 1)
        self.assertIn("turn-clock.test.js", fast[0])
        self.assertNotIn("working-indicator.test.js", fast[0])
        related = self.commands(scopes=["working"])
        self.assertIn("working-indicator.test.js", related[0])
        self.assertNotIn("turn-working.test.js", related[0])
        self.assertNotIn("test:unit", related[0])
        browser = self.commands(scopes=["working"], level="browser")
        self.assertTrue(browser[0].startswith("bun build public/app.js"))
        self.assertEqual(browser[1:], ["bun tests/working-indicator.e2e.mjs"])

    def test_direct_sources_and_shared_resilience_helper(self):
        for path, scope in [('webui/file-search.js', 'files'),
                            ('webui/tests/goals.test.js', 'goals'),
                            ('webui/public/bridge-errors.js', 'bridge')]:
            self.assertIn('resilience/'+scope+'.test.js', ' '.join(self.commands(path)))
        self.assertIn('resilience/drafts.test.js', ' '.join(self.commands(scopes=['drafts'], level='fast')))
        self.assertIn('resilience/tasks.test.js', ' '.join(self.commands('webui/tests/resilience/support.js')))

    def test_direct_unit_and_mixed_changes_are_deduplicated(self):
        plan = self.commands(
            "webui/tests/i18n.test.ts",
            "webui/public/i18n.js",
            "scripts/account_update.py",
        )
        self.assertEqual(sum("i18n.test.ts" in cmd for cmd in plan), 1)
        self.assertEqual(len(plan), 5)
        self.assertEqual(sum("test_delivery_check.py" in cmd for cmd in plan), 1)
        self.assertTrue(any("test_feature_resilience.py" in cmd for cmd in plan))
        self.assertTrue(any("test_continuation.py" in cmd for cmd in plan))

    def test_real_account_fixtures_are_never_inferred(self):
        self.assertEqual(
            self.commands(
                "webui/tests/app-server.integration.test.ts",
                "webui/tests/review-api.test.ts",
            ),
            [],
        )
        # Changing the dual-workstation fixture selects offline coverage only.
        path = "webui/tests/shared-conversations.e2e.mjs"
        for opts in ({"level": "browser"}, {"ci": True}):
            args = [arg for _, cmd in selector.plan([path], [], **opts) for arg in cmd]
            self.assertIn("tests/memory-plugin.e2e.mjs", args)
            self.assertIn("tests/history-drafts.e2e.mjs", args)
            self.assertNotIn("tests/shared-conversations.e2e.mjs", args)
            self.assertNotIn("test:profiles", args)

    def test_git_scope_includes_untracked_and_deletions_but_staged_is_precise(self):
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(selector, "ROOT", Path(tmp)),
            patch.dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull),
        ):

            def git(*args):
                subprocess.run(
                    ["git", *args], cwd=tmp, check=True, stdout=subprocess.DEVNULL
                )

            git("init", "-b", "main")
            app = Path(tmp, "webui/public/app.js")
            app.parent.mkdir(parents=True)
            app.write_text("const workingClock=1;\n")
            git("add", ".")
            git(
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=test@example.invalid",
                "commit",
                "-m",
                "base",
            )
            app.unlink()
            git("add", "-u")
            Path(tmp, "new.js").write_text("")
            staged, hints = selector.changes(None, True)
            self.assertEqual(staged, {"webui/public/app.js"})
            self.assertEqual(hints, {"working"})
            self.assertEqual(selector.changes("HEAD")[0], staged | {"new.js"})
