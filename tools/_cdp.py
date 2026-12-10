"""极简 CDP 客户端：抓 /json/list → 连 WebSocket → Runtime.evaluate。

只为本机自检/压测服务，不参与产品逻辑。
"""
import base64
import hashlib
import json
import os
import socket
import struct
import time
import urllib.parse
import urllib.request


class Conn:
    def __init__(self, host, port, ws_url):
        self.host, self.port = host, port
        self.sock = socket.create_connection((host, port), timeout=15)
        key = base64.b64encode(os.urandom(16)).decode()
        path = urllib.parse.urlparse(ws_url).path
        req = ('GET %s HTTP/1.1\r\nHost: %s:%d\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
               'Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n' % (path, host, port, key))
        self.sock.sendall(req.encode())
        buf = b''
        while b'\r\n\r\n' not in buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise RuntimeError('ws handshake failed')
            buf += chunk
        self.buf = buf.split(b'\r\n\r\n', 1)[1]
        self.mid = 0

    def _recv(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise RuntimeError('ws closed')
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def _send_frame(self, payload):
        data = payload.encode()
        head = bytearray([0x81])
        n = len(data)
        if n < 126:
            head.append(0x80 | n)
        elif n < 65536:
            head.append(0x80 | 126)
            head += struct.pack('>H', n)
        else:
            head.append(0x80 | 127)
            head += struct.pack('>Q', n)
        mask = os.urandom(4)
        head += mask
        self.sock.sendall(bytes(head) + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def _read_frame(self):
        b1, b2 = self._recv(2)
        ln = b2 & 0x7F
        if ln == 126:
            ln = struct.unpack('>H', self._recv(2))[0]
        elif ln == 127:
            ln = struct.unpack('>Q', self._recv(8))[0]
        payload = self._recv(ln) if ln else b''
        return payload.decode('utf-8', 'replace')

    def call(self, method, params, timeout=90):
        self.mid += 1
        mid = self.mid
        self._send_frame(json.dumps({'id': mid, 'method': method, 'params': params}))
        end = time.time() + timeout
        while time.time() < end:
            msg = json.loads(self._read_frame())
            if msg.get('id') == mid:
                return msg
        raise TimeoutError(method)

    def eval(self, expr, timeout=90):
        r = self.call('Runtime.evaluate', {
            'expression': expr, 'returnByValue': True, 'awaitPromise': True,
        }, timeout)
        res = r.get('result', {})
        if 'exceptionDetails' in res:
            return {'__err': str(res['exceptionDetails'].get('exception', {}).get('description')
                                 or res['exceptionDetails'].get('text'))}
        return res.get('result', {}).get('value')

    def close(self):
        try:
            self.sock.close()
        except Exception:  # noqa: BLE001
            pass


def connect(port, match, host='127.0.0.1', timeout=30):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        try:
            with urllib.request.urlopen('http://%s:%d/json/list' % (host, port), timeout=3) as fh:
                pages = json.loads(fh.read().decode('utf-8'))
            cands = [p for p in pages if p.get('type') == 'page' and match in (p.get('url') or '')]
            if not cands:
                cands = [p for p in pages if p.get('type') == 'page']
            if cands:
                return Conn(host, port, cands[0]['webSocketDebuggerUrl'])
        except Exception as exc:  # noqa: BLE001
            last = exc
        time.sleep(0.5)
    raise RuntimeError('no debugger: %r' % (last,))