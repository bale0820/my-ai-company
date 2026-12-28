# 🖥️ My AI Company 고객 포털 서버

> ⚡ **가장 쉬운 설치:** 서버에서 `git clone https://github.com/bale0820/myco-portal.git && cd myco-portal && ./portal.sh install` (별도 저장소 [myco-portal](https://github.com/bale0820/myco-portal), 이 폴더와 같은 코드). zip으로 받았다면 압축을 푼 폴더에서 `./portal.sh install` 도 됩니다.

고객이 요청을 보내고, 질문에 답하고, 요구사항 정의서·견적서를 확인·승인하는 **고객용 웹사이트**입니다.
내 프로그램(My AI Company)의 **🤝 고객팀**이 이 서버에서 새 요청을 가져와 처리합니다.

```
 고객 (폰·PC 브라우저)
      │  https://portal.내도메인.com
      ▼
 ┌─ Cloudflare ─┐   ← 집 IP를 숨기고 HTTPS 제공, 공유기 포트 안 열어도 됨
 └──────┬───────┘
        │ (암호화된 터널)
 ┌──────▼─────────────── 집 ───────────────┐
 │ 🖥️ 저전력 미니 PC (24시간, 약 6~10W)       │
 │   ├ portal   : 고객 포털 (Node.js + SQLite)│
 │   └ tunnel   : cloudflared                │
 │                                           │
 │ 💻 내 PC (RTX 4060) — 켜져 있을 때만        │
 │   └ My AI Company 🤝 고객팀 ── 관리자 토큰 ─┘
 └───────────────────────────────────────────┘
```

> 💡 **왜 서버를 따로 두나요?** 내 PC는 꺼질 때가 많지만, 고객은 아무 때나 요청을 보냅니다. 서버가 24시간 요청을 받아 두면, 내 PC를 켰을 때 🤝 고객팀이 한꺼번에 처리합니다.

---

## 1. 하드웨어 고르기

| 선택지 | 대기 전력 | 장점 | 단점 |
|---|---|---|---|
| **Intel N100 / N150 미니 PC** (추천) | 약 6~10W | 일반 PC와 같은 x86이라 자료가 많음, RAM·SSD 넉넉, 조용함 | 라즈베리파이보다 조금 비쌈 |
| 라즈베리파이 5 (8GB) + NVMe SSD | 약 3~5W | 전기를 가장 적게 씀 | ARM이라 일부 프로그램 호환 주의, SD카드는 고장 잘 남 (SSD 권장) |

**권장 사양:** RAM 8GB 이상(16GB면 다른 서비스도 여유), SSD 256GB 이상, 유선 랜.
이 포털만 돌리면 메모리 100MB 안팎만 씁니다.

## 2. 운영체제 설치 (Ubuntu Server 24.04 LTS)

1. 다른 PC에서 Ubuntu Server 24.04 LTS 이미지를 받아 **Rufus**로 USB에 굽습니다.
2. 미니 PC에 USB를 꽂고 설치합니다. 설치 중 **OpenSSH server**에 체크하세요.
3. 공유기 관리 화면에서 미니 PC에 **고정 IP**(DHCP 예약)를 줍니다. 예: `192.168.0.50`
4. 이제 내 PC에서 접속합니다.

```bash
ssh 사용자이름@192.168.0.50
```

| 부분 | 뜻 |
|---|---|
| `ssh` | 다른 컴퓨터에 원격으로 접속하는 명령 |
| `사용자이름@192.168.0.50` | 설치할 때 만든 계정 @ 서버 IP |

## 3. Docker 설치

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
exit   # 한 번 나갔다가 다시 ssh 접속
```

| 명령 | 하는 일 |
|---|---|
| `curl -fsSL URL` | 설치 스크립트를 내려받음 (`-f` 실패 시 멈춤, `-s` 조용히, `-S` 오류는 보이기, `-L` 주소 이동 따라가기) |
| `\| sudo sh` | 받은 스크립트를 관리자 권한으로 실행 |
| `usermod -aG docker $USER` | 내 계정을 docker 그룹에 추가 → 매번 `sudo` 없이 docker 사용 (`-a` 추가, `-G` 그룹) |

## 4. 포털 설치

### 4-1. 설치 파일 받기

My AI Company에서 **🤝 고객팀 → ⚙️ 서버 연결 → 📦 서버 설치 파일 만들기**를 누르면
`myco-portal.zip`이 만들어집니다. 안에 관리자 토큰이 들어 있는 `.env`가 포함돼 있고, 같은 토큰이 프로그램에도 저장됩니다.

내 PC에서 서버로 복사합니다 (Windows PowerShell):

```powershell
scp .\myco-portal.zip 사용자이름@192.168.0.50:~
```

### 4-2. 실행

```bash
sudo apt install -y unzip
unzip myco-portal.zip -d myco-portal && cd myco-portal
mkdir -p data && sudo chown -R 1000:1000 data
docker compose up -d --build
```

| 명령 | 하는 일 |
|---|---|
| `unzip ... -d myco-portal` | `myco-portal` 폴더에 압축 풀기 |
| `chown -R 1000:1000 data` | 데이터 폴더 주인을 컨테이너 안 사용자(1000번)로 → 컨테이너가 root가 아니어도 저장 가능 |
| `docker compose up -d --build` | 이미지를 만들고(`--build`) 백그라운드로(`-d`) 실행. `restart: unless-stopped`라 서버를 재부팅해도 자동으로 다시 켜짐 |

확인: 같은 와이파이의 폰·PC 브라우저에서 `http://192.168.0.50:8080`

> ⚠️ 집 안에서 `http://`로 테스트할 때는 `.env`의 `COOKIE_SECURE=false`, 인터넷에 공개(https)할 때는 반드시 `true`로 바꾸세요.

## 5. 인터넷에 공개하기 (Cloudflare Tunnel)

공유기 포트를 열지 않고, 집 IP도 드러내지 않고 `https://` 주소를 만드는 방법입니다.

1. 도메인을 하나 준비해 Cloudflare에 연결합니다 (Cloudflare에서 사도 되고, 다른 곳에서 산 도메인을 옮겨도 됩니다).
2. Cloudflare 대시보드 → **Zero Trust → Networks → Tunnels → Create a tunnel → Cloudflared**
3. 화면에 나오는 **토큰**(긴 문자열)을 복사해 `.env`의 `CLOUDFLARE_TUNNEL_TOKEN=`에 붙여 넣습니다.
4. **Public Hostname** 추가: `portal.내도메인.com` → Service `HTTP` / `portal:8080`
5. 실행:

```bash
docker compose --profile tunnel up -d
```

`--profile tunnel`은 평소엔 꺼져 있는 `tunnel` 서비스(cloudflared)까지 같이 켭니다.

6. My AI Company 설정의 서버 주소를 `https://portal.내도메인.com`으로 바꿉니다.

## 6. 전기 적게 쓰기 · 안정적으로 돌리기

| 설정 | 방법 | 이유 |
|---|---|---|
| 정전 후 자동 켜짐 | BIOS → `Restore on AC Power Loss` = **Power On** | 정전 뒤에도 사람 없이 다시 켜짐 |
| 절전 튜닝 | `sudo apt install powertop && sudo powertop --auto-tune` | 쓰지 않는 장치의 전력을 줄임 (1~3W 절약) |
| 화면 없음 | 모니터 연결 안 함 (SSH로만 관리) | 그래픽 출력 전력 절약 |
| 자동 보안 업데이트 | `sudo apt install unattended-upgrades` | 보안 패치를 자동 설치 |

## 7. 백업

- 서버가 **매일 자동으로** `data/backups/portal-날짜.db`를 만들고 14일치를 보관합니다.
- 고객이 올린 파일은 `data/files/`에 있습니다.
- 서버 고장에 대비해 가끔 외부로 복사하세요 (내 PC PowerShell):

```powershell
scp -r 사용자이름@192.168.0.50:~/myco-portal/data .\portal-backup
```

## 8. 업데이트

프로그램에서 새 설치 파일을 만들고 4-1처럼 복사한 뒤:

```bash
cd ~/myco-portal && unzip -o ~/myco-portal.zip -x .env && docker compose up -d --build
```

`-o`는 덮어쓰기, `-x .env`는 기존 `.env`(토큰)는 그대로 두기입니다. `data` 폴더도 그대로 유지됩니다.

## 9. 보안 체크리스트

- [ ] 공유기 포트 포워딩을 **하지 않음** (Cloudflare Tunnel만 사용)
- [ ] `.env`를 남에게 보내거나 깃허브에 올리지 않음 (관리자 토큰 = 모든 고객 데이터 열쇠)
- [ ] `COOKIE_SECURE=true` (인터넷 공개 시)
- [ ] `OPEN_SIGNUP=false` — 내가 보낸 초대 코드로만 가입
- [ ] SSH는 비밀번호 대신 키 로그인으로 (`ssh-keygen` → `ssh-copy-id`)
- [ ] 토큰이 새어 나갔다면: `.env`의 `ADMIN_TOKEN`을 새로 만들고 `docker compose up -d`, 프로그램 설정도 바꾸기

### 서버가 하는 보안 처리

| 항목 | 내용 |
|---|---|
| 비밀번호 | scrypt로 해시 저장 (원문 저장 안 함) |
| 로그인 | HttpOnly · SameSite=Strict · Secure 쿠키, 14일 만료, 시도 횟수 제한 |
| 고객 간 분리 | 다른 고객의 요청·파일·문서는 볼 수 없음 (모든 요청에서 주인 확인) |
| 파일 | 허용된 형식만, 크기 제한, 실행 안 되게 내려받기 처리, 무작위 이름으로 저장 |
| 화면 | CSP·클릭재킹 방지 헤더, 사용자 글은 HTML로 해석하지 않음 |
| 관리자 API | 32자 이상 토큰, 틀린 시도 제한 |
| 컨테이너 | root 아닌 사용자, 읽기 전용 파일시스템, 메모리 256MB 제한 |

## 관리자 API (참고)

내 프로그램이 쓰는 API입니다. 모두 `Authorization: Bearer <ADMIN_TOKEN>` 헤더가 필요합니다.

| 메서드 | 경로 | 하는 일 |
|---|---|---|
| GET | `/api/admin/events?after=ID` | 새 소식 (가입, 새 요청, 고객 메시지·파일, 문서 승인/수정 요청) |
| GET | `/api/admin/requests` · `/api/admin/requests/:id` | 요청 목록 · 상세 |
| POST | `/api/admin/requests/:id/messages` | 답장 (`kind`: `msg` / `question`) |
| POST | `/api/admin/requests/:id/status` | 진행 상태 변경 |
| POST | `/api/admin/requests/:id/documents` | PDF 문서 올리기 (`X-Doc-Kind`: spec/quote/demo/delivery) |
| POST | `/api/admin/invites` | 초대 코드 만들기 |
| GET | `/api/admin/customers` · `/api/admin/stats` | 고객 목록 · 통계 |
