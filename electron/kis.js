// 🏦 한국투자증권 KIS Open API 클라이언트 (국내·미국 주식, 모의/실전)
//   - 모의/실전은 도메인·앱키·계좌·tr_id가 모두 다르다 → 표 한 곳에서 관리
//   - tr_id는 2026년 공식 예제 기준 (국내 현금 매수 TTTC0012U/VTTC0012U, 매도 TTTC0011U/VTTC0011U,
//     미국 매수 TTTT1002U/VTTT1002U, 매도 TTTT1006U/VTTT1001U). 바뀌면 여기만 고친다
//   - 접근 토큰은 하루짜리, 발급은 1분에 1번 제한 → 저장해 두고 다시 쓴다
//   - 호출 간격: 모의 0.55초(초당 2건 제한), 실전 0.06초
const BASE = { mock: 'https://openapivts.koreainvestment.com:29443', real: 'https://openapi.koreainvestment.com:9443' };
const TR = {
  mock: { krBuy: 'VTTC0012U', krSell: 'VTTC0011U', krBalance: 'VTTC8434R', usBuy: 'VTTT1002U', usSell: 'VTTT1001U', usBalance: 'VTTS3012R' },
  real: { krBuy: 'TTTC0012U', krSell: 'TTTC0011U', krBalance: 'TTTC8434R', usBuy: 'TTTT1002U', usSell: 'TTTT1006U', usBalance: 'TTTS3012R' },
  common: { krPrice: 'FHKST01010100', krDaily: 'FHKST01010400', krChart: 'FHKST03010100', usPrice: 'HHDFS00000300', usDaily: 'HHDFS76240000' },
};
// 시세용 거래소 코드 ↔ 주문용 거래소 코드
const US_ORDER_EXCG = { NAS: 'NASD', NYS: 'NYSE', AMS: 'AMEX' };

function splitAccount(acc) {
  const m = /^(\d{8})-?(\d{2})$/.exec(String(acc || '').trim());
  if (!m) throw new Error('계좌번호는 12345678-01 형태로 넣어 주세요');
  return { CANO: m[1], ACNT_PRDT_CD: m[2] };
}

