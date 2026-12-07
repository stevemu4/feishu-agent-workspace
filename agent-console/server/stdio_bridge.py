#!/usr/bin/env python3
"""Fixed JumpServer SSH command bridge. No shell, remote URLs, or token output."""
import base64
import binascii
import concurrent.futures
import json
import os
import pwd
import re
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

MAX_BODY = 22 * 1024 * 1024
MAX_FRAME = 31 * 1024 * 1024
MAX_RESPONSE = 4 * 1024 * 1024
IDS = r'(consumer|project|contract|meeting)'
UUID = re.compile(r'^[A-Za-z0-9_-]{16,80}$')
GET = re.compile(r'^/(overview|web-projects|audit|runs|restart-jobs/[\w-]+|agents/' + IDS + r'(/logs|/admin/(status|automations|runs|actions|config|resources|jobs/[\w-]+(/result)?))?)$')
POST = re.compile(r'^/agents/' + IDS + r'/(restart|admin/actions/[a-z][a-z0-9-]*)$')
PUT = re.compile(r'^/agents/' + IDS + r'/admin/config$')


class Rejected(Exception):
    pass


def validate(packet):
    if not isinstance(packet, dict) or set(packet) - {'version', 'id', 'method', 'route', 'requestId', 'contentType', 'body'}:
        raise Rejected('invalid_frame')
    if type(packet.get('version')) is not int or packet['version'] != 1:
        raise Rejected('protocol_version')
    request_id = packet.get('id')
    if not isinstance(request_id, str) or not UUID.fullmatch(request_id):
        raise Rejected('invalid_id')
    method, route = packet.get('method'), packet.get('route')
    if not isinstance(route, str) or len(route) > 1024 or any(ord(c) < 32 for c in route) or '%' in route or '#' in route:
        raise Rejected('invalid_route')
    url = urllib.parse.urlsplit(route)
    rule = {'GET': GET, 'POST': POST, 'PUT': PUT}.get(method) if isinstance(method, str) else None
    if url.scheme or url.netloc or not rule or not rule.fullmatch(url.path):
        raise Rejected('route_not_allowed')
    try:
        query = urllib.parse.parse_qs(url.query, keep_blank_values=True, strict_parsing=True) if url.query else {}
    except ValueError:
        raise Rejected('invalid_query')
    for key, values in query.items():
        if len(values) != 1:
            raise Rejected('duplicate_query')
        value = values[0]
        if key in {'limit', 'lines'} and re.fullmatch(r'[0-9]{1,3}', value):
            continue
        if key == 'level' and value in {'all', 'warn', 'error'}:
            continue
        if key == 'since' and re.fullmatch(r'\d{4}-\d{2}-\d{2}T[\d:.]+Z', value):
            continue
        raise Rejected('query_not_allowed')
    if method != 'GET' and (not isinstance(packet.get('requestId'), str) or not UUID.fullmatch(packet['requestId'])):
        raise Rejected('request_id_required')
    content_type = packet.get('contentType', 'application/json')
    if not isinstance(content_type, str) or not re.fullmatch(r'application/json|multipart/form-data; boundary=[A-Za-z0-9-]{1,100}', content_type):
        raise Rejected('invalid_content_type')
    body = packet.get('body', '')
    if not isinstance(body, str) or len(body) > ((MAX_BODY + 2) // 3) * 4:
        raise Rejected('body_too_large')
    try:
        decoded = base64.b64decode(body, validate=True)
    except (ValueError, binascii.Error):
        raise Rejected('invalid_body')
    if len(decoded) > MAX_BODY or (method == 'GET' and decoded):
        raise Rejected('invalid_body')
    return method, route, content_type, decoded


def error_response(request_id, status, code):
    raw = json.dumps({'error': code}).encode()
    return {'version': 1, 'id': request_id, 'status': status, 'body': base64.b64encode(raw).decode()}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def forward(packet, token, opener=None):
    method, route, content_type, body = validate(packet)
    headers = {'Authorization': 'Bearer ' + token, 'Content-Type': content_type}
    if method != 'GET':
        headers['X-Request-ID'] = packet['requestId']
    req = urllib.request.Request('http://127.0.0.1:8790' + route, data=body if method != 'GET' else None, headers=headers, method=method)
    opener = opener or urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    try:
        response = opener.open(req, timeout=35)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        raw = response.read(MAX_RESPONSE + 1)
        if len(raw) > MAX_RESPONSE:
            return error_response(packet['id'], 502, 'response_too_large')
        return {'version': 1, 'id': packet['id'], 'status': response.code, 'body': base64.b64encode(raw).decode()}


def serve(token, source, sink):
    write_lock = threading.Lock()
    slots = threading.BoundedSemaphore(4)
    active = set()
    active_lock = threading.Lock()

    def emit(value):
        with write_lock:
            sink.write(json.dumps(value, separators=(',', ':')).encode() + b'\n')
            sink.flush()

    def work(packet):
        try:
            try:
                result = forward(packet, token)
            except Rejected as error:
                result = error_response(packet['id'], 400, str(error))
            except Exception:
                # Never expose SDK errors, tokens, URLs, payloads or exception bodies.
                result = error_response(packet['id'], 503, 'gateway_unavailable')
            emit(result)
        finally:
            with active_lock:
                active.discard(packet['id'])
            slots.release()

    emit({'kind': 'ready', 'version': 1})
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
        while True:
            line = source.readline(MAX_FRAME + 1)
            if not line:
                break
            if len(line) > MAX_FRAME or not line.endswith(b'\n'):
                break
            packet = None
            try:
                packet = json.loads(line)
                validate(packet)
            except (Rejected, ValueError, TypeError, RecursionError) as error:
                request_id = packet.get('id') if isinstance(packet, dict) else None
                if isinstance(request_id, str) and UUID.fullmatch(request_id):
                    emit(error_response(request_id, 400, str(error) if isinstance(error, Rejected) else 'invalid_frame'))
                    continue
                break
            with active_lock:
                if packet['id'] in active:
                    # Ambiguous duplicate transport IDs close the channel; never execute twice.
                    break
                active.add(packet['id'])
            if not slots.acquire(blocking=False):
                with active_lock:
                    active.remove(packet['id'])
                emit(error_response(packet['id'], 429, 'bridge_busy'))
                continue
            executor.submit(work, packet)


def main():
    if len(sys.argv) != 1 or os.geteuid() != 0:
        raise RuntimeError('bridge_requires_existing_admin_session')
    token = Path('/etc/agent-console/mac-gateway-token').read_text().strip()
    if len(token) < 32:
        raise RuntimeError('bridge_not_configured')
    account = pwd.getpwnam('agent-console')
    os.setgroups([])
    os.setgid(account.pw_gid)
    os.setuid(account.pw_uid)
    os.chdir('/')
    os.environ.clear()
    serve(token, sys.stdin.buffer, sys.stdout.buffer)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        sys.stderr.write('agent_console_bridge_unavailable\n')
        sys.exit(1)
