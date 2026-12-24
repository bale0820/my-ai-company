// IPC 에러 메시지 앞에 붙는 "Error invoking remote method ..." 제거
export function cleanError(err) {
  return String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