function createClient({ mode, appkey, appsecret, account, baseUrl, fetchImpl, tokenCache, log = () => {} }) {
  if (!['mock', 'real'].includes(mode)) throw new Error('mode는 mock 또는 real');
  if (!appkey || !appsecret) throw new Error('앱키와 앱시크릿을 먼저 저장하세요');
  const acct = splitAccount(account);
  const base = baseUrl || BASE[mode];
  const tr = TR[mode];
  const gap = mode === 'mock' ? 550 : 60;
  const doFetch = fetchImpl || fetch;
  let last = 0;
  let queue = Promise.resolve();
  const throttle = () => (queue = queue.then(async () => {
    const wait = last + gap - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
  }));

  // 접근 토큰 (tokenCache: { get() → {token, exp, issued}, set(v) })
  async function token() {
    const c = tokenCache?.get?.();
    if (c?.token && c.exp > Date.now() + 10 * 60000) return c.token;
    if (c?.issued && Date.now() - c.issued < 61000) throw new Error('토큰 발급은 1분에 한 번만 돼요. 잠시 후 다시 시도하세요');
    await throttle();
    const r = await doFetch(`${base}/oauth2/tokenP`, { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify({ grant_type: 'client_credentials', appkey, appsecret }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) {
      tokenCache?.set?.({ ...(c || {}), issued: Date.now() });
      throw new Error(`접근 토큰 발급 실패: ${j.error_description || j.msg1 || r.status} (앱키·시크릿과 모의/실전 구분을 확인하세요)`);
    }
    const v = { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 86400) * 1000, issued: Date.now() };
    tokenCache?.set?.(v);
    return v.token;
  }

  async function call(method, path, trId, { query, body } = {}) {
    const t = await token();
    await throttle();
    const url = `${base}${path}${query ? '?' + new URLSearchParams(query).toString() : ''}`;
    const r = await doFetch(url, {
      method,
      headers: { 'content-type': 'application/json; charset=utf-8', authorization: `Bearer ${t}`, appkey, appsecret, tr_id: trId, custtype: 'P' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    log({ t: Date.now(), method, path, trId, ok: r.ok && j.rt_cd === '0', msg: j.msg1 || String(r.status) });
    if (!r.ok || (j.rt_cd !== undefined && j.rt_cd !== '0')) {
      if (j.msg_cd === 'EGW00123' || /token/i.test(j.msg1 || '')) tokenCache?.set?.({ issued: 0 }); // 토큰 만료 → 다음에 새로
      throw Object.assign(new Error(`증권사 거부: ${j.msg1 || r.status}${j.msg_cd ? ` (${j.msg_cd})` : ''}`), { kis: j });
    }
    return j;
  }

  // ── 시세 ──
  async function price(sym) {
    if (sym.market === 'KR') {
      const j = await call('GET', '/uapi/domestic-stock/v1/quotations/inquire-price', TR.common.krPrice, { query: { FID_COND_MRKT_DIV_CODE: 'J', FID_INPUT_ISCD: sym.code } });
      return { price: Number(j.output?.stck_prpr), change: Number(j.output?.prdy_ctrt) / 100, name: j.output?.hts_kor_isnm };
    }
    const j = await call('GET', '/uapi/overseas-price/v1/quotations/price', TR.common.usPrice, { query: { AUTH: '', EXCD: sym.excd, SYMB: sym.code } });
    return { price: Number(j.output?.last), change: Number(j.output?.rate) / 100 };
  }
  // 일봉 종가 [{ d: 'YYYYMMDD', c }] (오래된 것 → 최신)
  async function dailyCloses(sym) {
    if (sym.market === 'KR') {
      const j = await call('GET', '/uapi/domestic-stock/v1/quotations/inquire-daily-price', TR.common.krDaily, { query: { FID_COND_MRKT_DIV_CODE: 'J', FID_INPUT_ISCD: sym.code, FID_PERIOD_DIV_CODE: 'D', FID_ORG_ADJ_PRC: '1' } });
      return (j.output || []).map((r) => ({ d: r.stck_bsop_date, c: Number(r.stck_clpr) })).filter((x) => x.c).reverse();
    }
    const j = await call('GET', '/uapi/overseas-price/v1/quotations/dailyprice', TR.common.usDaily, { query: { AUTH: '', EXCD: sym.excd, SYMB: sym.code, GUBN: '0', BYMD: '', MODP: '1' } });
    return (j.output2 || []).map((r) => ({ d: r.xymd, c: Number(r.clos) })).filter((x) => x.c).reverse();
  }

  // 긴 과거 일봉 (백테스트·긴 평균선용): 한 번에 100개씩 거슬러 올라감 [{d, c}] 오래된 것 → 최신
  async function history(sym, days = 250) {
    const out = new Map();
    const ymd = (dt) => dt.toISOString().slice(0, 10).replace(/-/g, '');
    let end = new Date();
    for (let page = 0; page < 12 && out.size < days; page++) {
      let rows = [];
      if (sym.market === 'KR') {
        const start = new Date(end.getTime() - 140 * 86400000); // 영업일 100개 ≈ 140일
        const j = await call('GET', '/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice', TR.common.krChart, { query: { FID_COND_MRKT_DIV_CODE: 'J', FID_INPUT_ISCD: sym.code, FID_INPUT_DATE_1: ymd(start), FID_INPUT_DATE_2: ymd(end), FID_PERIOD_DIV_CODE: 'D', FID_ORG_ADJ_PRC: '0' } });
        rows = (j.output2 || []).map((r) => ({ d: r.stck_bsop_date, c: Number(r.stck_clpr) }));
      } else {
        const j = await call('GET', '/uapi/overseas-price/v1/quotations/dailyprice', TR.common.usDaily, { query: { AUTH: '', EXCD: sym.excd, SYMB: sym.code, GUBN: '0', BYMD: ymd(end), MODP: '1' } });
        rows = (j.output2 || []).map((r) => ({ d: r.xymd, c: Number(r.clos) }));
      }
      rows = rows.filter((r) => r.d && r.c);
      if (!rows.length) break;
      const before = out.size;
      for (const r of rows) out.set(r.d, r.c);
      if (out.size === before) break;
      const oldest = rows.map((r) => r.d).sort()[0];
      end = new Date(Date.UTC(+oldest.slice(0, 4), +oldest.slice(4, 6) - 1, +oldest.slice(6, 8)) - 86400000);
    }
    return [...out.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-days).map(([d, c]) => ({ d, c }));
  }

  // ── 잔고 ──
  async function balanceKR() {
    const j = await call('GET', '/uapi/domestic-stock/v1/trading/inquire-balance', tr.krBalance, { query: { ...acct, AFHR_FLPR_YN: 'N', OFL_YN: '', INQR_DVSN: '02', UNPR_DVSN: '01', FUND_STTL_ICLD_YN: 'N', FNCG_AMT_AUTO_RDPT_YN: 'N', PRCS_DVSN: '00', CTX_AREA_FK100: '', CTX_AREA_NK100: '' } });
    const sum = (j.output2 || [])[0] || {};
    return {
      cash: Number(sum.dnca_tot_amt) || 0, total: Number(sum.tot_evlu_amt) || 0,
      positions: (j.output1 || []).filter((p) => Number(p.hldg_qty) > 0).map((p) => ({ market: 'KR', code: p.pdno, name: p.prdt_name, qty: Number(p.hldg_qty), avg: Number(p.pchs_avg_pric), price: Number(p.prpr) })),
    };
  }
  async function balanceUS() {
    const j = await call('GET', '/uapi/overseas-stock/v1/trading/inquire-balance', tr.usBalance, { query: { ...acct, OVRS_EXCG_CD: 'NASD', TR_CRCY_CD: 'USD', CTX_AREA_FK200: '', CTX_AREA_NK200: '' } });
    return {
      positions: (j.output1 || []).filter((p) => Number(p.ovrs_cblc_qty) > 0).map((p) => ({ market: 'US', code: p.ovrs_pdno, name: p.ovrs_item_name, qty: Number(p.ovrs_cblc_qty), avg: Number(p.pchs_avg_pric), price: Number(p.now_pric2), excd: ({ NASD: 'NAS', NYSE: 'NYS', AMEX: 'AMS' })[p.ovrs_excg_cd] || 'NAS' })),
    };
  }

  // ── 주문 ── 국내: 시장가(01). 미국: 시장가가 없어(모의는 지정가만) 현재가 ±0.5% 지정가
  async function order(sym, side, qty, refPrice) {
    qty = Math.floor(Number(qty));
    if (!(qty > 0)) throw new Error('주문 수량이 0이에요');
    if (sym.market === 'KR') {
      const j = await call('POST', '/uapi/domestic-stock/v1/trading/order-cash', side === 'buy' ? tr.krBuy : tr.krSell, {
        body: { ...acct, PDNO: sym.code, ORD_DVSN: '01', ORD_QTY: String(qty), ORD_UNPR: '0', EXCG_ID_DVSN_CD: 'KRX', SLL_TYPE: side === 'sell' ? '01' : '', CNDT_PRIC: '' },
      });
      return { orderNo: j.output?.ODNO, msg: j.msg1 };
    }
    const px = (refPrice * (side === 'buy' ? 1.005 : 0.995)).toFixed(2);
    const j = await call('POST', '/uapi/overseas-stock/v1/trading/order', side === 'buy' ? tr.usBuy : tr.usSell, {
      body: { ...acct, OVRS_EXCG_CD: US_ORDER_EXCG[sym.excd] || 'NASD', PDNO: sym.code, ORD_QTY: String(qty), OVRS_ORD_UNPR: px, CTAC_TLNO: '', MGCO_APTM_ODNO: '', SLL_TYPE: side === 'sell' ? '00' : '', ORD_SVR_DVSN_CD: '0', ORD_DVSN: '00' },
    });
    return { orderNo: j.output?.ODNO, msg: j.msg1, limit: Number(px) };
  }

  return { mode, token, price, dailyCloses, history, balanceKR, balanceUS, order };
}

module.exports = { createClient, splitAccount, TR, BASE, US_ORDER_EXCG };

// 🪙 코인 과거 일봉 (업비트 공개 API, 키 필요 없음) [{d, c}] 오래된 것 → 최신
async function coinHistory(market, days = 365, fetchImpl) {
  const f = fetchImpl || fetch;
  const out = new Map();
  let to = '';
  for (let page = 0; page < 8 && out.size < days; page++) {
    const r = await f(`https://api.upbit.com/v1/candles/days?market=${encodeURIComponent(market)}&count=200${to ? '&to=' + encodeURIComponent(to) : ''}`, { headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(`업비트 시세를 가져오지 못했어요 (${r.status})`);
    const rows = await r.json();
    if (!rows.length) break;
    for (const x of rows) out.set(x.candle_date_time_kst.slice(0, 10).replace(/-/g, ''), x.trade_price);
    to = rows[rows.length - 1].candle_date_time_utc.replace('T', ' ');
    if (rows.length < 200) break;
  }
  return [...out.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-days).map(([d, c]) => ({ d, c }));
}
module.exports.coinHistory = coinHistory;
