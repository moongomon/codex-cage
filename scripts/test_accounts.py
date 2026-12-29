import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import accounts
import card_login
from accounts import PRIMARY, ROOT, build, validate


class Accounts(unittest.TestCase):
    def setUp(self):
        self.base=json.loads(subprocess.check_output(['docker','compose','-f','docker-compose.yml','config','--format','json'],
            cwd=ROOT, env={'PATH':os.environ['PATH'],'WEBUI_PASSWORD':'hub-pass','BROWSER_PASSWORD':'desktop-pass',
                           'CAGE_HOME':'/fixture/user','CAGE_WORKSPACE':'/fixture/project','CAGE_BROWSER':'/fixture/chromium'}))
        self.rows=[{'id': 'default','name': 'Default','secret': 'a'*64},{'id': 'work','name': 'Work','secret': 'b'*64,'port': 4002}]

    def test_computer_policy_lives_on_the_hub(self):
        for setting in ('on', 'off'):
            self.base['services'][PRIMARY]['environment']['CAGE_COMPUTER'] = setting
            services = build(self.base, self.rows)['services']
            self.assertEqual(services[accounts.HUB]['environment']['CAGE_COMPUTER'], setting)
            for worker in (PRIMARY, 'worker-work'):
                self.assertNotIn('conversation-index', [m['source'] for m in services[worker]['volumes']])

    def test_protection_requirement_is_shared_by_the_gateway_and_workers(self):
        for route in ('chatgpt','api','unknown'):
            self.base['services'][PRIMARY]['environment']['CAGE_REDACTION']=route
            services=build(self.base,self.rows)['services']
            for name in ('account-hub',PRIMARY,'worker-work'):
                self.assertEqual(services[name]['environment']['CAGE_REDACTION'],route)

    def test_masking_settings_are_global_and_never_include_browser_storage(self):
        for shared in (False,True):
            self.rows[0]['sharedHome'] = shared
            self.rows[1]['shared'] = shared
            services=build(self.base,self.rows)['services']
            for name,service in services.items():
                mounts=[m for m in service['volumes'] if m.get('source')=='masking-settings']
                if name in ('account-hub',PRIMARY,'worker-work'):
                    self.assertEqual(len(mounts),1)
                    self.assertEqual(mounts[0]['target'],service['environment']['CAGE_REDACTION_HOME'])
                    self.assertEqual(mounts[0]['target'],'/var/lib/cage-masking')
                else:
                    self.assertEqual(mounts,[])

    def test_email_is_a_route_only(self):
        email='8.Work+tag@example.test'
        self.rows[1].update(id=email)
        with self.assertRaises(ValueError):validate(self.rows)
        self.rows[1]['slot']='warm-'+'1'*16
        doc=build(self.base,self.rows)
        routes=json.loads(doc['services']['account-hub']['environment'].pop('CAGE_PROFILES'))
        self.assertEqual(routes[1]['id'],email)
        self.assertEqual(routes[1]['host'],'worker-'+self.rows[1]['slot'])
        self.assertNotIn(email,json.dumps(doc))

    def test_isolated_workers(self):
        doc=build(self.base,self.rows)
        s=doc['services']
        self.assertEqual(len(s),5)
        self.assertEqual(s['account-hub']['ports'][0]['target'],8899)
        self.assertEqual([v['source'] for v in s['account-hub']['volumes']],['conversation-index', 'masking-settings'])
        a,b=s['codex-workstation'],s['worker-work']
        self.assertEqual(a['volumes'][0]['source'],'/fixture/user')
        self.assertNotIn('/fixture/',json.dumps(b))
        self.assertNotIn('/fixture/',json.dumps(s['browser-work']))
        self.assertEqual(s['browser-work']['network_mode'],'service:worker-work')
        self.assertFalse(set(a['networks']) & set(b['networks']))
        for worker in [a,b]:
            self.assertNotIn('hub-pass',json.dumps(worker))
            self.assertEqual([p['target'] for p in worker['ports']],[3001])
        self.assertNotIn('a'*64,json.dumps(b))
        self.assertNotIn('b'*64,json.dumps(a))

    def test_per_worker_recovery_config(self):
        with tempfile.TemporaryDirectory() as tmp:
            source=Path(tmp)/'recovery.json'
            source.write_text('{}')
            source.chmod(0o644)
            for shared in (False, True):
                for owner in (0, 1):
                    rows=[dict(r) for r in self.rows]
                    rows[1]['shared']=shared
                    rows[0]['sharedHome']=shared
                    rows[owner]['recovery']=str(source)
                    doc=build(self.base, rows)
                    accounts.compose(doc, 'config', '-q')
                    expected=('codex-workstation','worker-work')[owner]
                    for name, service in doc['services'].items():
                        if name != expected:
                            self.assertNotIn(str(source), json.dumps(service))
                            continue
                        mount,=[v for v in service['volumes'] if v['target']=='/etc/cage/recovery.json']
                        self.assertEqual(mount, dict(type='bind', source=str(source), target='/etc/cage/recovery.json',
                                                     read_only=True, bind={'create_host_path':False}))
                    del rows[owner]['recovery']
                    self.assertNotIn(str(source),json.dumps(build(self.base, rows)))

    def test_only_explicit_trusted_host_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            source=Path(tmp)/'recovery.json'
            source.write_text('{}')
            source.chmod(0o666)
            link=Path(tmp)/'link.json'
            link.symlink_to(source)
            for path in (None, [], '', 'relative', tmp, str(source), str(source)+'-missing'):
                with self.subTest(path=path), self.assertRaises(ValueError):
                    build(self.base,[self.rows[0],dict(self.rows[1],recovery=path)])
            source.chmod(0o644)
            for path in (str(link), str(source)):
                with self.subTest(path=path), self.assertRaises(ValueError):
                    if path==str(source):
                        self.base['services'][PRIMARY]['volumes'][1]['source']=tmp
                    build(self.base,[self.rows[0],dict(self.rows[1],recovery=path)])

    def test_shared_project_only(self):
        self.rows[1]['shared']=True
        s=build(self.base,self.rows)['services']
        self.assertEqual(s['worker-work']['volumes'][1],s['codex-workstation']['volumes'][1])
        self.assertNotEqual(s['worker-work']['volumes'][0],s['codex-workstation']['volumes'][0])
        self.assertNotEqual(s['browser-work']['volumes'],s['codex-browser']['volumes'])

    def test_skill_sharing_survives_interrupted_registry_change(self):
        self.rows[0]['sharedHome'] = True
        self.rows[1]['shared'] = True
        with tempfile.TemporaryDirectory() as tmp, patch.object(accounts, 'REGISTRY', Path(tmp) / 'accounts.json'):
            def stored_mounts():
                rows = json.loads(accounts.REGISTRY.read_text())
                return build(self.base, rows)['services']['worker-work']['volumes']

            accounts.save(self.rows)
            initial = stored_mounts()
            self.rows[1]['shared'] = False
            with patch.object(os, 'replace', side_effect=OSError('interrupted')):
                for _ in range(2):
                    with self.assertRaises(OSError):
                        accounts.save(self.rows)
                    self.assertEqual(stored_mounts(), initial)
            accounts.save(self.rows)
            self.assertNotIn('shared-skills', [v['source'] for v in stored_mounts()])
            self.rows[1]['shared'] = True
            accounts.save(self.rows)
            self.assertEqual(stored_mounts(), initial)

    def test_skill_mount_policy_across_rebuilds(self):
        from itertools import product
        for enabled, work, other in product((False, True), repeat=3):
            rows = [dict(self.rows[0], sharedHome=enabled), dict(self.rows[1], shared=work),
                    dict(id='other', name='Other', secret='c'*64, port=4003, shared=other)]
            with self.subTest(enabled=enabled, work=work, other=other):
                # Rebuilding or reordering must not reassign private stores.
                for order in (rows, [rows[0], rows[2], rows[1]], rows[:2], rows):
                    doc = build(self.base, order)
                    private = set()
                    for row in order:
                        key = row['id']
                        worker = PRIMARY if key == 'default' else 'worker-' + key
                        mounts = doc['services'][worker]['volumes']
                        paths = [v['target'] for v in mounts]
                        self.assertEqual(len(paths), len(set(paths)))
                        stores = {v['target']: v['source'] for v in mounts}
                        shared = enabled and (key == 'default' or row.get('shared'))
                        self.assertEqual(stores.get('/home/dev/.codex/skills'),
                                         'shared-skills' if shared else None)
                        if shared:
                            self.assertIn('shared-skills', doc['volumes'])
                            self.assertEqual(stores['/home/dev/.codex'], 'codex-' + key)
                            self.assertNotIn(stores['/home/dev/.codex'], private)
                            private.add(stores['/home/dev/.codex'])
                        else:
                            self.assertNotIn('shared-skills', stores.values())

    def test_opt_in_home_keeps_private_mounts_and_isolated_accounts(self):
        self.rows[0]['sharedHome']=True
        self.rows[1]['shared']=True
        self.rows.append({'id': 'solo','name': 'Solo','secret': 'c'*64,'port': 4003})
        doc=build(self.base,self.rows)
        accounts.compose(doc,'config','-q')
        services=doc['services']
        def mounts(name):
            return {v['target']:v['source'] for v in services[name]['volumes']}
        default,work,solo=map(mounts,('codex-workstation','worker-work','worker-solo'))
        self.assertEqual(default['/home/dev'],work['/home/dev'])
        self.assertNotEqual(default['/home/dev'],solo['/home/dev'])
        self.assertNotIn('/fixture/user',json.dumps(services))
        for path in ['/home/dev/.codex','/home/dev/.config/mihomo']:
            self.assertNotEqual(default[path],work[path])
            self.assertNotIn(path,solo)
        for row in [default,work]:
            self.assertEqual(row['/home/dev/projects'],row['/workspace'])
        self.assertNotIn('/home/dev/projects',solo)
        self.assertNotIn('/run/cage-original',solo)
        for key in ('codex-workstation','worker-work'):
            worker_mounts = {v['target']:v for v in services[key]['volumes']}
            alias = worker_mounts['/run/cage-original']
            self.assertTrue(alias['read_only'])
            self.assertEqual(alias['source'],worker_mounts['/home/dev/.codex']['source'])
            with patch('accounts.compose',side_effect=subprocess.CalledProcessError(1,'check')):
                with self.assertRaises(subprocess.CalledProcessError):
                    accounts.check_sharing(doc,key)
                accounts.check_sharing(doc,'worker-solo')
        self.assertNotIn('CAGE_SHARED_HOME',services['worker-solo']['environment'])
        self.assertEqual(len({mounts(k)['/config'] for k in ['codex-browser','browser-work','browser-solo']}),3)
        self.assertEqual(build(self.base,self.rows[:1])['services']['codex-workstation']['volumes'],
                         services['codex-workstation']['volumes'])
        self.rows[1]['sharedHome']=True
        with self.assertRaises(ValueError):
            build(self.base,self.rows)

    def test_delivery_check_before_each_compose_replacement(self):
        import account_update  # Load deployment helpers before patching subprocess.
        from delivery_check import RISK, UNKNOWN
        for mode in ('deploy','up','apply'):
            for state,warning in [('running',RISK),('stopped',UNKNOWN),('absent',None)]:
                with self.subTest(mode=mode,state=state), tempfile.TemporaryDirectory() as tmp:
                    events=[]
                    registry=Path(tmp)/'registry'
                    registry.write_text(json.dumps(self.rows[:1]))
                    registry.chmod(0o600)
                    def lookup(cmd, **kw):
                        if 'config' in cmd:
                            return json.dumps(self.base)
                        self.assertEqual(cmd[:2],['docker','ps'])
                        return 'abcdabcdabcd' if state=='running' or (state=='stopped' and '--all' in cmd) else ''
                    def run(cmd, **kw):
                        if 'exec' in cmd:
                            return subprocess.CompletedProcess(cmd,10 if state=='running' else 1)
                        return subprocess.CompletedProcess(cmd,0)
                    def compose(doc, *args):
                        if args[0]=='up':
                            events.append('switch')
                    with (patch.object(accounts,'ROOT',Path(tmp)), patch.object(accounts,'REGISTRY',registry),
                          patch.object(accounts,'override_files',return_value=[]),
                          patch.dict(os.environ,XDG_STATE_HOME=tmp), patch('sys.argv',['accounts',mode]),
                          patch('account_broker.start_local'), patch('account_update.Handoff') as handoff,
                          patch.object(accounts,'compose',side_effect=compose),
                          patch('subprocess.check_output',side_effect=lookup), patch('subprocess.run',side_effect=run),
                          patch('builtins.print',side_effect=lambda msg,**kw: events.append(msg))):
                        handoff.return_value.path.exists.return_value=False
                        accounts.main()
                    self.assertEqual(events,([warning] if warning else [])+['switch'])

    def test_new_profile_defaults_and_migration(self):
        with tempfile.TemporaryDirectory() as tmp:
            registry=Path(tmp)/'registry'
            registry.write_text(json.dumps(self.rows[:1]))
            registry.chmod(0o600)
            with patch.object(accounts,'REGISTRY',registry), patch.object(accounts,'compose'), \
                    patch.object(accounts,'override_files',return_value=[]), \
                    patch.object(accounts.subprocess,'check_output',return_value=json.dumps(self.base)):
                for key, flags in [('shared',[]), ('solo',['--isolated'])]:
                    with patch('sys.argv',['accounts','add',key,key,'--port',str(4400+len(flags)),*flags]):
                        accounts.main()
                entries=json.loads(registry.read_text())
                self.assertTrue(entries[1]['shared'])
                self.assertFalse(entries[2]['shared'])
                routes=json.loads(build(self.base,entries)['services'][accounts.HUB]['environment']['CAGE_PROFILES'])
                for rows in [entries,routes]:
                    self.assertEqual([r.get('defaultPermission') for r in rows],[None,'full-access','full-access'])
                with patch('sys.argv',['accounts','share','solo']):
                    accounts.main()
                updated=json.loads(registry.read_text())
                self.assertTrue(updated[2]['shared'])
                self.assertEqual(updated[2]['secret'],entries[2]['secret'])

    def test_duplicate_and_untrusted_settings(self):
        published=sorted({int(port['published']) for port in self.base['services'][PRIMARY]['ports']})
        for bad in [{'id':'default'},{'id':'../work'},{'secret':'a'*64},{'port':published[0]},
                    {'port':published[-1]},{'url':'http://example.org'},{'url':'https://user:password@example.org'}]:
            with self.subTest(bad=bad),self.assertRaises(ValueError):
                build(self.base,[self.rows[0],dict(self.rows[1],**bad)])

    def test_claim_preserves_service_names_and_volumes(self):
        slot='warm-'+'a'*16
        self.rows[0]['sharedHome']=True
        self.rows[1].update(slot=slot,shared=True)
        planned=build(self.base,[self.rows[0],dict(self.rows[1],id=slot,name=slot)])
        claimed=build(self.base,self.rows)
        for name in ['worker-'+slot,'browser-'+slot]:
            self.assertEqual(planned['services'][name],claimed['services'][name])
        self.assertEqual(planned['volumes'],claimed['volumes'])
        route=json.loads(claimed['services']['account-hub']['environment']['CAGE_PROFILES'])[1]
        self.assertEqual(route['id'],'work')
        self.assertEqual(route['host'],'worker-'+slot)
        with self.assertRaises(ValueError):
            validate([*self.rows,dict(self.rows[1],id='duplicate',port=4100,secret='c'*64)])

