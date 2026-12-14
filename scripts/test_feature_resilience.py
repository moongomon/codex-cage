"""Offline rule traversal, seeded inputs and failure recovery for Python features."""
import itertools
import json
import random
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import accounts
import account_broker
import account_update
import related_tests as selector
# account_update imports the host's handoff implementation from the checkout.
import deploy
from continuation import Handoff


class FeatureResilience(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.rng = random.Random(20261214)

    def test_tools(self):
        scopes = sorted(selector.UNITS)
        for _ in range(60):
            choices = self.rng.choices(scopes, k=8)
            plan = selector.plan([], choices)
            self.assertEqual(plan, selector.plan([], sorted(set(choices))))
            self.assertEqual(plan, selector.plan([], choices[::-1]))
        for name in scopes:
            with self.subTest(name=name):
                commands = ' '.join(' '.join(cmd) for _, cmd in selector.plan([], [name]))
                if name == 'memory':
                    for suite in ('memory-model', 'memory-chaos'):
                        self.assertIn(suite+'.test.js', commands)
                elif name == 'tools':
                    self.assertIn('test_feature_resilience.py', commands)
                else:
                    filename = 'resilience/'+name+'.test.js'
                    self.assertIn(filename, commands)
                    text = (selector.WEB/'tests'/filename).read_text()
                    for mode in ('generated', 'rules', 'fault'):
                        self.assertIn('\n'+mode+'(', text)
        with self.assertRaises(ValueError):
            selector.plan(['scripts/missing_scope.py'], [])
        self.assertTrue(selector.plan([], ['tools']))

    def test_accounts(self):
        first = dict(id='default', name='Main', secret='a'*64)
        for _ in range(60):
            numbers = self.rng.sample(range(1, 200), 8)
            rows = [dict(id=f'work{i}', name=str(i), secret=f'{i:064x}', port=4000+i)
                    for i in numbers]
            accounts.validate([first, *rows])
            with self.assertRaises(ValueError):
                accounts.validate([first, *rows, dict(rows[-1])])
            accounts.validate([first, *reversed(rows)])
        for port, disabled in itertools.product([1023, 1024, 65535, 65536], [True, False]):
            row = dict(rows[0], port=port, disabled=disabled)
            if 1024 <= port <= 65535:
                accounts.validate([first, row])
            else:
                with self.assertRaises(ValueError):
                    accounts.validate([first, row])

    def test_account_broker(self):
        ports = range(4100, 4105)
        # Every port may be free, reserved by the manifest, or busy at runtime.
        for states in itertools.product(range(3), repeat=len(ports)):
            free = [p for p, s in zip(ports, states) if s == 0]
            used = [p for p, s in zip(ports, states) if s == 1]
            self.rng.shuffle(used)
            choose = lambda: account_broker.choose_port(None, used, (4100, 4104), free.__contains__)
            if free:
                selected = choose()
                self.assertIn(selected, free)
                free.remove(selected)
            if free:
                self.assertNotEqual(choose(), selected)
            else:
                with self.assertRaises(ValueError):
                    choose()

    def atomic_save(self, save):
        path = self.root/'state.json'
        for count, failure in itertools.product([0, 1, 9], ['fsync', 'replace']):
            old = {'previous': self.rng.randrange(10000)}
            new = {'items': [self.rng.randrange(10000) for _ in range(count)]}
            save(path, old)
            target = 'os.fsync' if failure == 'fsync' else 'pathlib.Path.replace'
            with patch(target, side_effect=OSError('disk full')), self.assertRaises(OSError):
                save(path, new)
            self.assertEqual(json.loads(path.read_text()), old)
            save(path, new)
            self.assertEqual(json.loads(path.read_text()), new)

    def test_account_update(self):
        self.atomic_save(account_update.save)

    def test_deploy(self):
        self.atomic_save(deploy.write)

    def test_continuation(self):
        for source, origin, ephemeral, parent, attached in itertools.product(
                ['vscode', 'appServer', 'cli'], ['codex-webui', 'other'], *([[True, False]]*3)):
            thread = dict(source=source, originator=origin, ephemeral=ephemeral,
                          parentThreadId=parent, attachedToThreadId=attached)
            self.assertEqual(Handoff.owned(thread), source != 'cli' and origin == 'codex-webui'
                             and not any([ephemeral, parent, attached]))
        for _ in range(40):
            failure = self.rng.choice(['host/schedules', 'thread/list', 'host/queue', 'thread/turns/list'])
            calls = []
            def rpc(method, **kwargs):
                calls.append(method)
                if method == failure:
                    raise TimeoutError(method)
                return {'jobs': [], 'items': [], 'data': [dict(id='demo', source='vscode',
                        originator='codex-webui', status={'type': 'active'})]}
            handoff = Handoff(self.root, rpc, self.fail, lambda *args: None)
            self.assertFalse(handoff.prepare())
            self.assertIn(failure, calls)
            self.assertNotIn('turn/interrupt', calls)
            self.assertFalse(handoff.path.exists())
