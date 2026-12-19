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

    def test_email_default_survives_failed_publication_and_restart(self):
        self.b.action('start',dict(self.data,id=''))
        self.b.process()
        slot=self.b.job['entry']['slot']
        self.driver.authorized='8.Work+test@example.test'
        with patch.object(self.driver,'publish',side_effect=RuntimeError('offline')):
            self.b.process()
        self.assertEqual(self.b.job['phase'],'publishing')
        self.driver.authorized='different@example.test'
        reopened=Broker(self.driver,self.path,(3002,3030),clock=lambda:self.clock)
        reopened.process()
        self.assertEqual(reopened.status()['job']['id'],'8.Work+test@example.test')
        self.assertEqual(self.driver.rows[-1]['slot'],slot)
        self.assertEqual(self.driver.rows[-1]['defaultPermission'],'full-access')
        self.assertNotIn('defaultPermission',self.driver.rows[0])

    def test_email_selection_rules(self):
        for index,(custom,identity,expected) in enumerate([
                ('manual','a@example.test','manual'),('',True,None),('','invalid/path@example.test',None),
                ('','Used@example.test',None),('','new@example.test','new@example.test')]):
            with self.subTest(index=index):
                driver=Fixture()
                driver.rows.append(dict(id='used@example.test',name='other',port=3011))
                b=Broker(driver,self.path.with_name(f'mail{index}.json'),(3002,3030),clock=lambda:self.clock)
                b.action('start',dict(self.data,id=custom))
                original=b.job['entry']['id']
                b.process()
                driver.authorized=identity
                b.process()
                self.assertEqual(driver.rows[-1]['id'],expected or original)
                self.assertEqual(b.job['phase'],'done')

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

    def test_enrollment_state_graph(self):
        # Shortest prefix per (phase, queued, has_link). Never sleep for TTL.
        actions=('block','tick','cancel','expire','restart','authorize')
        start=('creating',False,False)
        paths={start:()}
        frontier=[start]
        edges=0
        for source in frontier:
            for action in actions:
                trace=paths[source]+(action,)
                with self.subTest(trace=trace):
                    driver=Fixture()
                    now=0
                    path=self.path.with_name(f'walk-{edges}.json')
                    def open_broker():
                        return Broker(driver,path,(3002,3030),clock=lambda:now)
                    broker=open_broker()
                    broker.action('start',self.data)
                    job=broker.status()['job']
                    phase,pending,linked=start
                    for event in trace:
                        terminal=phase in ('done','cancelled')
                        if event=='restart':
                            broker=open_broker()
                            pending=linked=False
                        elif event=='cancel':
                            if terminal:
                                with self.assertRaises(ValueError):
                                    broker.action('cancel',job)
                            else:
                                broker.action('cancel',job)
                                phase,pending,linked='cancelling',False,False
                        elif event=='block':
                            with patch.object(driver,'operation',side_effect=BlockingIOError):
                                broker.step()
                            pending=not terminal
                        else:
                            if event=='expire':now=job['expires']
                            driver.authorized=event=='authorize'
                            broker.step()
                            if not terminal:
                                if phase=='cancelling' or event=='expire':phase='cancelled'
                                elif event=='authorize':phase='done'
                                else:phase='waiting'
                                pending,linked=False,phase=='waiting'
                        result=broker.status()['job']
                        self.assertEqual((result['phase'],result.get('operationPending',False),'url' in result),
                                         (phase,pending,linked))
                        self.assertEqual(result['expires'],job['expires'])
                        self.assertEqual(len(driver.rows),1+int(phase=='done'))
                        self.assertLessEqual(len(driver.created),1)
                    dest=(phase,pending,linked)
                    if dest not in paths:
                        paths[dest]=trace
                        frontier.append(dest)
                    edges+=1
        self.assertEqual(len(paths),10)
        self.assertEqual(edges,60)

    def test_operation_contention_is_ephemeral_and_does_not_extend_ttl(self):
        self.warm()
        self.b.action('start',self.data)
        initial=self.b.status()['job']
        with patch.object(self.driver,'operation',side_effect=BlockingIOError):
            for i in range(30):
                self.clock+=5
                self.b.step()
                self.assertEqual(self.b.status()['job'],dict(initial,operationPending=True))
        self.assertEqual(self.driver.claimed,[])
        self.assertNotIn('operationPending',self.path.read_text())
        self.assertNotIn('operationPending',Broker(self.driver,self.path,(3002,3030),clock=lambda:self.clock).status()['job'])
        self.b.step()
        current=self.b.status()['job']
        self.assertEqual(current['phase'],'waiting')
        self.assertEqual(current['jobId'],initial['jobId'])
        self.assertNotIn('operationPending',current)
        self.assertEqual(len(self.driver.claimed),1)
        with patch.object(self.driver,'operation',side_effect=BlockingIOError):
            self.b.step()
            self.assertEqual(self.b.status()['job'],dict(current,operationPending=True))
            self.clock=current['expires']
            self.b.step()
            expired=self.b.status()['job']
            self.assertEqual(expired['phase'],'cancelling')
            self.assertNotIn('url',expired)
        self.b.step()
        self.assertEqual(self.b.status()['job']['phase'],'cancelled')
        self.assertNotIn('operationPending',self.b.status()['job'])

    def test_cancel_during_lock_acquisition_never_starts_worker(self):
        self.b.action('start',self.data)
        @contextlib.contextmanager
        def concurrent_cancel():
            self.b.action('cancel',self.b.status()['job'])
            yield
        with patch.object(self.driver,'operation',concurrent_cancel):
            self.b.step()
        self.b.step()
        self.assertEqual(self.driver.created,[])
        self.assertEqual(self.driver.cancelled,['work'])

    def test_nonblocking_io_after_lock_is_not_contention(self):
        self.b.action('start',self.data)
        with patch.object(self.driver,'create',side_effect=BlockingIOError):
            self.b.step()
        self.assertNotIn('operationPending',self.b.status()['job'])
        self.b.step()
        self.assertEqual(self.b.status()['job']['phase'],'waiting')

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
