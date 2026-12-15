"""Collect UI evidence from isolated fixtures only. Run python3 scripts/ui_audit.py OUTPUT."""
import argparse
import json
import os
from pathlib import Path
import subprocess
from related_tests import BROWSERS, WEB


def run(out):
    out.mkdir(parents=True, exist_ok=False)
    env = dict(os.environ, CAGE_UI_AUDIT=str(out))
    subprocess.run(['bun', 'build', 'public/app.js', '--target=browser',
                    '--outfile=public/app.bundle.js'], cwd=WEB, check=True)
    names = sorted(set(' '.join(BROWSERS.values()).split()) | {'annotations'})
    results = {}
    for name in names:
        log = out / (name + '.log')
        with log.open('w') as stream:
            try:
                result = subprocess.run(['bun', '--preload', './tests/ui-audit-preload.mjs',
                                         'tests/' + name + '.e2e.mjs'], cwd=WEB, env=env,
                                        stdout=stream, stderr=subprocess.STDOUT, timeout=150)
                results[name] = result.returncode
            except subprocess.TimeoutExpired:
                results[name] = 'timeout'
        print(name, results[name], flush=True)
        (out/'results.json').write_text(json.dumps(results, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--report-only', action='store_true')
    args = parser.parse_args()
    directory = args.output.resolve()
    if not args.report_only:
        run(directory)
    from ui_audit_report import report
    raise SystemExit(report(directory))
