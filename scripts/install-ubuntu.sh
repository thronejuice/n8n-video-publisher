#!/usr/bin/env bash
# ติดตั้ง n8n-video-publisher บน Ubuntu ในคำสั่งเดียว: ตรวจ Docker, สร้าง .env พร้อมกุญแจ, เปิด n8n
# ใช้: bash scripts/install-ubuntu.sh   (รันซ้ำได้ ไม่ทับ .env และกุญแจเดิม)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

info() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\n❌ %s\n' "$*" >&2; exit 1; }

install_docker() {
  info "ติดตั้ง Docker (ต้องใช้รหัสผ่าน sudo)"
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER"
}

# ผู้ใช้ที่เพิ่งถูกเพิ่มเข้ากลุ่ม docker ต้อง log in ใหม่ก่อน จึงใช้ sudo ไปก่อนในรอบนี้
docker_cmd() {
  if docker info >/dev/null 2>&1; then docker "$@"; else sudo docker "$@"; fi
}

ensure_docker() {
  if ! command -v docker >/dev/null 2>&1; then install_docker; fi
  if ! docker_cmd info >/dev/null 2>&1; then
    info "เปิด Docker service"
    sudo systemctl enable --now docker || true
  fi
  docker_cmd info >/dev/null 2>&1 || fail "Docker ไม่ทำงาน ลองรัน: sudo systemctl status docker"
  docker_cmd compose version >/dev/null 2>&1 || fail "ไม่พบ docker compose ให้ติดตั้งตาม https://docs.docker.com/engine/install/ubuntu/"
  info "✅ Docker พร้อมใช้งาน: $(docker_cmd compose version)"
}

# เตือนอย่างเดียว ไม่เติมให้: ถ้า n8n เคยเปิดแล้ว กุญแจใหม่จะไม่ตรงกับกุญแจที่ n8n สร้างเก็บไว้เอง
warn_if_key_empty() {
  if grep -Eq "^N8N_ENCRYPTION_KEY=[\"']?[^\"'[:space:]#]" .env; then return; fi
  cat >&2 <<'EOF'

⚠️  N8N_ENCRYPTION_KEY ใน .env ยังว่าง n8n จะใช้กุญแจที่สร้างเองใน volume ถ้า volume หาย credentials ทั้งหมดจะใช้ไม่ได้
   - ยังไม่เคยเปิด n8n: กด Ctrl+C ใส่ค่าจาก `openssl rand -hex 32` ใน .env แล้วรันสคริปต์นี้ใหม่
   - เคยเปิด n8n แล้ว: ใช้ค่า encryptionKey เดิมจาก /home/node/.n8n/config ใน container ห้ามสร้างกุญแจใหม่
   จะทำต่อใน 10 วินาที
EOF
  sleep 10
}

# สร้าง .env ครั้งแรกเท่านั้น เพื่อไม่ให้กุญแจเดิมถูกเปลี่ยน (เปลี่ยนแล้ว credentials เดิมจะใช้ไม่ได้)
ensure_env() {
  if [ -f .env ]; then
    info "✅ มีไฟล์ .env อยู่แล้ว ไม่แก้ไข"
    warn_if_key_empty
    return
  fi
  local key
  key="$(openssl rand -hex 32)"
  sed "s/^N8N_ENCRYPTION_KEY=.*/N8N_ENCRYPTION_KEY=${key}/" .env.example > .env
  chmod 600 .env
  info "✅ สร้าง .env และกุญแจเข้ารหัสแล้ว: จดค่า N8N_ENCRYPTION_KEY ใน $ROOT/.env เก็บไว้ในที่ปลอดภัย"
}

# docker-compose.yml ตั้งชื่อ container ว่า n8n ถ้ามีชื่อนี้จากที่อื่นอยู่แล้ว compose จะเริ่มไม่ได้
ensure_name_free() {
  local existing own
  existing="$(docker_cmd container inspect -f '{{.Id}}' n8n 2>/dev/null)" || return 0
  own="$(docker_cmd compose ps -aq n8n)"
  if [ "$existing" = "$own" ]; then return; fi
  fail "มี container ชื่อ n8n ที่ไม่ได้มาจากโปรเจกต์นี้อยู่แล้ว สคริปต์ยังไม่ได้แตะมัน
   ให้หยุดและเปลี่ยนชื่อตัวเดิม (ข้อมูลเดิมไม่หาย) แล้วรันสคริปต์นี้ใหม่:
     docker stop n8n && docker rename n8n n8n-old
   n8n ตัวใหม่จะเริ่มจากข้อมูลเปล่า และเปิดพร้อมตัวเดิมไม่ได้ถ้าใช้ port 5678 เหมือนกัน"
}

wait_for_n8n() {
  info "รอ n8n เริ่มทำงาน..."
  for _ in $(seq 1 60); do
    if curl -fsS http://localhost:5678/healthz >/dev/null 2>&1; then
      info "✅ n8n พร้อมแล้วที่ http://localhost:5678"
      return
    fi
    sleep 2
  done
  docker_cmd compose logs --tail 40 n8n || true
  fail "n8n ไม่ตอบภายใน 2 นาที ดู log ด้านบน"
}

ensure_docker
ensure_env
ensure_name_free
info "เปิด n8n"
docker_cmd compose up -d
wait_for_n8n

cat <<'EOF'

ขั้นต่อไป (ทำในเบราว์เซอร์ ตาม README):
  1. เปิด http://localhost:5678 แล้วสร้างบัญชี owner
  2. เตรียม Google Sheet และโฟลเดอร์ Drive แล้วกรอก ID ใน .env (README ขั้นตอนที่ 3–4)
     จากนั้นรันสคริปต์นี้อีกครั้งเพื่อให้ n8n อ่านค่าใหม่
  3. สร้าง credentials 6 ตัว ตั้งชื่อให้ตรงตาม README (ขั้นตอนที่ 6)
  4. import workflow:  docker compose exec n8n n8n import:workflow --separate --input=/import
EOF
