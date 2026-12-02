"""An in-process-test SSH peer with synthetic jobs and a controllable lost acknowledgement."""
import base64
import json
import sys
import threading
import time
from pathlib import Path

directory = Path(sys.argv[1])
output_lock = threading.Lock()
state_lock = threading.Lock()
agent = {'id': 'consumer', 'name': '消费日报', 'machine': 'daily', 'unit': 'fixture.service',
         'state': 'ok', 'headline': 'fixture', 'detail': '', 'connection': 'connected',
         'reachable': True, 'canRestart': True, 'automations': []}


def emit(frame):
    with output_lock:
        print(json.dumps(frame), flush=True)


def job(job_id, state='ok'):
    return {'id': job_id, 'agentId': 'consumer', 'action': 'generate', 'title': job_id,
            'source': '操作台', 'state': state, 'createdAt': '2026-11-18T00:00:00Z'}


def reply(frame):
    route = frame['route']
    status = 200
    if route == '/overview':
        body = {'version': 1, 'demo': False, 'observedAt': 'now', 'stats': {}, 'server': {}, 'agents': [agent]}
    elif route == '/web-projects':
        body = {'version': 1, 'observedAt': 'now', 'projects': []}
    elif route.endswith('/admin/actions'):
        body = {'items': [{'name': 'generate', 'label': '生成', 'preview': True, 'requiresConfirmation': True, 'schema': {}}]}
    elif frame['method'] == 'POST':
        with state_lock, (directory / 'submissions').open('a') as log:
            print(frame['requestId'], file=log)
        status, body = 503, {'error': 'acknowledgement_lost'}
    elif route.endswith('/jobs/slow/result'):
        (directory / 'reading').touch()
        for _ in range(800):
            if (directory / 'release').exists():
                break
            time.sleep(.01)
        body = {'text': 'old result'}
    elif route.endswith('/result'):
        body = {'text': 'result ' + route.split('/')[-2]}
    elif '/admin/jobs/' in route:
        body = job(route.split('/')[-1], 'run')
    elif '/logs?' in route:
        body = {'redacted': True, 'text': 'event'}
    elif route.endswith('runs') or route.endswith('audit'):
        body = {'items': []}
    else:
        body = {}
    encoded = base64.b64encode(json.dumps(body).encode()).decode()
    emit({'version': 1, 'id': frame['id'], 'status': status, 'body': encoded})


emit({'version': 1, 'kind': 'ready'})
for line in sys.stdin:
    threading.Thread(target=reply, args=(json.loads(line),), daemon=True).start()
