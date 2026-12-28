#!/usr/bin/env bash
# My AI Company 고객 포털 — 온프레미스 서버 관리 스크립트
#
#   ./portal.sh install            처음 설치 (Docker 자동 설치 → 토큰 생성 → 실행)
#   ./portal.sh tunnel <토큰>      🌐 Cloudflare Tunnel로 인터넷 공개 (공유기 포트 안 열어도 됨)
#   ./portal.sh status             상태·주소 보기
#   ./portal.sh token              관리자 토큰 다시 보기 (My AI Company에 붙여 넣을 값)
#   ./portal.sh update             최신 코드 받고 다시 켜기 (데이터·설정 유지)
#   ./portal.sh logs               실행 기록 보기 (Ctrl+C로 나가기)
#   ./portal.sh backup             데이터 백업 파일 만들기
#   ./portal.sh restore <파일>     백업 파일로 되돌리기 (또는 다른 PC의 portal-data 가져오기)
#   ./portal.sh stop | start       끄기 / 켜기
#
# 서버를 재부팅해도 자동으로 다시 켜진다 (Docker restart: unless-stopped).
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")"
DIR="$(pwd)"
ENV_FILE="$DIR/.env"
DATA_DIR="$DIR/data"

c_ok() { printf '\033[32m%s\033[0m\n' "$*"; }
c_warn() { printf '\033[33m%s\033[0m\n' "$*"; }
c_err() { printf '\033[31m%s\033[0m\n' "$*" >&2; }
die() { c_err "❌ $*"; exit 1; }

SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  command -v sudo >/dev/null 2>&1 || die "관리자 권한(sudo)이 필요해요."
  SUDO="sudo"
fi

# docker 명령: 그룹에 막 추가돼 아직 권한이 없으면 sudo로
dk() {
  if docker info >/dev/null 2>&1; then docker "$@"; else $SUDO docker "$@"; fi
}
compose() {
  local profile=()
  if env_get CLOUDFLARE_TUNNEL_TOKEN | grep -q .; then profile=(--profile tunnel); fi
  dk compose "${profile[@]}" "$@"
}

env_get() {
  [ -f "$ENV_FILE" ] || return 0
  grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2- || true
}
env_set() {
  local key="$1" val="$2" tmp
  tmp="$(mktemp)"
  if [ -f "$ENV_FILE" ] && grep -qE "^$key=" "$ENV_FILE"; then
    awk -v k="$key" -v v="$val" 'BEGIN{FS=OFS="="} $1==k{print k"="v; next} {print}' "$ENV_FILE" >"$tmp"
  else
    { [ -f "$ENV_FILE" ] && cat "$ENV_FILE"; echo "$key=$val"; } >"$tmp"
  fi
  install -m 600 "$tmp" "$ENV_FILE"
  rm -f "$tmp"
}

port() { local p; p="$(env_get PORT)"; echo "${p:-8080}"; }
lan_ip() { hostname -I 2>/dev/null | awk '{print $1}'; }

need_docker() {
  if command -v docker >/dev/null 2>&1 && dk compose version >/dev/null 2>&1; then return; fi
  c_warn "🐳 Docker가 없어서 설치할게요 (공식 설치 스크립트, 1~3분)..."
  command -v curl >/dev/null 2>&1 || { $SUDO apt-get update -y && $SUDO apt-get install -y curl; }
  curl -fsSL https://get.docker.com | $SUDO sh
  $SUDO systemctl enable --now docker >/dev/null 2>&1 || true
  if [ -n "$SUDO" ]; then $SUDO usermod -aG docker "$USER" || true; fi
  c_ok "✅ Docker 설치 완료"
}

