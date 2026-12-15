import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import related_tests
import ui_audit_report


class Audit(unittest.TestCase):
    def test_selection(self):
        for name in ('ui_audit', 'ui_audit_report', 'test_ui_audit'):
            commands = related_tests.plan(['scripts/' + name + '.py'], (), 'related')
            self.assertIn('test_ui_audit.py', [arg for _, cmd in commands for arg in cmd])

    def test_missing_events_fail_and_labels_are_escaped(self):
        with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(io.StringIO()):
            root = Path(tmp)
            (root / 'public').mkdir()
            (root / 'public/index.html').write_text('<dialog id="demo"></dialog>')
            (root / 'results.json').write_text(json.dumps({'annotations': 0}))
            log = root / 'annotations.e2e.mjs.jsonl'
            with patch.object(ui_audit_report, 'WEB', root), patch.object(ui_audit_report, 'BROWSERS', {}):
                self.assertEqual(ui_audit_report.report(root), 1)
                for count in (0, 1, 50):
                    for opened in (False, True):
                        for clicked in (False, True):
                            rows = [['wide', 'surface', 'demo', '']] if opened else []
                            for i in range(count):
                                label = '<tag>' + str(i)
                                rows.append(['wide', 'opener', 'demo', label])
                                if clicked:
                                    rows.append(['wide', 'click', 'demo', label])
                            log.write_text(''.join(json.dumps(row) + '\n' for row in rows))
                            expected = int(not opened or (count > 0 and not clicked))
                            self.assertEqual(ui_audit_report.report(root), expected, (count, opened, clicked))
                            html = (root / 'report.html').read_text()
                            self.assertNotIn('<tag>', html)
                            if count:
                                self.assertIn('&lt;tag&gt;', html)
