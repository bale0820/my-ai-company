# 🏢 my-ai-company

AI 직원(Claude, GPT)들이 일하는 **나만의 가상 회사** 프로그램.
나는 CEO로서 지시하고, AI 직원들이 프로젝트를 진행한다.

## 현재 단계: 1단계 — 직원 1명

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | 직원 1명과 대화 (Express + LLM 어댑터) | ✅ |
| 2 | 직원 2명 (개발자 ↔ 리뷰어) | ⬜ |
| 3 | 작업 보드 + DB 저장 | ⬜ |
| 4 | 결재(승인) 기능 | ⬜ |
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

## 구조

```
electron/
├── main.js        # 프로그램 창, 파일·AI 같은 PC 권한 작업 (IPC)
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
