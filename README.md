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

## 실행 방법 (WSL2)

```bash
git clone https://github.com/bale0820/my-ai-company.git
cd my-ai-company
npm install
cp .env.example .env   # API 키 넣기 (비워두면 mock 모드)
npm run dev
```

브라우저에서 `http://localhost:3000` 접속.

## 구조

```
src/
├── server.js      # Express 서버, API 라우트
├── agents.js      # 직원 명단 (역할, 모델, 성격)
└── llm/index.js   # LLM 어댑터 (claude / openai / mock)
public/
└── index.html     # CEO 집무실 화면 (폰 대응)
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
