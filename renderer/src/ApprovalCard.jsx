import React, { useState } from 'react';

const ICON = { Write: '📝', Edit: '✏️', Bash: '⌨️', Plan: '🧭' };

// 결재 카드: 직원이 파일을 쓰거나 명령을 실행하기 전에 CEO 승인을 받는다
export default function ApprovalCard({ request, onRespond }) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');

  return (
    <div className="approval">
      <div className="approval-head">
        <span>📥 결재 요청 · {request.agentName}</span>
        <span className="tool">{ICON[request.toolName] || '🔧'} {request.toolName}</span>
      </div>
      <div className="approval-title">{request.title}</div>
      {request.detail && <pre className="approval-detail">{request.detail}</pre>}

      {rejecting ? (
        <div className="row">
          <input
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="반려 이유 (직원에게 전달돼요)"
            onKeyDown={(e) => e.key === 'Enter' && onRespond(request.id, false, reason)}
          />
          <button className="reject" onClick={() => onRespond(request.id, false, reason)}>반려</button>
        </div>
      ) : (
        <div className="row-btns">
          <button className="approve" onClick={() => onRespond(request.id, true)}>✅ 승인</button>
          <button className="reject" onClick={() => setRejecting(true)}>❌ 반려</button>
        </div>
      )}
    </div>
  );
}
