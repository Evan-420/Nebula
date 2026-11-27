#!/bin/bash
# 载体节点（tc.qdqqd.com）健康与上传协议直探
set -u
SECRET=$(python3 -c 'import json;print(json.load(open("/home/z/my-project/config/nebula-keys.json"))["CARRIER_SECRET"])')
F=/tmp/nebula-probe.bin
head -c 4096 /dev/urandom > "$F"
SHA=$(sha256sum "$F" | cut -d' ' -f1)
TOKEN=$(python3 - "$SECRET" "$SHA" <<'PY'
import sys,hmac,hashlib,json,time,base64
secret=sys.argv[1]; sha=sys.argv[2]
b64u=lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()
h=b64u(json.dumps({"alg":"HS256","typ":"JWT"},separators=(",",":")).encode())
p=b64u(json.dumps({"timestamp":int(time.time()*1000),"sha256":sha},separators=(",",":")).encode())
sig=b64u(hmac.new(secret.encode(),f"{h}.{p}".encode(),hashlib.sha256).digest())
print(f"{h}.{p}.{sig}")
PY
)
echo "== site health =="
curl -s -o /dev/null -w 'GET / -> HTTP %{http_code} in %{time_total}s\n' --max-time 30 https://tc.qdqqd.com/ || echo "curl exit $?"

echo "== direct upload probe =="
RANDNAME="nebula-$(python3 -c 'import secrets;print(secrets.token_hex(8))').bin"
curl -s -D /tmp/up-hdr.txt -o /tmp/up-body.txt -w 'POST /upload -> HTTP %{http_code} in %{time_total}s\n' --max-time 120 \
  -H "x-auth-token: $TOKEN" -H 'user-agent: nebula-relay/1.0' \
  -F "file=@$F;filename=$RANDNAME;type=application/octet-stream" \
  https://tc.qdqqd.com/upload || echo "curl exit $?"
echo "--- response headers (first 12 lines) ---"
head -n 12 /tmp/up-hdr.txt
echo "--- response body (first 400 chars) ---"
head -c 400 /tmp/up-body.txt; echo
