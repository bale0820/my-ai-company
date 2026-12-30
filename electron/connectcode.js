// 🔗 연결 코드: 서버 주소 + 관리자 토큰을 한 줄로 (서버의 ./portal.sh connect 와 같은 형식)
//   MYCO1- + base64url(JSON {"v":1,"u":"https://…","t":"토큰","n":"포털 이름"})
function encode({ url, token, name }) {
  const json = JSON.stringify({ v: 1, u: String(url || ''), t: String(token || ''), n: String(name || '고객 포털') });
  return 'MYCO1-' + Buffer.from(json, 'utf8').toString('base64url');
}
function decode(code) {
  const m = /MYCO1-([A-Za-z0-9_-]+)/.exec(String(code || '').replace(/\s+/g, ''));
  if (!m) throw new Error('연결 코드가 아니에요. 서버에서 ./portal.sh connect 를 실행하면 나오는 MYCO1- 로 시작하는 한 줄을 통째로 붙여 넣으세요');
  let j;
  try { j = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); } catch { throw new Error('연결 코드가 잘렸거나 바뀌었어요. 한 줄 전체를 다시 복사해 주세요'); }
  if (j.v !== 1) throw new Error('이 프로그램보다 새 연결 코드예요. 🔄 업데이트를 받아 주세요');
  let u;
  try { u = new URL(String(j.u)); } catch { throw new Error('연결 코드 안의 서버 주소가 올바르지 않아요'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('서버 주소는 http 또는 https여야 해요');
  const t = String(j.t || '');
  if (t.length < 16 || /\s/.test(t)) throw new Error('연결 코드 안의 관리자 토큰이 올바르지 않아요');
  return { url: u.origin + u.pathname.replace(/\/+$/, ''), token: t, name: String(j.n || '고객 포털').slice(0, 60), insecure: u.protocol === 'http:' && !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u.hostname) };
}
module.exports = { encode, decode };
