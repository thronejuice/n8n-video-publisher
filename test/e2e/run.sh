#!/usr/bin/env bash
# ทดสอบ workflow ใน n8n จริง (ไม่ยิง API จริง): ต้องมี n8n และ Node.js 24 ในเครื่อง
# ใช้: N8N_BIN="npx n8n" bash test/e2e/run.sh   (ค่าเริ่มต้นคือคำสั่ง n8n ใน PATH)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="${E2E_WORKDIR:-$(mktemp -d)}"
N8N_BIN="${N8N_BIN:-n8n}"
export MOCK_PORT="${MOCK_PORT:-5799}"
export MOCK_LOG="$WORK/mock-requests.json"
export N8N_USER_FOLDER="$WORK/n8n-home"
export N8N_DIAGNOSTICS_ENABLED=false
export N8N_BLOCK_ENV_ACCESS_IN_NODE=false
export GENERIC_TIMEZONE=Asia/Bangkok
export SHEET_ID=test DRIVE_INBOX_FOLDER_ID=test DRIVE_POSTED_FOLDER_ID=test DRIVE_BACKUP_FOLDER_ID=test
export TELEGRAM_CHAT_ID=1 UPLOAD_POST_USER=test-profile FACEBOOK_PAGE_ID=test-page

node "$ROOT/scripts/build-workflows.mjs" >/dev/null
node "$ROOT/test/e2e/make-test-workflows.mjs" "$WORK/workflows" >/dev/null
node "$ROOT/test/e2e/mock-server.mjs" >"$WORK/mock.log" 2>&1 &
MOCK_PID=$!
trap 'kill $MOCK_PID 2>/dev/null || true' EXIT
sleep 1

$N8N_BIN import:workflow --separate --input="$WORK/workflows" >/dev/null 2>&1
for id in vpIntake00000001 vpCaption0000001 vpPublisher00001 vpErrorHandler01 vpBackup00000001; do
  $N8N_BIN execute --id "$id" --rawOutput >"$WORK/$id.json" 2>"$WORK/$id.log" || true
done

# รอบที่สอง: ทุกแพลตฟอร์มสำเร็จ เพื่อทดสอบเส้นทาง done และการย้ายไฟล์
kill $MOCK_PID
MOCK_TIKTOK_FAIL=0 MOCK_LOG="$WORK/mock-requests-done.json" node "$ROOT/test/e2e/mock-server.mjs" >>"$WORK/mock.log" 2>&1 &
MOCK_PID=$!
sleep 1
$N8N_BIN execute --id vpPublisher00001 --rawOutput >"$WORK/vpPublisher00001-done.json" 2>"$WORK/vpPublisher00001-done.log" || true
node "$ROOT/test/e2e/check-results.mjs" "$WORK"
