# Codex Cage testing

Use the repository's [cage-related-tests skill](.agents/skills/cage-related-tests/SKILL.md) when choosing tests. Run the tests affected by the current task. If the checkout contains older work, pass the relevant feature via `--scope` or paths via `--path` to `python3 scripts/related_tests.py`. Keep the full suite for releases and explicit full-regression requests.
