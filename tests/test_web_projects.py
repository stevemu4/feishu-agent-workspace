import importlib.util
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('web_projects', Path(__file__).parents[1] / 'server/web_projects.py')
web = importlib.util.module_from_spec(spec)
spec.loader.exec_module(web)
NOW = '2026-11-17T08:00:00+00:00'


class WebsiteTests(unittest.TestCase):
    def test_sqlite_only_reads_usage_and_strips_account_and_content(self):
        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory) / 'db.sqlite')
            db = sqlite3.connect(path)
            db.execute('CREATE TABLE account_records(key TEXT PRIMARY KEY,value TEXT,expires_at INTEGER)')
            row = dict(at=1794900000000, tool='copydesk', outcome='response', durationMs=400,
                       accountName='PRIVATE_NAME', accountId='PRIVATE_ID', prompt='PRIVATE_BODY', model='TOKEN')
            db.execute('INSERT INTO account_records VALUES(?,?,NULL)', ('usage/2026-11-17/one', json.dumps(row)))
            db.execute('INSERT INTO account_records VALUES(?,?,NULL)', ('users/private', 'PRIVATE_PASSWORD'))
            db.execute('INSERT INTO account_records VALUES(?,?,NULL)', ('usage/2026-10-01/old', json.dumps(row)))
            db.commit(); db.close()
            before = Path(path).read_bytes()
            result = web.workshop_usage(path, NOW)
            self.assertEqual(len(result), 1)
            self.assertEqual(result[0]['state'], 'response')
            self.assertNotIn('PRIVATE', json.dumps(result))
            self.assertNotIn('TOKEN', json.dumps(result))
            self.assertEqual(before, Path(path).read_bytes())

    def test_journal_never_returns_raw_messages_or_secrets(self):
        rows = [dict(MESSAGE='secret password https://private'),
                dict(MESSAGE=json.dumps(dict(event='workshop_listening', key='SECRET')), __REALTIME_TIMESTAMP='1794900000000000'),
                dict(MESSAGE=json.dumps(dict(event='unexpected', prompt='SECRET')))]
        result = web.workshop_events('\n'.join(map(json.dumps, rows)))
        self.assertEqual(len(result), 1)
        self.assertNotIn('SECRET', json.dumps(result))
        self.assertNotIn('private', json.dumps(result))

    def test_auspex_whitelists_metadata_and_keeps_partial_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            token = Path(directory) / 'token'; token.write_text('x' * 40)
            def fetch(url, auth=None):
                if url.endswith('/ping'): return dict(ok=True, service='auspex')
                self.assertEqual(auth, 'x' * 40)
                row = dict(date='2026-11-17', state='partial', finishedAt=NOW, failures=3, secret='PRIVATE')
                return dict(collection=row, history=[row], backup=dict(at=NOW,state='ok'), xhs=dict(at=NOW,state='received'), xhsCheck=dict(at=NOW,state='checked'), credentials='PRIVATE')
            p = web.auspex_snapshot(NOW, fetch, token)
            self.assertEqual(p['state'], 'warn')
            self.assertEqual(len(p['tasks']), 1)
            self.assertEqual([x['state'] for x in p['events'] if x['id'] in ('xhs', 'xhsCheck')], ['received', 'checked'])
            self.assertEqual(p['tasks'][0]['state'], 'partial')
            self.assertNotIn('PRIVATE', json.dumps(p))
            self.assertNotIn('x' * 40, json.dumps(p))

    def test_unreadable_is_not_reported_as_empty_healthy(self):
        p = web.auspex_snapshot(NOW, lambda *args: {'ok': True, 'service': 'auspex'}, '/missing/token')
        self.assertEqual(p['state'], 'warn')
        self.assertTrue(any('无法读取' in row['value'] for row in p['checks']))
        p = web.workshop_snapshot(NOW, '/missing/db', lambda *a, **k: 'ActiveState=active\nMainPID=1\nNRestarts=0')
        self.assertEqual(p['state'], 'warn')

    def test_stale_successful_backup_still_warns(self):
        with tempfile.TemporaryDirectory() as directory:
            token = Path(directory) / 'token'; token.write_text('x' * 40)
            def fetch(url, auth=None):
                return dict(ok=True,service='auspex') if url.endswith('/ping') else dict(history=[],collection={'state':'done'},backup={'state':'ok','at':'2026-11-01T00:00:00Z'})
            self.assertEqual(web.auspex_snapshot(NOW, fetch, token)['state'], 'warn')


if __name__ == '__main__':
    unittest.main()
