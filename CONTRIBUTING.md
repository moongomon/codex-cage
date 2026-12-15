# Contributing

## Local checks

Use Python 3.11+ from the repository root. Install WebUI dependencies once with `(cd webui && bun install --frozen-lockfile)`. The selector reads tracked changes relative to HEAD and nonignored untracked files. Use an explicit scope when several tasks share one checkout.

```bash
python3 scripts/related_tests.py --dry-run
python3 scripts/related_tests.py
python3 scripts/related_tests.py --staged
python3 scripts/related_tests.py --scope working --level fast
python3 scripts/related_tests.py --scope working
python3 scripts/related_tests.py --scope working --level browser
python3 scripts/related_tests.py --path scripts/accounts.py
```

| Level | Coverage |
| --- | --- |
| `fast` | Affected logic and configuration checks, skipping the heavy app DOM fixtures |
| `related` (default) | Affected tests including relevant DOM fixtures, with build checks for entrypoints |
| `resilience` | Only mapped fault, rule and generated suites. Skips the build and heavy app DOM fixtures |
| `browser` | Selected standalone Playwright tests only. Requires Chromium and its system libraries |

From `webui/`, `bun run test` uses the same selector. Use `--help` to list scopes. Repeat `--scope` or `--path` to combine features or paths. Paths are repository-relative. A preview lists commands without executing them. An empty plan does not establish coverage. Review the plan for changes to large entrypoints and update the selector when adding a feature. Tests that use a running workspace or model require separate setup.

[CI](.github/workflows/checks.yml) runs related checks against the pull request base or previous push. Documentation-only changes skip Bun installation and test execution. The host updater keeps its separate isolated release checks.

## Resilience checks

The selector pairs each feature with generated inputs, explicit rule combinations and failure cases. Run these commands from the repository root.

```bash
python3 scripts/related_tests.py --all-offline
python3 scripts/related_tests.py --all-offline --level browser
(cd webui && CAGE_RUNS=500 CAGE_SEED=42005 bun run test:resilience)
```

The first command includes the WebUI build check, mapped Bun suites and Python fixtures. It requires Git and Docker Compose for local fixtures. The browser command runs only the standalone browser fixtures. Neither command starts a production deployment or sends prompts to a live model.

For a quick combination check, run `python3 scripts/related_tests.py --scope queue --scope schedules --level resilience`. Increase `CAGE_RUNS` and change `CAGE_SEED` to explore different traces. The selector reports elapsed time per command and cumulative wall time, including a failed command. Dry runs only list the plan. Compare like-for-like scopes and run counts. A focused run does not replace the related regression.

Run `CAGE_RUNS=1200 CAGE_SEED=917355 python3 scripts/related_tests.py --scope history --scope accounts --level resilience` to exercise conversation imports and account handoffs. The handoff matrix combines source availability, destination failures and conversation types using simulated workers and a fresh SQLite database per case. Generated traces move one conversation among three workstations, including returns to earlier owners. Check the confirmed owner, the number of sends and the ordered history after each hop. A missing receipt must block further handoffs until the destination records a user message. An explicit rejection leaves the source available for retry.

The queue fixtures combine duplicate notifications, completion before the RPC response, late failures, disconnects, retries and disk write failures. The scheduler fixtures check whether a failed save can launch a rejected job or consume a one-shot job. Memory fixtures hold provider responses until a second workstation has disabled memory. These orderings use explicit promise gates instead of sleeping.

The generated WebUI properties default to 80 cases per test with seed 20261214. To replay a failure, run the failing file and test name alone, with the printed seed and shrink path and the original run count. For example, from `webui/` use `CAGE_SEED=42005 CAGE_RUNS=500 CAGE_PATH='0:1' bun test ./tests/resilience/queue.test.js -t 'generated: add'`, replacing the example values with those from the failure. Memory uses its [own replay variables](docs/local-memory.md). Python fixtures use a fixed seed and temporary directories.

| Scope | Property or rule | Example failure |
| --- | --- | --- |
| session | Transcript order, keyboard modifiers and rendering | Incomplete message or code block |
| memory | Scope matrix and two-worker operation sequences | Killed writer, full database or stalled provider |
| extensions | Skill metadata and model catalog | Interrupted reload or cache replacement |
| tasks | Plan counters and lifecycle events | Late completion from an older turn |
| goals | Budgets, states and time units | Missing counters and invalid budgets |
| working | Timestamp precedence and reload | Storage unavailable |
| accounts | Routing and preference ownership | Offline worker and truncated reply |
| history | Unicode pagination and surrounding context | Lost page and bad cursor |
| queue | Ordering and delivery eligibility | Late acceptance after send failure |
| drafts | Reopen, delete and handoff | Quota and malformed data |
| files | Byte caps and revision consistency | Concurrent write |
| git | Hunk reconstruction and status pairs | Stale patch in a disposable repository |
| schedules | Calendar rules and duplicate ticks | Restart mid-run |
| ui | Panel geometry and response ordering | Failed refresh with cached content |
| auth | Local settings location | Missing or truncated settings |
| bridge | Error mapping and RPC identifiers | Partial error payload |
| browser | Navigation and restored addresses | Connection reset in the Playwright fixture |
| terminal | PTY geometry and working directory | Directory removed between requests |
| tools | Selection order and scope inventory | Unmapped module |

The Python suite also exercises account configuration, port exhaustion, interrupted state writes during account updates and deployment, and timeouts during handoff. Each scope covers representative risks. The tests do not exhaust every event sequence or operating-system failure. When adding a scope, include a matching file under `webui/tests/resilience/` or explicitly register its dedicated suite and update the inventory test in `scripts/test_feature_resilience.py`.

## Local Codex integration

Run these separately from automatic test selection. Both commands launch a temporary WebUI and a loopback Responses fixture with no real account. They require Bun and the Codex CLI on PATH. The native cases were verified with CLI 0.177.3 and its bundled model catalog.

```bash
cd webui
bun run test:native
bun run test:profiles
```

The native suite exercises model requests, MCP prompts, queues, file events, temporary chats and restart behavior. It uses a synthetic stdio peer for startup diagnostics and unknown protocol messages. The profiles suite requires Linux with Bubblewrap, user namespaces and Playwright Chromium. It runs two workstations behind a local gateway and binds the same empty temporary home into both. Keep real account fixtures separate.

## Full regression

Use the following commands for an explicit full offline regression or release check.

```bash
bash -n cage && sh -n scripts/start.sh
WEBUI_PASSWORD=fixture BROWSER_PASSWORD=fixture docker compose config -q
(cd webui && bun install --frozen-lockfile && bun run check && bun run test:unit)
python3 -m unittest discover -s ops/codex-cage-deploy
python3 -m unittest discover -s scripts
```

Include a regression test for bug fixes and describe any data migration or service restart. Keep machine-specific configuration in ignored files. Review the staged diff, including generated files, personal paths and screenshots, before pushing.

The workflow runs checks only. See the [optional host updater](ops/codex-cage-deploy/README.md) for deployment.
