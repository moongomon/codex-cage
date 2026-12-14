import contextlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from account_broker import Broker, allocate, choose_port


class Fixture:
    def __init__(self):
        self.rows=[dict(id='default',name='Default',port=3001)]
        self.authorized=False
        self.created=[]
        self.cancelled=[]
    def operation(self):return contextlib.nullcontext()
    def entries(self):return self.rows
    def create(self,entry):self.created.append(entry['id'])
    def login(self,entry):return 'https://auth.openai.com/login'
    def signed_in(self,entry):return self.authorized
    def browser(self,entry):return 'https://localhost:'+str(entry['port'])
    def publish(self,entry):self.rows.append(entry)
    def cancel(self,entry):self.cancelled.append(entry['id'])


class TestEnrollment(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.driver=Fixture()
        self.clock=10
        self.path=Path(self.temp.name)/'pending.json'
        self.b=Broker(self.driver,self.path,(3002,3030),clock=lambda:self.clock)
        self.enterContext(patch('account_broker.socket.socket'))
        self.data=dict(name='工作',id='work',shared=True,port=None)

    def test_increment_skip_and_manual(self):
        self.assertEqual(choose_port(None,{3001,3003},(3002,3010),lambda p:p!=3004),3005)
        self.assertEqual(choose_port(None,{3004},(3002,3004),lambda p:True),3002)
        self.assertEqual(choose_port(3008,set(),(3002,3010),lambda p:True),3008)
        for n in (True,22,3004,65536,'3005'):
            with self.assertRaises(ValueError):choose_port(n,{3004},(3002,3010))
        with self.assertRaises(ValueError):choose_port(3003,set(),(3002,3010),lambda p:False)

    def test_reject_duplicate_invalid_and_unsupported(self):
        for row in [dict(id='default'),dict(id='../foo'),dict(name='  '),dict(shared='true'),dict(image='foo'),dict(name='Default')]:
            with self.assertRaises(ValueError):
                allocate(dict(self.data,**row),self.driver.rows,(3002,3020))

    def test_signup_is_pending_until_verified(self):
        self.b.action('start',self.data)
        self.b.step()
        status=self.b.status()
        self.assertEqual(status['job']['phase'],'waiting')
        self.assertNotIn('secret',json.dumps(status))
        self.assertNotIn('auth.openai.com',self.path.read_text())
        self.assertEqual(len(self.driver.rows),1)
        with self.assertRaises(ValueError):self.b.action('start',self.data)
        self.driver.authorized=True
        self.b.step()
        self.b.step()
        self.assertEqual(len(self.driver.rows),2)
        self.assertEqual(self.b.status()['job']['phase'],'done')
        self.assertNotIn('url',self.b.status()['job'])
        self.assertEqual(self.b.status()['nextPort'],3003)

    def test_cancel_timeout_and_stale_actions(self):
        self.b.action('start',self.data)
        with self.assertRaises(ValueError):self.b.action('cancel',{'jobId':'stale'})
        self.b.action('cancel',self.b.status()['job'])
        self.b.step()
        self.assertFalse(self.driver.created)
        self.b.action('start',self.data)
        self.b.step()
        self.clock+=1000
        self.b.step()
        self.assertEqual(self.driver.cancelled,['work','work'])
        self.assertEqual(len(self.driver.rows),1)

    def test_retry_uses_same_pending_record(self):
        self.b.action('start',self.data)
        with patch.object(self.driver,'create',side_effect=RuntimeError('fixture')):
            self.b.step()
        failed=self.b.status()['job']
        self.assertEqual(failed['phase'],'failed')
        self.b.action('retry',failed)
        self.b.step()
        self.assertEqual(self.b.status()['job']['jobId'],failed['jobId'])
        self.assertEqual(self.b.status()['job']['phase'],'waiting')

    def warm(self):
        self.driver.prepare=self.driver.create
        self.driver.claimed=[]
        self.driver.claim=lambda e:self.driver.claimed.append(e['slot'])
        self.driver.healthy=lambda e:True
        self.b.step()
        self.assertTrue(self.b.status()['standbyReady'])
        return self.b.standby

    def test_standby_claim_and_refill(self):
        original=self.warm()
        self.b.step()
        self.assertEqual(len(self.driver.created),1)
        self.assertEqual(len(self.driver.rows),1)
        self.assertIsNone(self.b.status()['job'])
        self.assertNotIn(original['secret'],json.dumps(self.b.status()))
        self.b.action('start',self.data)
        self.assertIsNone(self.b.standby)
        self.b.step()
        self.assertEqual(self.driver.created,[original['id']])
        self.assertEqual(self.driver.claimed,[original['slot']])
        self.assertEqual(self.b.status()['job']['phase'],'waiting')
        self.driver.authorized=True
        self.b.step()
        self.driver.authorized=False
        self.b.step()
        self.assertEqual(self.driver.rows[-1]['id'],'work')
        self.assertEqual(self.driver.rows[-1]['secret'],original['secret'])
        self.assertNotEqual(self.b.standby['secret'],original['secret'])
        self.assertNotEqual(self.b.standby['port'],original['port'])

    def test_restart_and_interrupted_claim(self):
        old=self.warm()
        self.b=Broker(self.driver,self.path,(3002,3030),clock=lambda:self.clock)
        self.b.step()
        self.assertEqual(self.b.standby,old)
        self.b.action('start',self.data)
        self.b.standby_path.write_text(json.dumps(old))
        self.b=Broker(self.driver,self.path,(3002,3030),clock=lambda:self.clock)
        self.assertIsNone(self.b.standby)
        self.b.step()
        self.clock+=1000
        self.b.step()
        self.b.step()
        self.assertNotEqual(self.b.standby['slot'],old['slot'])
        self.assertEqual(self.driver.cancelled,['work'])

    def test_custom_port_and_isolation_keep_reservation(self):
        old=self.warm()
        for opts in [dict(shared=False),dict(port=3020)]:
            self.b.action('start',dict(self.data,**opts))
            self.b.step()
            self.assertNotEqual(self.b.job['entry']['port'],old['port'])
            self.assertNotIn('slot',self.b.job['entry'])
            self.b.action('cancel',self.b.status()['job'])
            self.b.step()
            self.assertEqual(self.b.standby,old)

    def test_stale_login_is_not_reused(self):
        self.warm()
        self.driver.authorized=True
        self.b.action('start',self.data)
        self.b.step()
        self.assertEqual(self.b.job['phase'],'failed')
        self.assertEqual(len(self.driver.rows),1)
        self.b.action('cancel',self.b.status()['job'])
        self.b.step()
        self.driver.authorized=False
        self.b.step()
        self.assertTrue(self.b.status()['standbyReady'])

    def test_dead_reservation_repaired_before_claim(self):
        old=self.warm()
        self.driver.healthy=lambda e:False
        self.b.action('start',self.data)
        self.b.step()
        self.assertEqual(len(self.driver.created),2)
        self.assertEqual(self.driver.claimed,[old['slot']])

    def test_explicit_isolated_port_releases_standby_first(self):
        old=self.warm()
        self.b.action('start',dict(self.data,shared=False,port=old['port']))
        self.b.step()
        self.assertEqual(self.driver.cancelled,[old['id']])
        self.assertNotIn('slot',self.b.job['entry'])
        self.assertEqual(self.b.job['phase'],'waiting')

    def seed_eight_accounts(self):
        self.driver.rows.extend(dict(id=f'user{i}',name=f'User {i}',port=3000+i)
                                for i in range(2,9))

    def test_ninth_account_and_standby_refill(self):
        self.seed_eight_accounts()
        standby=self.warm()
        self.assertEqual(standby['port'],3009)
        self.b.action('start',self.data)
        self.b.step()
        self.assertEqual(self.b.status()['job']['phase'],'waiting')
        self.assertEqual(len(self.driver.rows),8)
        self.driver.authorized=True
        self.b.step()
        self.assertEqual(len(self.driver.rows),9)
        self.assertEqual(self.driver.rows[-1]['slot'],standby['slot'])
        self.driver.authorized=False
        self.b.step()
        self.assertTrue(self.b.status()['standbyReady'])
        self.assertEqual(self.b.status()['nextPort'],3010)

    def test_custom_port_after_eight_accounts_keeps_standby(self):
        self.seed_eight_accounts()
        old=self.warm()
        self.b.action('start',dict(self.data,port=3017))
        self.b.step()
        self.assertEqual(self.driver.cancelled,[])
        self.assertEqual(self.b.standby,old)
        self.assertEqual(self.b.status()['job']['port'],3017)

    def test_enrollment_uses_available_ports_not_account_count(self):
        self.seed_eight_accounts()
        self.b.limits=(3002,3009)
        self.b.action('start',dict(self.data,shared=False))
        self.driver.authorized=True
        self.b.step()
        self.assertEqual(self.driver.rows[-1]['port'],3009)
        self.assertIsNone(self.b.status()['nextPort'])
        with self.assertRaisesRegex(ValueError,'没有可用的浏览器端口'):
            self.b.action('start',dict(self.data,name='Next',id='next'))

    def test_start_during_warmup_joins_the_same_creation(self):
        def prepare(entry):
            self.driver.create(entry)
            self.assertFalse(self.b.status()['standbyReady'])
            self.b.action('start',self.data)
        self.driver.prepare=prepare
        self.driver.healthy=lambda e:True
        self.driver.claim=lambda e:None
        self.b.step()
        self.b.step()
        self.assertEqual(self.driver.created,[self.b.job['entry']['slot']])
        self.assertEqual(self.b.job['phase'],'waiting')
        self.assertIsNone(self.b.standby)
