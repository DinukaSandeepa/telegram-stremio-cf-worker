# Fake Telegram-Stremio app for local testing. The signing functions are copied verbatim
# from Backend/helper/cf_stream.py and the id encoder from Backend/helper/encrypt.py.
import hashlib, hmac, json, sys, time, zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SECRET = "test-secret-123"
REQUEST_MAX_AGE = 300
LINK_TTL = 48 * 3600
BASE62_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"

def _hmac(secret, message):
    return hmac.new(secret.encode(), message.encode(), hashlib.sha256).hexdigest()

def cf_stream_url(token, file_id, name, url, secret):
    exp = int(time.time()) + LINK_TTL
    sig = _hmac(secret, f"/dl/{token}/{file_id}:{exp}")[:32]
    return f"{url}/dl/{token}/{file_id}/{name}?e={exp}&s={sig}"

def verify_worker_request(method, path, body, ts, sig, secret):
    if not secret or not ts or not sig:
        return False
    try:
        if abs(time.time() - int(ts)) > REQUEST_MAX_AGE:
            return False
    except ValueError:
        return False
    expected = _hmac(secret, f"{ts}\n{method} {path}\n{body.decode('utf-8', 'replace')}")
    return hmac.compare_digest(expected, sig)

def base62_encode(data):
    num = int.from_bytes(data, 'big'); out = []
    while num:
        num, rem = divmod(num, 62); out.append(BASE62_ALPHABET[rem])
    return ''.join(reversed(out)) or '0'

def encode_string(data):
    return base62_encode(zlib.compress(json.dumps(data).encode(), level=zlib.Z_BEST_COMPRESSION))

CONFIG = {"api_id": 1, "api_hash": "0" * 32, "bots": ["123456:AAFakeTokenForLocalTestingOnly000000"], "user_session": ""}
LOG = []

class H(BaseHTTPRequestHandler):
    def _check(self, body):
        ok = verify_worker_request(self.command, self.path.split("?")[0], body, self.headers.get("x-cf-time", ""), self.headers.get("x-cf-sig", ""), SECRET)
        LOG.append({"method": self.command, "path": self.path, "verified": ok, "body": body.decode()})
        print("APP", self.command, self.path, "signature ok" if ok else "BAD SIGNATURE", body.decode()[:300], flush=True)
        return ok
    def _send(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        if self.path == "/api/cf/config":
            return self._send(200, CONFIG) if self._check(b"") else self._send(401, {"detail": "Bad signature"})
        self._send(404, {})
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("content-length") or 0))
        if self.path == "/api/cf/usage":
            return self._send(200, {"ok": True}) if self._check(body) else self._send(401, {"detail": "Bad signature"})
        self._send(404, {})
    def log_message(self, *a): pass

if __name__ == "__main__":
    if sys.argv[1:2] == ["link"]:
        payload = json.loads(sys.argv[2]); worker = sys.argv[3]
        print(cf_stream_url("usertoken1", encode_string(payload), "Movie%20(2024).mkv", worker, SECRET))
    elif sys.argv[1:2] == ["sync"]:
        ts, body = str(int(time.time())), "{}"
        print(json.dumps({"x-cf-time": ts, "x-cf-sig": _hmac(SECRET, f"{ts}\nPOST /api/sync\n{body}")}))
    else:
        ThreadingHTTPServer(("127.0.0.1", 8799), H).serve_forever()