wait_healthy() {
  local _
  for _ in $(seq 1 60); do
    if curl -fsS "http://127.0.0.1:$(port)/api/health" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

show_urls() {
  local ip public
  ip="$(lan_ip)"
  public="$(env_get PUBLIC_URL)"
  echo
  c_ok "🌐 고객 포털 주소"
  echo "   같은 와이파이·집 안:  http://${ip:-서버IP}:$(port)"
  if [ -n "$public" ]; then echo "   인터넷 (어디서든):    $public"; fi
  echo
}

show_token() {
  local t
  t="$(env_get ADMIN_TOKEN)"
  [ -n "$t" ] || die "아직 설치 전이에요. ./portal.sh install 을 먼저 실행하세요."
  c_ok "🔑 My AI Company → 🤝 고객 → ⚙️ 서버 연결 → 🖥️ 다른 서버에 연결 에 아래 두 값을 넣으세요"
  local public
  public="$(env_get PUBLIC_URL)"
  echo "   서버 주소:    ${public:-http://$(lan_ip):$(port)}"
  echo "   관리자 토큰:  $t"
  c_warn "   ⚠️ 토큰은 모든 고객 데이터의 열쇠예요. 채팅·메신저에 붙여 넣지 마세요."
}

cmd_install() {
  command -v apt-get >/dev/null 2>&1 || c_warn "⚠️ Ubuntu/Debian 기준으로 만든 스크립트예요. 다른 배포판은 Docker를 직접 설치해 주세요."
  need_docker

  if [ ! -f "$ENV_FILE" ]; then
    cp .env.example "$ENV_FILE"
    chmod 600 "$ENV_FILE"
    env_set ADMIN_TOKEN "$(openssl rand -base64 36 | tr '+/' '-_' | tr -d '=\n')"
    env_set COOKIE_SECURE false
    local name="${PORTAL_NAME:-}"
    if [ -z "$name" ] && [ -t 0 ]; then
      read -r -p "고객에게 보일 포털 이름 (그냥 Enter = My AI Company 고객 포털): " name || true
    fi
    [ -n "$name" ] && env_set PORTAL_NAME "$(printf '%s' "$name" | tr -d '\r\n' | cut -c1-60)"
    c_ok "✅ 설정 파일(.env)과 관리자 토큰을 만들었어요"
  else
    c_ok "✅ 기존 설정(.env)을 그대로 써요"
  fi

  mkdir -p "$DATA_DIR"
  $SUDO chown -R 1000:1000 "$DATA_DIR"

  c_warn "🚀 고객 포털을 만들고 켜는 중... (처음엔 1~3분)"
  compose up -d --build
  if wait_healthy; then
    c_ok "✅ 고객 포털이 켜졌어요. 서버를 재부팅해도 자동으로 다시 켜져요."
  else
    c_err "⚠️ 60초 안에 응답이 없어요. 기록을 확인하세요: ./portal.sh logs"
  fi
  show_urls
  show_token
  echo
  echo "다음 단계: 밖에서도 접속하려면  ./portal.sh tunnel <Cloudflare 터널 토큰>  (README 5단계)"
}

cmd_tunnel() {
  local token="${1:-}" url="${2:-}"
  [ -f "$ENV_FILE" ] || die "먼저 ./portal.sh install 을 실행하세요."
  if [ -z "$token" ]; then
    [ -t 0 ] || die "사용법: ./portal.sh tunnel <터널 토큰> [https://portal.내도메인.com]"
    read -r -s -p "Cloudflare 터널 토큰 (입력해도 화면에 안 보여요): " token; echo
  fi
  [ -n "$token" ] || die "토큰이 비었어요."
  if [ -z "$url" ] && [ -t 0 ]; then read -r -p "공개 주소 (예: https://portal.내도메인.com): " url || true; fi
  env_set CLOUDFLARE_TUNNEL_TOKEN "$token"
  env_set COOKIE_SECURE true
  if [ -n "$url" ]; then
    case "$url" in https://*) ;; *) url="https://${url#http://}" ;; esac
    env_set PUBLIC_URL "$url"
  fi
  compose up -d --build
  c_ok "✅ 인터넷 공개를 켰어요. Cloudflare의 Public Hostname 서비스는 http://portal:8080 으로 지정하세요."
  show_urls
}

cmd_status() {
  compose ps
  if curl -fsS "http://127.0.0.1:$(port)/api/health" >/dev/null 2>&1; then c_ok "🟢 고객 포털 응답 정상"; else c_err "🔴 고객 포털이 응답하지 않아요 (./portal.sh logs)"; fi
  show_urls
  echo "데이터 폴더: $DATA_DIR ($(du -sh "$DATA_DIR" 2>/dev/null | cut -f1))"
}

cmd_update() {
  if [ -d .git ]; then
    git pull --ff-only || die "코드를 받지 못했어요. 이 폴더에서 직접 고친 파일이 있으면 되돌리고 다시 해 주세요."
  else
    c_warn "git 폴더가 아니라서 코드 받기는 건너뛰어요 (zip으로 설치한 경우 새 zip을 풀어 덮어쓰세요, .env와 data는 그대로)."
  fi
  compose up -d --build
  wait_healthy && c_ok "✅ 업데이트 완료 (데이터·설정 유지)" || c_err "⚠️ 다시 켜지지 않았어요: ./portal.sh logs"
}

cmd_backup() {
  local out="${1:-$HOME/myco-portal-backup-$(date +%Y%m%d-%H%M%S).tar.gz}"
  [ -d "$DATA_DIR" ] || die "데이터 폴더가 없어요."
  # 실행 중에도 안전하게: SQLite는 서버가 매일 만드는 백업(VACUUM INTO)을 쓰고, 지금 상태도 함께 담는다
  $SUDO tar -czf "$out" -C "$DIR" data .env
  $SUDO chown "$(id -u):$(id -g)" "$out" 2>/dev/null || true
  chmod 600 "$out"
  c_ok "✅ 백업: $out"
  c_warn "   ⚠️ 이 파일엔 관리자 토큰(.env)과 고객 파일이 들어 있어요. 안전한 곳에 보관하세요."
}

cmd_restore() {
  local file="${1:-}"
  [ -n "$file" ] && [ -e "$file" ] || die "사용법: ./portal.sh restore <백업.tar.gz 또는 portal-data 폴더>"
  compose down || true
  if [ -d "$file" ]; then
    # My AI Company 'portal-data' 폴더를 그대로 가져오기 (이 PC 실행 → 서버로 이사)
    $SUDO rm -rf "$DATA_DIR.old"; [ -d "$DATA_DIR" ] && $SUDO mv "$DATA_DIR" "$DATA_DIR.old"
    $SUDO cp -a "$file" "$DATA_DIR"
    $SUDO rm -f "$DATA_DIR/portal.pid"
    c_warn "   프로그램의 관리자 토큰을 이 서버 토큰으로 바꾸세요 (./portal.sh token)."
  else
    $SUDO rm -rf "$DATA_DIR.old"; [ -d "$DATA_DIR" ] && $SUDO mv "$DATA_DIR" "$DATA_DIR.old"
    $SUDO tar -xzf "$file" -C "$DIR"
  fi
  $SUDO chown -R 1000:1000 "$DATA_DIR"
  compose up -d --build
  wait_healthy && c_ok "✅ 되돌리기 완료 (이전 데이터는 data.old 에 남겨 뒀어요)" || c_err "⚠️ 켜지지 않았어요: ./portal.sh logs"
}

case "${1:-help}" in
  install) cmd_install ;;
  tunnel) shift; cmd_tunnel "${1:-}" "${2:-}" ;;
  status) cmd_status ;;
  token) show_token ;;
  update) cmd_update ;;
  logs) compose logs -f --tail 100 ;;
  backup) shift; cmd_backup "${1:-}" ;;
  restore) shift; cmd_restore "${1:-}" ;;
  stop) compose stop && c_ok "⏹ 껐어요 (./portal.sh start 로 다시 켜기)" ;;
  start) compose up -d && wait_healthy && c_ok "▶ 켰어요" ;;
  *) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
