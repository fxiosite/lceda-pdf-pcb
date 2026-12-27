#!/usr/bin/env bash
# 用法: invoke-check.sh <session> <code-file> <evidence.json> [--args '<json>'] [--timeout <ms>]
set -uo pipefail

if [ $# -lt 3 ]; then
  echo "用法: $0 <session> <code-file> <evidence.json> [--args JSON] [--timeout MS]" >&2
  exit 2
fi

S="$1"; CODE="$2"; OUT="$3"; shift 3

if [ ! -f "$CODE" ]; then
  echo "FAIL: 代码文件不存在: $CODE" >&2
  exit 2
fi

mkdir -p "$(dirname "$OUT")"
ERR_FILE="${OUT}.stderr"

lceda-pro invoke --session "$S" --code-file "$CODE" "$@" > "$OUT" 2> "$ERR_FILE"
RC=$?

python3 -I - "$OUT" "$ERR_FILE" "$RC" <<'PY'
import json, os, sys

out_path, err_path, rc = sys.argv[1], sys.argv[2], int(sys.argv[3])
raw = ""
if os.path.exists(out_path):
    raw = open(out_path, encoding="utf-8", errors="replace").read().strip()
stderr = ""
if os.path.exists(err_path):
    stderr = open(err_path, encoding="utf-8", errors="replace").read().strip()

def fail(msg):
    if stderr:
        msg += f"\nstderr: {stderr[:500]}"
    if os.path.exists(err_path):
        os.remove(err_path)
    print("FAIL: " + msg, file=sys.stderr)
    sys.exit(1)

if not raw:
    fail(f"lceda-pro 无输出 (exit={rc})")

try:
    r = json.loads(raw)
except Exception as e:
    fail(f"返回不是合法 JSON (exit={rc}): {e}; 前 300 字符: {raw[:300]}")

if not isinstance(r, dict):
    fail(f"返回不是 JSON 对象 (exit={rc})")

ok = r.get("ok")
if ok is not True:
    err = r.get("error") or {}
    fail(f"ok={ok!r} exit={rc} code={err.get('code')} message={err.get('message')}")

v = r.get("value")
if isinstance(v, dict) and v.get("ok") is False:
    fail("业务结果 value.ok=false: " + json.dumps(v, ensure_ascii=False)[:1200])

if os.path.exists(err_path):
    os.remove(err_path)

preview = json.dumps(v, ensure_ascii=False)
if len(preview) > 1200:
    preview = preview[:1200] + f"...（共 {len(preview)} 字符，全文见 {out_path}）"
print(f"OK: durationMs={r.get('durationMs')} value={preview}")
PY
