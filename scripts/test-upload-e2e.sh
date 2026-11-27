#!/bin/bash
# NEBULA 文件上传端到端自检：登录 -> 加密载荷上传 -> 直链可达 -> 同源代理回源
set -u
BASE=http://127.0.0.1:3000

echo "== 1. login =="
LOGIN=$(curl -s --max-time 15 -X POST "$BASE/api/auth/login" -H 'content-type: application/json' \
  -d '{"username":"Evan420","password":"zyl131019"}')
echo "$LOGIN" | head -c 300; echo
TOKEN=$(printf '%s' "$LOGIN" | python3 -c 'import sys,json
d=json.load(sys.stdin)
t=d.get("accessToken") or d.get("token") or ""
if not t and isinstance(d.get("tokens"),dict): t=d["tokens"].get("accessToken") or ""
if not t and isinstance(d.get("data"),dict): t=d["data"].get("accessToken") or ""
print(t)' 2>/dev/null)
if [ -z "${TOKEN:-}" ]; then echo "!! NO TOKEN, abort"; exit 1; fi
echo "token: ${TOKEN:0:12}..."

echo "== 2. upload cipher =="
NAME="nebula-$(python3 -c 'import secrets;print(secrets.token_hex(8))').bin"
head -c 4096 /dev/urandom > "/tmp/$NAME"
UP=$(curl -s --max-time 60 -X POST "$BASE/api/files/upload?name=$NAME" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/octet-stream' \
  --data-binary "@/tmp/$NAME")
echo "upload resp: ${UP:0:300}"
URL=$(printf '%s' "$UP" | python3 -c 'import sys,json
print(json.load(sys.stdin).get("url",""))' 2>/dev/null)
if [ -z "${URL:-}" ]; then echo "!! NO DIRECT URL, abort"; exit 1; fi
echo "direct url: $URL"

echo "== 3. fetch direct link =="
curl -s -o /tmp/dl-direct.bin -w 'HTTP %{http_code} size %{size_download}\n' --max-time 30 "$URL"

echo "== 4. fetch via same-origin proxy =="
ENC=$(python3 -c "import urllib.parse;print(urllib.parse.quote('$URL',safe=''))")
curl -s -o /tmp/dl-proxy.bin -w 'HTTP %{http_code} size %{size_download}\n' --max-time 30 \
  -H "authorization: Bearer $TOKEN" "$BASE/api/files/fetch?u=$ENC"

echo "== 5. integrity (sha256) =="
sha256sum "/tmp/$NAME" /tmp/dl-direct.bin /tmp/dl-proxy.bin 2>/dev/null || true
