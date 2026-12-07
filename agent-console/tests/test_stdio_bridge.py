import base64
import importlib.util
import io
import json
import threading
import time
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('bridge', Path(__file__).parents[1] / 'server/stdio_bridge.py')
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


def packet(**changes):
    return {'version': 1, 'id': 'request_0000000001', 'method': 'GET', 'route': '/overview', **changes}


class Response(io.BytesIO):
    code = 200


class BridgeTests(unittest.TestCase):
    def test_web_projects_are_read_only(self):
        bridge.validate(packet(route='/web-projects'))
        for method in ['POST', 'PUT', 'DELETE']:
            with self.assertRaises(bridge.Rejected):
                bridge.validate(packet(route='/web-projects', method=method, requestId='request_0000000002'))

    def test_arbitrary_routes_headers_and_methods_never_reach_gateway(self):
        for change in [
            {'route': 'http://example.test/overview'}, {'route': '//example.test/overview'},
            {'route': '/agents/consumer/admin/redact'}, {'route': '/agents/other/restart'},
            {'route': '/agents/consumer/admin/../config'}, {'route': '/overview%0a'},
            {'route': '/overview#fragment'}, {'route': '/overview\r\nHost: other'},
            {'route': '/overview?target=http://other'}, {'route': '/overview?limit=1&limit=2'},
            {'method': 'DELETE'}, {'method': 'POST', 'route': '/overview'},
            {'headers': {'Authorization': 'attacker'}}, {'version': True},
            {'body': base64.b64encode(b'GET body').decode()}, {'body': '!not-base64'},
            {'contentType': 'application/json\r\nX: value'}
        ]:
            with self.subTest(change=change), self.assertRaises(bridge.Rejected):
                bridge.validate(packet(**change))

    def test_write_request_keeps_business_request_id_and_raw_multipart(self):
        body = b'--boundary\r\nfile bytes\x00\xff\r\n--boundary--'
        p = packet(method='POST', route='/agents/contract/admin/actions/review', requestId='business_0000000001', contentType='multipart/form-data; boundary=boundary', body=base64.b64encode(body).decode())
        class Opener:
            def open(self, request, timeout):
                self.request = request
                return Response(b'{"jobId":"original"}')
        opener = Opener()
        result = bridge.forward(p, 'not-exported-secret', opener)
        self.assertEqual(opener.request.full_url, 'http://127.0.0.1:8790' + p['route'])
        self.assertEqual(opener.request.data, body)
        self.assertEqual(opener.request.get_header('X-request-id'), p['requestId'])
        self.assertEqual(opener.request.get_header('Authorization'), 'Bearer not-exported-secret')
        self.assertNotIn('not-exported-secret', json.dumps(result))
        with self.assertRaises(bridge.Rejected):
            bridge.validate({k: v for k, v in p.items() if k != 'requestId'})

    def test_gateway_http_errors_and_size_limits_are_preserved(self):
        class Opener:
            def open(self, request, timeout):
                raise urllib.error.HTTPError(request.full_url, 409, 'conflict', {}, io.BytesIO(b'{"error":"request_conflict"}'))
        response = bridge.forward(packet(), 'secret', Opener())
        self.assertEqual(response['status'], 409)
        self.assertIn(b'request_conflict', base64.b64decode(response['body']))
        class Oversize:
            def open(self, *args, **kwargs):
                return Response(b'x' * 65)
        with patch.object(bridge, 'MAX_RESPONSE', 64):
            self.assertEqual(bridge.forward(packet(), 'secret', Oversize())['status'], 502)

    def test_out_of_order_frames_are_individually_correlated_and_errors_redacted(self):
        def forward(p, token):
            if p['id'].endswith('1'):
                time.sleep(.05)
                raise RuntimeError('SECRET ' + token)
            return bridge.error_response(p['id'], 200, 'synthetic')
        source = io.BytesIO(b'\n'.join(json.dumps(packet(id='request_000000000' + str(i))).encode() for i in [1, 2]) + b'\n')
        sink = io.BytesIO()
        with patch.object(bridge, 'forward', forward):
            bridge.serve('private-token', source, sink)
        rows = [json.loads(line) for line in sink.getvalue().splitlines()]
        self.assertEqual(rows[0], {'kind': 'ready', 'version': 1})
        self.assertEqual(rows[1]['id'], 'request_0000000002')
        self.assertEqual(rows[2]['status'], 503)
        self.assertNotIn(b'private-token', sink.getvalue())
        self.assertNotIn(b'SECRET', sink.getvalue())

    def test_duplicate_inflight_id_closes_without_duplicate_execution(self):
        calls = []
        def forward(p, token):
            calls.append(p['id']); time.sleep(.05)
            return bridge.error_response(p['id'], 200, 'ok')
        line = json.dumps(packet()).encode() + b'\n'
        with patch.object(bridge, 'forward', forward):
            bridge.serve('secret', io.BytesIO(line * 2), io.BytesIO())
        self.assertEqual(len(calls), 1)

    def test_oversize_incomplete_frame_never_executes(self):
        with patch.object(bridge, 'MAX_FRAME', 10), patch.object(bridge, 'forward') as forward:
            bridge.serve('secret', io.BytesIO(b'x' * 11), io.BytesIO())
            forward.assert_not_called()


if __name__ == '__main__':
    unittest.main()