class CardLogin(unittest.TestCase):
    def test_card_fields(self):
        card=card_login.parse_card('owner@example.invalid----card-password----MFRGGZDFMZTWQ2LK')
        self.assertEqual(card['email'],'owner@example.invalid')
        self.assertEqual(card['password'],'card-password')
        self.assertEqual(card['secret'],'MFRGGZDFMZTWQ2LK')
        spaced=card_login.parse_card('  owner@example.invalid ----  card-password  ----  GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ ')
        self.assertEqual(spaced['password'],'card-password')

    def test_rejects_incomplete_cards(self):
        for text in ['', 'owner@example.invalid', 'owner@example.invalid----card-password',
                     'owner@example.invalid----card-password----',
                     '----card-password----MFRGGZDFMZTWQ2LK',
                     'owner@example.invalid----card-password----not-base32',
                     'owner@example.invalid----card-password----MFRGGZDFMZTWQ2LK----https://mbox.example.invalid/code',
                     'owner.example.invalid----card-password----MFRGGZDFMZTWQ2LK']:
            with self.assertRaises(ValueError):
                card_login.parse_card(text)

    def test_totp_matches_rfc6238_vector(self):
        secret='GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
        self.assertEqual(card_login.totp(secret, 59), '287082')
        self.assertEqual(card_login.totp(secret, 2000000000), '279037')

    def _sign_in(self, page_factory):
        calls=[]
        original=card_login.Browser
        card_login.Browser=lambda worker:page_factory(calls)
        card=card_login.parse_card('owner@example.invalid----card-password----MFRGGZDFMZTWQ2LK')
        try:
            with unittest.mock.patch.dict(card_login.os.environ,{'CAGE_CARD_URL':'https://auth.openai.com/oauth/authorize'}):
                card_login.sign_in('enroll-test',card)
        finally:
            card_login.Browser=original
        return calls

    def test_authenticator_code_completes_the_sign_in(self):
        def page(calls):
            state={'step':0}
            class Page:
                def start(self):calls.append('start')
                def stop(self):calls.append('stop')
                def run(self,command,*args):
                    calls.append((command,*args))
                    if command=='clicktext' and args[0]=='Continue':
                        state['step']+=1
                    return 'found' if command=='has' else ''
                def page(self):
                    if state['step']>=3:
                        return 'http://127.0.0.1:1455/auth/callback?code=abc','Signed in'
                    if state['step']==2:
                        return 'https://auth.openai.com/log-in/authenticator','Enter the authentication code from your authenticator app'
                    return 'https://auth.openai.com/log-in','Continue with email'
                def url(self):return self.page()[0]
            return Page()
        calls=self._sign_in(page)
        filled=[call for call in calls if call[0]=='fill' and call[1]=='input[name=code]']
        self.assertEqual(len(filled),1)
        self.assertRegex(filled[0][2],r'^[0-9]{6}$')
        self.assertEqual(calls[-1],'stop')

    def test_email_code_page_returns_to_the_person(self):
        def page(calls):
            state={'after_login':False}
            class Page:
                def start(self):calls.append('start')
                def stop(self):calls.append('stop')
                def run(self,command,*args):
                    calls.append((command,*args))
                    if command=='clicktext' and args[0]=='Continue' and sum(1 for c in calls if c[0]=='clicktext')==2:
                        state['after_login']=True
                    if command=='has':return 'found'
                    return ''
                def page(self):
                    if state['after_login']:
                        return 'https://auth.openai.com/email-verification','Check your inbox for a code'
                    return 'https://auth.openai.com/log-in','Continue with email'
                def url(self):return self.page()[0]
            return Page()
        with self.assertRaises(RuntimeError) as caught:
            self._sign_in(page)
        self.assertIn('邮箱验证码',str(caught.exception))
        self.assertIn('手动完成',str(caught.exception))

    def test_add_phone_page_returns_to_the_person(self):
        def page(calls):
            state={'after_login':False}
            class Page:
                def start(self):calls.append('start')
                def stop(self):calls.append('stop')
                def run(self,command,*args):
                    calls.append((command,*args))
                    if command=='clicktext' and args[0]=='Continue' and sum(1 for c in calls if c[0]=='clicktext')==2:
                        state['after_login']=True
                    return 'missing' if command=='has' else ''
                def page(self):
                    if state['after_login']:
                        return 'https://auth.openai.com/add-phone','Phone number required'
                    return 'https://auth.openai.com/log-in','Continue with email'
                def url(self):return self.page()[0]
            return Page()
        with self.assertRaises(RuntimeError) as caught:
            self._sign_in(page)
        self.assertIn('手机号',str(caught.exception))
        self.assertIn('手动完成',str(caught.exception))


if __name__=='__main__':
    unittest.main()
