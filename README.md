# 🏢 my-ai-company

AI 직원(Claude, GPT)들이 일하는 **나만의 가상 회사** 프로그램.
나는 CEO로서 지시하고, AI 직원들이 프로젝트를 진행한다.

## 현재 단계: 1단계 — 직원 1명

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | 직원 1명과 대화 (Express + LLM 어댑터) | ✅ |
| 1.5 | 데스크톱 프로그램 + 설정(Claude 로그인, API 키) | ✅ |
| 2 | 프로젝트 폴더에서 일하기 + 결재(승인) | ✅ |
| 3 | 직원 채용 화면 | ⬜ |
| 4 | 작업 보드 + DB 저장 | ⬜ |
| 4.5 | 짝꿍 협업 (개발자 ↔ 리뷰어) | ⬜ |
| 5 | GPT 직원 추가 | ⬜ |
| 6 | 인건비(토큰) 대시보드 | ⬜ |
| 7 | 공부 선생님 부서 | ⬜ |

## 실행 방법 (데스크톱 프로그램)

Windows PowerShell에서 실행하는 것을 추천 (Windows에 Node.js 20 이상 설치 필요).

```bash
git clone https://github.com/bale0820/my-ai-company.git
cd my-ai-company
npm install
copy .env.example .env   # API 키 넣기 (비워두면 mock 모드)
npm run dev              # 개발 모드: 프로그램 창이 뜨고, 코드 고치면 바로 반영
```

| 명령 | 설명 |
|---|---|
| `npm run dev` | 개발 모드로 프로그램 실행 |
| `npm start` | 화면을 빌드한 뒤 실행 |
| `npm run server` | (예전 방식) 웹 서버로 실행 → `http://localhost:3000` |

프로젝트는 `문서/MyAICompany/projects` 폴더에 만들어진다.

## ⚙️ 설정 (AI 연결)

프로그램 오른쪽 위 **⚙️ 설정**에서 세 가지 방법 중 하나로 연결한다.

| 방법 | 설명 |
|---|---|
| Claude 계정 로그인 | 내 Claude 구독으로 사용 (개인 용도). 로그인 창에서 브라우저 인증 |
| PC 환경변수 | Windows 사용자 환경변수 `ANTHROPIC_API_KEY` 등을 자동으로 읽음 (재로그인 불필요, "다시 불러오기" 버튼) |
| 앱에 직접 저장 | 설정 화면에서 입력. Windows 보안 저장소로 암호화 |

우선순위: 앱에 저장한 값 → PC 환경변수. 연결 방식(자동 / Claude 계정 / API 키)은 설정에서 고른다.

## 📂 프로젝트 작업과 결재

- 왼쪽에서 프로젝트를 고르면 직원이 **그 폴더 안에서** 일한다 (Claude Agent SDK 도구: Read, Glob, Grep, Write, Edit, Bash).
- 읽기는 자동 허용, **파일 쓰기·수정·명령 실행은 결재 카드**로 CEO 승인을 받는다. 반려 이유는 직원에게 전달된다.
- 프로젝트 폴더 밖 파일 경로는 자동 차단. 작업 중에는 **중지** 버튼으로 멈출 수 있다.

## 구조

```
electron/
├── main.js        # 프로그램 창, 파일·AI 같은 PC 권한 작업 (IPC)
├── work.js        # 프로젝트 폴더 작업 + 결재 요청
├── settings.js    # 환경변수 읽기, 키 암호화 저장, Claude 계정 로그인
└── preload.js     # 화면에 허락한 기능만 window.company 로 공개
renderer/          # 화면 (React + Vite)
└── src/App.jsx    # 프로젝트 | 사무실 | 채팅 3단 화면
src/
├── agents.js      # 직원 명단 (역할, 모델, 성격)
├── llm/index.js   # LLM 어댑터 (claude / openai / mock)
└── server.js      # 웹 서버 버전 (폰 접속용으로 나중에 활용)
```

## API

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET | `/api/health` | 회사 상태 |
| GET | `/api/agents` | 직원 목록 |
| GET | `/api/agents/:id/history` | 대화 기록 |
| POST | `/api/agents/:id/chat` | 지시하기 `{ "message": "..." }` |

## 보안

- API 키는 `.env`에만 넣는다. `.env`는 GitHub에 올라가지 않는다.
- 채팅창이나 코드에 키를 직접 쓰지 않는다.
