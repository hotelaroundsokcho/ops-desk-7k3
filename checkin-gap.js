/* 19시 체크인 미접수 경고 모듈 (2026-12-13 보스 요청) — 통합운영콘솔 상단 경고
 * 목적: 오늘 체크인 예약 수보다 게스트 체크인 접수가 적으면, 직원이 확인하지 않고 퇴근하지 않도록 경고한다.
 * 경고 건수는 이름 매칭 없이 건수만 비교한다(아래 계산). 이름 대조는 항목별 창(2027-01-01)에서만 쓴다.
 *
 * 계산(보스 결정 12-13: '채널별 부족분 합'):
 *   예약 = reservations 중 checkIn == 운영일, 취소(CANCELLED) 제외. 날짜 변경 메일은 수집기가 checkIn 을 새 날짜로 고쳐 둔다. 메일이 안 오는 수동 변경은 manualCheckIn(아래 effCheckIn).
 *   접수 = guestLogs 중 checkin == 운영일, 체크인 접수만, 합쳐진(mergedInto) 접수 제외, 같은 전화번호는 1건.
 *   채널마다 max(0, 예약 − 접수) 를 더한다. 게스트가 '기타'로 고른 접수는 어느 채널도 메우지 않고 따로 알린다.
 *   → 한 채널의 남는 접수(직접예약·재접수 등)가 다른 채널의 미접수를 가리지 않게 하기 위함. 대신 채널을 잘못 고른 접수 때문에 실제보다 많게 나올 수 있다.
 *   그래서 문구는 '최소 N건'이 아니라 '확인 필요 N건'으로 쓰고, 직원이 사유를 적고 확인하게 한다.
 * 운영일: 한국 시간 03:00 에 바뀐다(00~03시 늦은 도착 접수도 전날 체크인으로 센다). 경고는 19:00~다음 날 03:00 에만 보인다.
 * 확인 기록: checkinGapAcks/{자동 id} 에 새 문서로만 쌓는다(수정·삭제 불가, 점장만 삭제). 규칙: docs/firestore-checkin-gap-acks-rules.txt
 *   확인하면 경고가 사라지지 않고 회색 한 줄(누가·몇 시·사유)로 남는다. 확인한 건수보다 미접수가 늘면 다시 빨간색.
 *   ↑ 이 건수 단위 기록은 2027-01-01 부터 새로 만들지 않는다(이미 있는 기록·새로고침 전 화면이 남긴 기록은 계속 인정).
 * 항목별 확인(2027-01-01 보스 요청): 창의 항목(예약·짝 못 찾은 접수)마다 '확인했음(사유 적기)'. 기록은 checkinItemAcks/{자동 id}, 규칙 docs/firestore-checkin-item-acks-rules.txt
 *   부족한 채널의 예약 중 같은 채널 접수가 확인되지 않은 항목(how 가 same 이 아닌 것)을 모두 확인하면 경고가 회색으로 바뀐다. 이미 '접수함'이거나 짝 없는 접수는 눌러도 되고 안 눌러도 된다.
 *   확인 뒤 상태가 더 나빠지면(예: 연결됐던 접수가 사라짐) 그 확인은 효력을 잃고 다시 확인하게 한다. 확인 취소(삭제)는 점장만.
 *   기록에는 고객명을 넣지 않는다(예약 접수번호 또는 접수 문서 id 만).
 * 비상알림(2026-12-13 보스 요청): 19:00 이후 콘솔이 열려 있는 기기에서 미접수가 있고 아직 확인이 끝나지 않았으면 화면을 덮는 창을 띄운다(소리·진동·화면이 가려져 있으면 브라우저 알림).
 *   기기별(localStorage, 운영일 단위)로 한 번 띄우고, 창을 닫으면 30분 뒤 1회만 다시 띄운다. 미접수가 늘면 즉시 다시 띄운다. 필요한 항목이 모두 확인되면 모든 기기에서 닫힌다.
 *   창은 Esc·바깥 클릭으로 닫히지 않는다(작은 '30분 뒤 다시 알림' 버튼으로만 닫힘). 잠금·백그라운드 모바일은 타이머가 멈추므로 화면을 다시 켜는 순간(visibilitychange)에 판정한다.
 * 항목별 창(2027-01-01 보스 요청): 부족한 채널의 예약을 한 건씩 펼쳐, 이름(또는 전화번호)이 맞는 접수가 있는지 보여 준다(matchDetail).
 *   이름 대조는 참고용이다. 경고 건수에는 영향을 주지 않는다.
 *   예약은 영문·접수는 한글인 경우가 많아, 로마자로 바꿔 비슷하면 '추정'으로만 표시한다. 후보가 둘 이상이면 연결하지 않는다.
 * 실패 대비: 구독 오류 → '계산하지 못함' 경고로 표시(조용히 0으로 보이지 않게). 예약 수집이 멈췄으면 문구에 함께 알린다.
 * index.html 이 로그인 뒤 동적으로 불러온다. 이 파일이 없거나 오류여도 다른 기능은 그대로 동작해야 한다(import 문 없음, Firestore 함수는 주입).
 * 클릭 속성은 data-cg 만 쓴다(index.html 의 data-act 와 분리). '오늘 예약 보기'만 index.html 의 data-act="cgrsv" 를 쓴다.
 */
export const SHOW_FROM_H = 19;     // 경고 표시 시작(한국 시간)
export const DAY_SHIFT_H = 3;      // 운영일 경계: 03:00
export const REASON_MIN = 2, REASON_MAX = 200;

const fDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
const fHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', hourCycle: 'h23' });
const fClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fStamp = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** 연월일 시각: 2027.01.01 08:40 (한국 시간). 값이 없으면 빈 문자열 */
export const stamp = v => { const t = msOf(v); if (!t) return ''; const p = Object.fromEntries(fStamp.formatToParts(new Date(t)).map(x => [x.type, x.value])); return `${p.year}.${p.month}.${p.day} ${p.hour}:${p.minute}`; };
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const msOf = v => !v ? 0 : typeof v.toMillis === 'function' ? v.toMillis() : v instanceof Date ? v.getTime() : typeof v === 'number' ? v : 0;

/** 운영일(YYYY-MM-DD): 한국 시간에서 3시간 뺀 날짜 */
export const opDay = (now = Date.now()) => fDay.format(new Date(now - DAY_SHIFT_H * 3600e3));
/** 경고 표시 시간대인가: 한국 시간 19:00 ~ 다음 날 02:59 */
export const inWindow = (now = Date.now()) => +fHour.format(new Date(now - DAY_SHIFT_H * 3600e3)) >= SHOW_FROM_H - DAY_SHIFT_H;

/** 채널 이름 → 비교 묶음. 예약(호텔스토리)과 접수(게스트 폼)의 표기가 달라서 같은 묶음으로 맞춘다.
 *  웹베즈(자사 홈페이지 예약)는 게스트가 '직접예약'을 고르므로 같은 묶음. 모르는 이름은 '기타'(어느 채널도 메우지 않음). */
const CH = [
  ['trip', '트립닷컴', /trip|트립|ctrip/i],
  ['agoda', '아고다', /agoda|아고다/i],
  ['yeogi', '여기어때', /여기어때|yeogi|goodchoice/i],
  ['yanolja', '야놀자', /야놀자|yanolja/i],
  ['booking', '부킹닷컴', /booking|부킹/i],
  ['expedia', '익스피디아', /expedia|익스피디아/i],
  ['direct', '직접·홈페이지', /직접|웹베즈|홈페이지|전화/i]
];
export function chanKey(name) {
  const s = String(name || '').trim();
  for (const [k, , re] of CH) if (re.test(s)) return k;
  return 'other';
}
const chanLabel = k => (CH.find(c => c[0] === k) || [k, '기타'])[1];
const digits = v => String(v || '').replace(/\D/g, '');

/** 수동 일정변경(2026-12-20): 호텔스토리에서 담당자가 일정을 직접 바꾸면 변경 메일이 오지 않는다. 콘솔에서 입력한 새 날짜는
 *  manualCheckIn/manualCheckOut 에 따로 있고, 입력 당시 체크인(manualFrom)이 지금 checkIn 과 같을 때만 유효하다.
 *  그 뒤 호텔스토리 메일이 checkIn 을 바꾸면 자동으로 무시된다(메일 우선). index.html 의 effDates 와 같은 규칙이어야 한다. */
export const effCheckIn = r => (r && r.manualCheckIn && r.manualCheckOut && r.manualFrom === r.checkIn) ? r.manualCheckIn : (r && r.checkIn);
/** 운영일 예약: 저장된 체크인이 그 날인 건(A)과 수동 체크인이 그 날인 건(B)을 합치고, 유효 체크인이 운영일인 것만 남긴다. */
export function mergeRsv(a, b, day, gone) {
  const m = new Map();   // gone: 호텔스토리에서 중복 입력으로 삭제했다고 기록된 접수번호(rsvDupAcks, 삭제 메일이 오지 않아 콘솔에 남아 있다) — 집계에서 뺀다
  for (const r of [...(a || []), ...(b || [])]) if (r && r.id != null && effCheckIn(r) === day && !(gone && gone.has(r.id))) m.set(r.id, r);
  return [...m.values()];
}

/** 미접수 계산. rsv: reservations 문서들, gl: guestLogs 문서들(같은 운영일) */
export function computeGap(rsv, gl) {
  const R = {}, G = {};
  let rTotal = 0, gTotal = 0, dup = 0, other = 0;
  for (const r of rsv || []) {
    if (!r || r.status === 'CANCELLED') continue;
    const k = chanKey(r.channel); R[k] = (R[k] || 0) + 1; rTotal++;
  }
  const seen = new Set();
  for (const x of gl || []) {
    if (!x || x.kind !== 'checkin' || x.mergedInto) continue;
    const p = digits(x.phone);
    if (p.length >= 8) { if (seen.has(p)) { dup++; continue; } seen.add(p); }   // 같은 번호로 다시 낸 접수(재접수·객실별 접수)는 1건
    const k = chanKey(x.channel); gTotal++;
    if (k === 'other') { other++; continue; }
    G[k] = (G[k] || 0) + 1;
  }
  const rows = CH.map(([k]) => k).filter(k => R[k] || G[k]).map(k => ({ key: k, label: chanLabel(k), rsv: R[k] || 0, got: G[k] || 0, short: Math.max(0, (R[k] || 0) - (G[k] || 0)) }));
  const gap = rows.reduce((a, r) => a + r.short, 0);
  return { gap, rows, rTotal, gTotal, dup, other };
}
/* ───────── 이름 대조(항목별 창 전용, 순수 함수) ───────── */
const NO_NAME = new Set(['없음', '미입력', '미기재']);
const nameTokens = v => String(v || '').normalize('NFC').replace(/\([^)]*\)/g, ' ').toLowerCase().replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(Boolean);
/** 비교용 이름 키들. 아고다처럼 성·이름 순서가 바뀐 표기도 맞도록 돌려 붙인 것까지 만든다. */
export function nameKeys(v) {
  const t = nameTokens(v), all = t.join('');
  if (all.length < 2 || NO_NAME.has(all)) return [];
  return [...new Set([all, [...t.slice(-1), ...t.slice(0, -1)].join(''), [...t.slice(1), ...t.slice(0, 1)].join('')])];
}
const RR_I = ['g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h'];
const RR_V = ['a', 'ae', 'ya', 'yae', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'wae', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i'];
const RR_F = ['', 'k', 'k', 'k', 'n', 'n', 'n', 't', 'l', 'k', 'm', 'l', 'l', 'l', 'l', 'l', 'm', 'p', 'p', 't', 't', 'ng', 't', 't', 'k', 't', 'p', 't'];
const roman = s => [...s].map(c => { const n = c.charCodeAt(0) - 0xAC00; return n < 0 || n > 11171 ? '' : RR_I[Math.floor(n / 588)] + RR_V[Math.floor(n % 588 / 28)] + RR_F[n % 28]; }).join('');
/** 사람마다 다른 로마자 표기(수 su/soo, 영 yeong/young, 현 hyeon/hyun …)를 한 모양으로 뭉갠다 */
const loose = s => s.replace(/eo|eu|oo|ou/g, 'u').replace(/ee|ui/g, 'i').replace(/ae|ai/g, 'e').replace(/wu/g, 'u').replace(/sh/g, 's').replace(/ch/g, 'j')
  .replace(/g/g, 'k').replace(/d/g, 't').replace(/b/g, 'p').replace(/r/g, 'l').replace(/(.)\1+/g, '$1');
const SURNAME = { 이: 'lee yi rhee', 박: 'park pak', 최: 'choi', 정: 'jung chung', 임: 'lim im', 림: 'lim', 오: 'oh', 유: 'yoo ryu', 류: 'yoo ryu', 노: 'noh roh', 우: 'woo', 구: 'koo', 안: 'ahn', 전: 'jun chun', 고: 'koh', 손: 'sohn', 백: 'paik baik', 허: 'hur huh', 곽: 'kwak', 나: 'na ra', 지: 'jee', 엄: 'um', 여: 'yeo', 조: 'cho', 주: 'joo' };
const isHangul = s => /^[가-힣]+$/.test(s), isLatin = s => /^[a-z]+$/.test(s);
/** 한글 이름과 영문 이름이 같은 사람일 수 있는가(추정). 성 표기와 이름 소리가 모두 맞아야 한다. */
export function romanAlike(a, b) {
  let ko = nameTokens(a).join(''), en = nameTokens(b);
  if (!isHangul(ko)) { ko = nameTokens(b).join(''); en = nameTokens(a); }
  if (!isHangul(ko) || ko.length < 2 || ko.length > 4 || en.length < 2 || !en.every(isLatin)) return false;
  const sur = new Set([roman(ko[0]), ...(SURNAME[ko[0]] || '').split(' ')].filter(Boolean).map(loose)), given = loose(roman(ko.slice(1)));
  const fit = (s, g) => sur.has(loose(s)) && loose(g.join('')) === given;
  return fit(en[0], en.slice(1)) || fit(en[en.length - 1], en.slice(0, -1));
}
/** 부족한 채널의 예약마다 맞는 접수를 찾는다.
 *  반환 list[]: { key, label, rsv, got, short, items:[{ r, how, g, n }] }, left: 어느 예약과도 못 맞춘 접수
 *  how: none(못 찾음) | multi(같은 이름 접수가 있으나 이미 다른 예약과 짝지어짐) | maybe(로마자 추정) | cross(다른 채널·기타로 접수) | same(같은 채널 접수) */
const HOW = ['none', 'multi', 'maybe', 'cross', 'same'];
export function matchDetail(rsv, gl) {
  const c = computeGap(rsv, gl), short = new Map(c.rows.filter(r => r.short > 0).map(r => [r.key, r]));
  const logs = (gl || []).filter(x => x && x.kind === 'checkin').sort((a, b) => msOf(a.receivedAt) - msOf(b.receivedAt));
  // 합쳐진 접수·같은 전화번호 접수는 한 묶음으로 본다(computeGap 이 1건으로 세는 것과 같게). 이름은 묶음 안의 것을 모두 비교한다.
  const byId = new Map(logs.map(x => [x.id, x])), byPhone = new Map(), groups = new Map();
  const rootOf = x => { const seen = new Set(); while (x.mergedInto && byId.has(x.mergedInto) && !seen.has(x.id)) { seen.add(x.id); x = byId.get(x.mergedInto); } return x; };
  for (const x of logs) {
    let root = rootOf(x); const p = digits(root.phone);
    if (p.length >= 8) { if (byPhone.has(p)) root = byPhone.get(p); else byPhone.set(p, root); }
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(x);
  }
  const G = [...groups].map(([main, all]) => ({ main, all, key: chanKey(main.channel), names: new Set(all.flatMap(x => nameKeys(x.guestName))), phones: new Set(all.map(x => digits(x.phone)).filter(p => p.length >= 8)), used: false }));
  const items = (rsv || []).filter(r => r && r.status !== 'CANCELLED').map(r => ({ r, key: chanKey(r.channel), keys: nameKeys(r.guestName), phone: digits(r.phone), how: '', g: null }));
  const exact = (i, g) => i.keys.some(k => g.names.has(k)) || (i.phone.length >= 8 && g.phones.has(i.phone));
  const alike = (i, g) => g.all.some(x => romanAlike(i.r.guestName, x.guestName));
  const pair = (i, g, how) => { i.how = how; i.g = g.main; i.n = g.all.length; g.used = true; };
  for (const sameCh of [true, false]) for (const i of items) { if (i.how) continue; const g = G.find(g => !g.used && (g.key === i.key) === sameCh && exact(i, g)); if (g) pair(i, g, sameCh ? 'same' : 'cross'); }
  for (const sameCh of [true, false]) {
    const open = items.filter(i => !i.how), free = G.filter(g => !g.used);   // 서로 유일한 짝일 때만 추정으로 연결
    for (const i of open) { const hit = free.filter(g => (g.key === i.key) === sameCh && alike(i, g)); if (hit.length === 1 && open.filter(o => (hit[0].key === o.key) === sameCh && alike(o, hit[0])).length === 1) pair(i, hit[0], 'maybe'); }
  }
  for (const i of items) if (!i.how) { const g = G.find(g => g.used && (exact(i, g) || alike(i, g))); i.how = g ? 'multi' : 'none'; if (g) { i.g = g.main; i.n = g.all.length; } }
  const surplus = new Set(c.rows.filter(r => r.got > r.rsv).map(r => r.key));
  return {
    c,
    list: [...short.values()].map(s => ({ ...s, items: items.filter(i => i.key === s.key).sort((a, b) => HOW.indexOf(a.how) - HOW.indexOf(b.how)).map(({ r, how, g, n }) => ({ r, how, g, n })) })).sort((a, b) => HOW.indexOf((a.items[0] || {}).how) - HOW.indexOf((b.items[0] || {}).how)),   // 못 찾은 예약이 있는 채널을 위로
    left: G.filter(g => !g.used && (g.key === 'other' || short.has(g.key) || surplus.has(g.key))).map(g => g.main)
  };
}
/** 예약이 언제 들어왔는가. 콘솔에는 마지막 메일 시각(lastEventAt)과 접수일(receiptDate, 날짜만)이 있다.
 *  신규 그대로면 마지막 메일 = 예약 메일. 그 뒤 변경됐으면 예약은 날짜까지만 알 수 있어 변경 시각을 따로 적는다. */
export function rsvWhen(r) {
  const at = stamp(r.lastEventAt), day = String(r.receiptDate || '').replace(/-/g, '.');
  if (r.status === 'NEW' && at) return `예약 ${at}`;
  return [day && `예약 ${day}`, at && `${r.status === 'CHANGED' ? '변경' : '마지막 메일'} ${at}`].filter(Boolean).join(' · ') || '예약 시각 모름';
}
/** 이 항목에 유효한 확인 기록(가장 최근 것). 확인 뒤 상태가 더 나빠졌으면 null */
export function itemAck(acks, kind, id, state) {
  const last = latestAck((acks || []).filter(a => a.kind === kind && a.item === id));
  return last && (kind === 'log' || HOW.indexOf(state) >= HOW.indexOf(last.state)) ? last : null;
}
/** 경고를 끄려면 확인해야 하는 예약 항목: 부족한 채널에서 같은 채널 접수가 확인되지 않은 것 */
export function pendingItems(m, acks) {
  const need = m.list.flatMap(x => x.items).filter(i => i.how !== 'same');
  return { need: need.length, left: need.filter(i => !itemAck(acks, 'rsv', i.r.id, i.how)).length };
}
/** 비상알림 등에 쓰는 한 줄 요약: "트립닷컴 5/3, 여기어때 2/1" (예약/접수, 부족한 채널만) */
export const detailOf = c => c.rows.filter(r => r.short > 0).map(r => `${r.label} ${r.rsv}/${r.got}`).join(', ').slice(0, 300);

/** 오늘 확인 기록 중 가장 최근 것 */
export const latestAck = acks => [...(acks || [])].sort((a, b) => msOf(b.at) - msOf(a.at))[0] || null;
/** 경고 상태: none(미접수 없음) | open(빨간 경고) | acked(확인됨, 회색) */
export function gapState(gap, acks) {
  if (!(gap > 0)) return { kind: 'none' };
  const last = latestAck(acks);
  if (last && Number(last.gap) >= gap) return { kind: 'acked', ack: last };
  return { kind: 'open', prev: last };
}
/** 전체 상태: 건수 단위 기록(gapState)이 유효하거나, 필요한 항목이 모두 확인됐으면 acked */
export function alertState(m, dayAcks, itemAcks) {
  const st = gapState(m.c.gap, dayAcks); if (st.kind !== 'open') return st;
  const p = pendingItems(m, itemAcks);
  return p.need > 0 && p.left === 0 ? { kind: 'acked', items: p.need, ack: latestAck(itemAcks) } : { ...st, ...p };
}
export function validateReason(t) {
  const s = String(t || '').trim();
  if (s.length < REASON_MIN) return '확인한 내용을 2자 이상 적어 주세요.';
  if (s.length > REASON_MAX) return `사유는 ${REASON_MAX}자까지입니다.`;
  if (/(01\d[- .]?\d{3,4}[- .]?\d{4})/.test(s)) return '전화번호는 적지 말아 주세요.';
  return '';
}

/** 비상알림을 띄울지 판정(순수 함수).
 *  rec: 이 기기의 오늘 기록 {shownAt, dismissedAt, gap, reshown} (없으면 null).
 *  반환: 'show' | 'none'. 창을 닫아야 하는 경우(확인됨·미접수 0·시간대 밖)는 stateKind 로 호출 쪽이 처리한다. */
export const REMIND_MIN = 30;
export function decideEmergency({ inWin, stateKind, gap, rec, now }) {
  if (!inWin || stateKind !== 'open' || !(gap > 0)) return 'none';
  if (!rec || !rec.shownAt) return 'show';
  if (gap > (rec.gap || 0)) return 'show';                                   // 미접수가 늘면 즉시
  if (rec.dismissedAt && !rec.reshown && now - rec.dismissedAt >= REMIND_MIN * 60000) return 'show';   // 닫은 뒤 30분, 1회만
  return 'none';
}
const REC_KEY = day => 'cgEmg:' + day;
const recGet = day => { try { return JSON.parse(localStorage.getItem(REC_KEY(day)) || 'null'); } catch { return null; } };
const recSet = (day, r) => { try { localStorage.setItem(REC_KEY(day), JSON.stringify(r)); } catch { } };

const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5 2.5 20h19L12 3.5Z"/><path d="M12 10v4.5M12 17.5v.01"/></svg>';
const ICON_OK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
const QUICK = {
  none: ['게스트에게 연락함, 도착 후 접수 예정', '늦은 도착 예정(예약 메모 확인)', '노쇼 예상', '직접 대면 체크인 처리함', '다른 이름으로 접수한 것 확인함'],
  multi: ['객실 여러 개 예약, 접수는 한 번만 함', '게스트에게 연락함, 도착 후 접수 예정', '중복 예약으로 확인함'],
  maybe: ['같은 사람으로 확인함', '다른 사람으로 확인, 게스트에게 연락함'],
  cross: ['채널을 잘못 고른 접수로 확인함', '다른 예약의 접수로 확인, 게스트에게 연락함'],
  same: ['접수 내용 확인함'],
  log: ['예약 확인함', '직접예약 손님으로 확인함', '다른 이름으로 예약한 손님으로 확인함']
};

const STYLE = `
.banner.cg-mute{padding:9px 16px;font-size:13px;box-shadow:none;opacity:.9}
.banner.cg .cg-sub{display:block;margin-top:2px;font-size:13px;opacity:.92}
.banner.cg .cg-btns{display:flex;gap:8px;flex-wrap:wrap}
.cg-num{font-variant-numeric:tabular-nums}
@media (max-width:560px){.banner.cg{flex-wrap:wrap}.banner.cg .grow{flex-basis:calc(100% - 40px)}.banner.cg .cg-btns{margin-left:32px}}
dialog.cg-dlg{width:min(520px,calc(100% - 24px));max-height:calc(100% - 24px);padding:22px}
.cg-dlg h2{font:600 18px/1.35 var(--disp);margin:0 0 6px}
.cg-dlg p{margin:0 0 10px;font-size:14px;color:var(--ink2)}
.cg-chips{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 10px}
.cg-chips button{min-height:34px;padding:0 12px;border-radius:999px;border:1px solid var(--line);background:var(--surface2);color:var(--ink);font-size:13px}
.cg-in{width:100%;min-height:80px;padding:10px 13px;border-radius:13px;border:1px solid var(--line);background:var(--surface2);font:inherit;color:var(--ink);resize:vertical}
.cg-err{min-height:1.4em;margin:8px 0 0;color:var(--rust-ink);font-size:13.5px;font-weight:700}
.cg-act{display:flex;gap:8px;justify-content:flex-end;margin-top:10px}
.cg-b{min-height:44px;padding:0 18px;border-radius:999px;border:0;background:var(--sea);color:var(--on-sea);font-weight:700;font-size:14px}
.cg-b.ghost{background:var(--surface2);color:var(--ink);box-shadow:inset 0 0 0 1.5px var(--line)}
.cg-b[disabled]{opacity:.5;cursor:not-allowed}
.banner.cg.cg-new{animation:cg-in .5s ease-out}
@keyframes cg-in{from{transform:translateY(-6px);opacity:.3}to{transform:none;opacity:1}}
@media (prefers-reduced-motion:reduce){.banner.cg.cg-new{animation:none}}
dialog.cg-emg{width:min(480px,calc(100% - 24px));max-height:calc(100% - 24px);padding:26px 24px 20px;border:0;border-radius:24px;background:var(--surface);color:var(--ink);box-shadow:0 0 0 3px var(--rust),0 24px 70px rgba(0,0,0,.5)}
dialog.cg-emg::backdrop{background:rgba(120,20,14,.55);backdrop-filter:blur(3px)}
.cg-emg .cg-eh{display:flex;gap:12px;align-items:center;color:var(--rust-ink)}
.cg-emg .cg-eh svg{width:30px;height:30px;flex:none}
.cg-emg h2{font:700 21px/1.3 var(--disp);margin:0}
.cg-emg .cg-en{font:700 56px/1 var(--disp);color:var(--rust);margin:14px 0 4px;font-variant-numeric:tabular-nums}
.cg-emg p{margin:6px 0;font-size:14.5px;line-height:1.5}
.cg-emg .cg-es{color:var(--ink2);font-size:13.5px}
.cg-emg .cg-act{flex-direction:column;align-items:stretch;gap:10px;margin-top:16px}
.cg-emg .cg-b.big{background:var(--rust);color:var(--on-rust);min-height:52px;font-size:16px}
.cg-emg .cg-later{align-self:center;min-height:36px;padding:0 14px;border:0;background:transparent;color:var(--ink2);font-size:13px;text-decoration:underline}
.cg-emg:not([open]){display:none}
.cg-emg[open]{animation:cg-pop .35s ease-out}
@keyframes cg-pop{from{transform:scale(.96);opacity:0}to{transform:none;opacity:1}}
@media (prefers-reduced-motion:reduce){.cg-emg[open]{animation:none}}
dialog.cg-det{width:min(640px,calc(100% - 24px));max-height:calc(100dvh - 24px);padding:0;overflow:hidden}
.cg-det[open]{display:flex;flex-direction:column}
.cg-det .cg-dh{padding:22px 22px 12px}
.cg-det .cg-db{flex:1 1 auto;min-height:0;overflow:auto;padding:0 22px 8px}
.cg-det .cg-act{margin:0;padding:12px 22px 18px;border-top:1px solid var(--line)}
.cg-det h3{font:600 15px/1.4 var(--body);margin:14px 0 8px}
.cg-det h3 small{font-weight:400;color:var(--ink2);font-size:13px;margin-left:6px}
.cg-det ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.cg-det li{border-radius:14px;background:var(--surface2);padding:11px 14px;font-size:13.5px;line-height:1.5;overflow-wrap:anywhere}
.cg-det li.cg-none{background:var(--rust-t);color:var(--rust-ink)}
.cg-det li.cg-multi,.cg-det li.cg-maybe{background:var(--amber-t);color:var(--amber-ink)}
.cg-det .cg-who{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:baseline;justify-content:space-between}
.cg-det .cg-who b{font-size:16px}
.cg-det .cg-st{font-weight:700;font-size:13px}
.cg-det .cg-ln{display:block}
.cg-det .cg-row{display:flex;gap:12px;align-items:center;justify-content:space-between}
.cg-det .cg-row>div{min-width:0;flex:1 1 auto}
.cg-det .cg-ok{flex:none;min-height:44px;padding:5px 14px;border-radius:14px;border:0;background:var(--sea);color:var(--on-sea);font:700 13.5px/1.3 var(--body);text-align:center}
.cg-det .cg-ok small{display:block;font-weight:500;font-size:12px}
.cg-det .cg-ok.opt{background:transparent;color:var(--ink);box-shadow:inset 0 0 0 1.5px var(--line)}
.cg-det .cg-done{margin-top:8px;padding-top:8px;border-top:1px solid var(--line);color:var(--ink);display:flex;gap:10px;align-items:center;justify-content:space-between}
.cg-det li.cg-acked{background:var(--surface2);color:var(--ink)}
.cg-det .cg-undo{flex:none;min-height:36px;padding:0 10px;border:0;background:transparent;color:var(--ink2);font-size:13px;text-decoration:underline}
.cg-det .cg-tel{display:inline-flex;align-items:center;min-height:36px;color:inherit;font-weight:700;text-decoration:underline;text-underline-offset:3px}
@media (max-width:560px){.cg-det .cg-act{flex-wrap:wrap}.cg-det .cg-act .cg-b{flex:1 1 auto}}
`;

/**
 * @param {object} ctx
 * @param {object} ctx.db  Firestore 인스턴스
 * @param {object} ctx.fs  firebase-firestore 모듈
 * @param {() => object|null} ctx.me  현재 직원 {uid,name,role}
 * @param {(msg:string, ms?:number) => void} ctx.toast
 * @param {() => void} ctx.refresh  콘솔 상단 경고 다시 그리기
 * @param {() => boolean} ctx.collectorOk  예약 수집기 정상 여부(hbState().ok)
 * @param {() => boolean} [ctx.ready]  콘솔 본 화면이 열렸는가(근무 시작 버튼을 누른 뒤). 비상알림은 이때부터만.
 * @param {() => void} [ctx.fx]  비상알림 효과음·화면 반짝임(콘솔의 chime('urgent')·sweep). 없으면 소리 없이 창만.
 * @param {() => number} [ctx.now]  시험용 현재 시각
 */
export function start(ctx) {
  const { db, fs, toast } = ctx;
  const now = () => (ctx.now ? ctx.now() : Date.now());
  const S = { day: '', rsv: null, gl: null, acks: [], acksLoaded: false, items: [], itemsLoaded: false, err: {}, busy: false, shownOpen: false };
  let unsubs = [], dead = false;

  const style = document.createElement('style'); style.id = 'cg-style'; style.textContent = STYLE; document.head.appendChild(style);
  const dlg = document.createElement('dialog'); dlg.className = 'cg-dlg'; dlg.setAttribute('aria-label', '체크인 미접수 확인'); document.body.appendChild(dlg);

  const emg = document.createElement('dialog'); emg.className = 'cg-emg'; emg.setAttribute('role', 'alertdialog'); emg.setAttribute('aria-labelledby', 'cg-emg-t'); document.body.appendChild(emg);
  emg.addEventListener('cancel', e => e.preventDefault());   // Esc 로 닫지 않는다

  const det = document.createElement('dialog'); det.className = 'cg-dlg cg-det'; det.setAttribute('aria-labelledby', 'cg-det-t'); document.body.appendChild(det);
  det.addEventListener('close', () => { if (!dead) evalEmg(); });   // 보는 동안 미뤄 둔 비상알림을 이때 판정

  const safeRefresh = () => { if (dead) return; try { renderDet(); } catch (e) { console.error('[checkin-gap] detail', e); } try { ctx.refresh(); } catch (e) { console.error('[checkin-gap] refresh', e); } try { evalEmg(); } catch (e) { console.error('[checkin-gap] emergency', e); } };
  const fail = key => e => { console.error('[checkin-gap]', key, e); S.err[key] = true; safeRefresh(); };
  const read = d => ({ ...d.data({ serverTimestamps: 'estimate' }), id: d.id });

  function subscribe() {
    unsubs.splice(0).forEach(f => { try { f(); } catch (e) { console.error(e); } });
    S.day = opDay(now()); S.rsv = null; S.rsvA = null; S.rsvB = null; S.dupDel = new Set(); S.gl = null; S.acks = []; S.acksLoaded = false; S.items = []; S.itemsLoaded = false; S.err = {};
    const day = S.day;
    try {
      const comb = () => { if (S.rsvA && S.rsvB) { S.rsv = mergeRsv(S.rsvA, S.rsvB, day, S.dupDel); delete S.err.rsv; } safeRefresh(); };
      unsubs.push(fs.onSnapshot(fs.query(fs.collection(db, 'reservations'), fs.where('checkIn', '==', day)),
        s => { if (day !== S.day) return; S.rsvA = s.docs.map(read); comb(); }, fail('rsv')));
      // 중복 입력 삭제 기록. 못 읽으면 삭제 반영 없이(=예약이 더 많게, 안전한 쪽) 계산한다.
      unsubs.push(fs.onSnapshot(fs.collection(db, 'rsvDupAcks'),
        s => { S.dupDel = new Set(s.docs.map(read).filter(a => a.resolution === 'deleted' && a.deletedId).map(a => a.deletedId)); comb(); }, e => { console.error('[checkin-gap] dupAcks', e); S.dupDel = new Set(); comb(); }));
      // 수동 일정변경으로 오늘로 옮겨 온 건. 이 조회가 실패하면 '계산하지 못함'으로 보인다(조용히 빠지지 않게).
      unsubs.push(fs.onSnapshot(fs.query(fs.collection(db, 'reservations'), fs.where('manualCheckIn', '==', day)),
        s => { if (day !== S.day) return; S.rsvB = s.docs.map(read); comb(); }, fail('rsv')));
      unsubs.push(fs.onSnapshot(fs.query(fs.collection(db, 'guestLogs'), fs.where('checkin', '==', day)),
        s => { if (day !== S.day) return; S.gl = s.docs.map(read); delete S.err.gl; safeRefresh(); }, fail('gl')));
      unsubs.push(fs.onSnapshot(fs.query(fs.collection(db, 'checkinGapAcks'), fs.where('day', '==', day)),
        s => { if (day !== S.day) return; S.acks = s.docs.map(read); S.acksLoaded = true; delete S.err.acks; safeRefresh(); }, fail('acks')));
      unsubs.push(fs.onSnapshot(fs.query(fs.collection(db, 'checkinItemAcks'), fs.where('day', '==', day)),
        s => { if (day !== S.day) return; S.items = s.docs.map(read); S.itemsLoaded = true; delete S.err.items; safeRefresh(); }, fail('items')));
    } catch (e) { fail('rsv')(e); }
  }
  subscribe();
  // 19:00 이 되거나 운영일(03:00)이 바뀌면 다시 계산·구독
  let lastWin = inWindow(now());
  const timer = setInterval(() => {
    if (dead) return;
    if (opDay(now()) !== S.day) { subscribe(); safeRefresh(); return; }
    const w = inWindow(now()); if (w !== lastWin) { lastWin = w; safeRefresh(); }
    evalEmg();
  }, 30000);
  const onVis = () => { if (!document.hidden) evalEmg(); };   // 잠금·백그라운드에서 돌아온 순간 판정
  document.addEventListener('visibilitychange', onVis); window.addEventListener('pageshow', onVis);

  const match = () => (S.rsv && S.gl ? matchDetail(S.rsv, S.gl) : null);
  const acksReady = () => S.acksLoaded && S.itemsLoaded && !S.err.acks && !S.err.items;

  /* ───────── 항목별 창 ───────── */
  const clock = v => (msOf(v) ? fClock.format(new Date(msOf(v))) : '');
  const join = a => a.filter(Boolean).map(esc).join(' · ');
  const tel = v => { const p = String(v || '').replace(/[^0-9+]/g, ''); return p.length >= 8 ? `<a class="cg-tel" href="tel:${esc(p)}">${esc(v)}</a>` : ''; };
  const glLine = (g, n) => join([`접수 ${stamp(g.receivedAt) || '시각 모름'}`, g.guestName || '이름 없음', `채널 '${g.channel || '미입력'}'`, n > 1 && `같은 손님 접수 ${n}번`, (g.rooms || []).length && `${g.rooms.join(', ')}호`]);
  /** 항목 오른쪽 버튼과, 확인한 뒤 아래에 남는 기록 */
  const okBtn = (kind, id, opt) => (acksReady() ? `<button type="button" class="cg-ok${opt ? ' opt' : ''}" data-cg="item" data-kind="${kind}" data-id="${esc(id)}">확인했음<small>사유 적기</small></button>` : '');
  const doneLine = a => `<div class="cg-done"><span><b>${esc(a.byName || '')}</b> ${stamp(a.at)} 확인: ${esc(a.reason || '')}</span>${(ctx.me() || {}).role === 'admin' ? `<button type="button" class="cg-undo" data-cg="undo" data-id="${esc(a.id)}">확인 취소</button>` : ''}</div>`;
  const li = (cls, name, status, lines, ack, btn) => `<li class="${cls}${ack ? ' cg-acked' : ''}"><div class="cg-row"><div><div class="cg-who"><b>${esc(name)}</b><span class="cg-st">${status}</span></div>${lines}</div>${ack ? '' : btn}</div>${ack ? doneLine(ack) : ''}</li>`;
  const ST = { none: '접수를 찾지 못함', multi: '같은 이름 접수는 있음', maybe: '접수한 것으로 추정', cross: '다른 채널로 접수함', same: '접수함' };
  const WHY = { multi: '그 접수는 이미 다른 예약과 짝지어졌습니다. 객실을 여러 개 예약한 손님인지 확인해 주세요.', maybe: '한글·영문 이름의 소리가 비슷해 연결했습니다. 같은 사람인지 확인해 주세요.' };
  function rsvLi({ r, how, g, n }) {
    const ack = itemAck(S.items, 'rsv', r.id, how), when = `<span class="cg-ln">${esc(rsvWhen(r))}</span>`, got = g ? `<span class="cg-ln">${glLine(g, n)}</span>` : '';
    const more = how === 'same' || how === 'cross' ? '' : `<span class="cg-ln">${join([r.roomType, r.nights && !r.manualCheckIn && `${r.nights}박`, Number(r.rooms) > 1 && `${r.rooms}실`, r.guestsText])}</span>
      <span class="cg-ln">${join([r.channelResNo && `채널예약번호 ${r.channelResNo}`, `접수번호 ${r.id}`])}</span>${r.request ? `<span class="cg-ln">고객요청: ${esc(r.request)}</span>` : ''}${WHY[how] ? `<span class="cg-ln">${WHY[how]}</span>` : ''}${tel(r.phone)}`;
    return li(`cg-${how}`, r.guestName || '(고객명 없음)', ST[how], when + got + more, ack, okBtn('rsv', r.id, how === 'same'));
  }
  const logLi = g => li('cg-log', g.guestName || '이름 없음', `채널 '${esc(g.channel || '미입력')}'`,
    `<span class="cg-ln">${join([`접수 ${stamp(g.receivedAt) || '시각 모름'}`, g.arrivalTime && `도착 ${g.arrivalTime}`, g.totalGuests && `${g.totalGuests}명`, (g.rooms || []).length && `${g.rooms.join(', ')}호`])}</span>${tel(g.phone)}`,
    itemAck(S.items, 'log', g.id, 'log'), okBtn('log', g.id, true));
  function detHtml() {
    const m = match(), c = m && m.c, foot = '<div class="cg-act"><button type="button" class="cg-b ghost" data-cg="det-close">닫기</button></div>';
    const wrap = (t, p, body) => `<div class="cg-dh"><h2 id="cg-det-t">${t}</h2><p style="margin:0">${p}</p></div><div class="cg-db" tabindex="0" role="region" aria-label="예약별 접수 대조">${body}</div>${foot}`;
    if (S.err.rsv || S.err.gl) return wrap('예약과 접수를 불러오지 못했습니다', '새로고침하면 다시 시도합니다.', '');
    if (!c) return wrap('불러오는 중입니다', '잠시만 기다려 주세요.', '');
    if (c.gap <= 0) return wrap('지금은 미접수가 없습니다', '그사이 접수가 들어왔거나 예약이 바뀌었습니다.', '');
    const all = m.list.flatMap(x => x.items), none = all.filter(i => i.how === 'none').length, soft = all.filter(i => i.how === 'multi' || i.how === 'maybe').length;
    const title = none ? `접수를 찾지 못한 예약 ${none}건${soft ? `, 직접 확인할 예약 ${soft}건` : ''}` : soft ? `직접 확인할 예약 ${soft}건` : '이름으로는 모두 접수가 있습니다';
    const lead = none || soft ? '이름과 전화번호로 대조한 결과입니다. 이름을 다르게 적은 손님은 접수했어도 못 찾을 수 있습니다.' : '게스트가 채널을 다르게 골라 미접수로 계산된 것으로 보입니다. 맞는지 보고 항목마다 확인해 주세요.';
    const st = alertState(m, S.acks, S.items), p = pendingItems(m, S.items);
    const prog = S.err.acks || S.err.items ? '확인 기록을 불러오지 못해 지금은 남길 수 없습니다. 새로고침해 주세요.' : !acksReady() ? '확인 기록을 불러오는 중입니다.' : st.kind === 'acked' ? '확인이 끝났습니다. 경고가 꺼졌습니다.' : `확인할 예약 ${p.need}건 중 ${p.need - p.left}건 완료. 모두 확인하면 경고가 꺼집니다.`;
    const body = `<p role="status"><b>${prog}</b></p>` + m.list.map(x => `<h3>${esc(x.label)}<small>예약 ${x.rsv}건 · 접수 ${x.got}건</small></h3><ul>${x.items.map(rsvLi).join('')}</ul>`).join('')
      + (m.left.length ? `<h3>예약과 짝을 못 찾은 접수<small>위 예약 손님인지 비교해 주세요</small></h3><ul>${m.left.map(logLi).join('')}</ul>` : '');
    return wrap(title, lead, body);
  }
  let detSig = '';
  function renderDet(first) {
    if (!first && !det.open) return;
    const h = detHtml(); if (!first && h === detSig) return;
    const top = first ? 0 : (det.querySelector('.cg-db') || {}).scrollTop || 0, act = document.activeElement, foc = !first && det.contains(act) && act.dataset.cg && (act.dataset.id ? `[data-cg="${act.dataset.cg}"][data-id="${CSS.escape(act.dataset.id)}"]` : `[data-cg="${act.dataset.cg}"]`);
    detSig = h; det.innerHTML = h;
    const b = det.querySelector('.cg-db'); if (b) b.scrollTop = top;
    if (foc) (det.querySelector(foc) || det.querySelector('[data-cg="det-close"]')).focus();
  }
  function openDet() {
    if (!ctx.me()) return;
    renderDet(true); if (!det.open) det.showModal();
    det.querySelector('[data-cg="det-close"]').focus();
  }

  /* ───────── 비상알림 ───────── */
  function fx(c) {
    try { ctx.fx && ctx.fx(); } catch (e) { console.error('[checkin-gap] fx', e); }
    try { if (navigator.vibrate) navigator.vibrate([300, 150, 300, 150, 300]); } catch { }
    try { if (document.hidden && 'Notification' in window && Notification.permission === 'granted') new Notification('호텔어라운드 체크인 미접수', { body: `오늘 체크인 미접수 ${c.gap}건, 퇴근 전에 확인해 주세요.`, tag: 'cg-emg', renotify: true }); } catch { }
  }
  function closeEmg() { if (emg.open) emg.close(); }
  function openEmg(c, day, reason) {
    const detail = detailOf(c);
    emg.innerHTML = `<div class="cg-eh">${ICON}<h2 id="cg-emg-t">비상알림 · 체크인 미접수</h2></div>
      <div class="cg-en" data-gap="${c.gap}">${c.gap}<span style="font-size:22px;margin-left:4px">건</span></div>
      <p><b>${esc(detail)}</b>${c.other ? ` · 채널 '기타' 접수 ${c.other}건` : ''}</p>
      <p class="cg-es">${reason === 'more' ? '미접수가 늘었습니다. ' : reason === 'again' ? '아직 확인 기록이 없습니다. ' : ''}항목마다 어떻게 처리했는지 남겨 주세요. 모두 확인해야 알림이 꺼집니다.</p>
      <div class="cg-act"><button type="button" class="cg-b big" data-cg="det">항목별로 확인하기</button>
      <button type="button" class="cg-later" data-cg="emg-later">${REMIND_MIN}분 뒤 다시 알림</button></div>`;
    if (!emg.open) emg.showModal();
    const rec = recGet(day) || {};
    recSet(day, { shownAt: Date.now(), dismissedAt: 0, gap: c.gap, reshown: reason === 'again' ? true : !!rec.reshown });
    fx(c);
    const b = emg.querySelector('[data-cg="det"]'); if (b) b.focus();
  }
  /** 지금 상태를 보고 비상알림을 띄우거나 닫는다(구독 변경·30초 타이머·화면 다시 보임 때 호출) */
  function evalEmg() {
    if (dead) return;
    const u = ctx.me(), m = match(), c = m && m.c;
    const ready = ctx.ready ? !!ctx.ready() : true;   // '근무 시작' 화면에서는 띄우지 않는다(시작 버튼을 가리면 소리·알림 허용을 못 받는다)
    const inWin = !!u && ready && inWindow(now()) && !S.err.rsv && !S.err.gl && S.acksLoaded && (S.itemsLoaded || !!S.err.items) && !!c;
    const st = inWin ? alertState(m, S.acks, S.items) : { kind: 'none' };
    if (st.kind !== 'open') { if (emg.open) closeEmg(); return; }   // 확인됨·미접수 0·시간대 밖 → 닫힘
    if (emg.open) {   // 이미 떠 있으면, 건수가 바뀐 경우만 숫자 갱신
      const n = emg.querySelector('.cg-en'); if (n && n.dataset.gap !== String(c.gap)) openEmg(c, S.day, 'more');
      return;
    }
    if (dlg.open || det.open) return;   // 사유 입력 중이거나 상세를 보는 중에는 방해하지 않는다
    const rec = recGet(S.day);
    const d = decideEmergency({ inWin, stateKind: st.kind, gap: c.gap, rec, now: now() });
    if (d === 'show') openEmg(c, S.day, !rec || !rec.shownAt ? 'first' : c.gap > (rec.gap || 0) ? 'more' : 'again');
  }
  function dismissEmg() {
    const day = S.day, rec = recGet(day) || {}; recSet(day, { ...rec, dismissedAt: Date.now() }); closeEmg();
  }

  function openAck({ kind, id }) {
    const m = match(); if (!m || !acksReady() || !ctx.me() || S.busy) return;
    const it = kind === 'rsv' ? m.list.flatMap(x => x.items).find(i => i.r.id === id) : null, g = kind === 'log' ? m.left.find(x => x.id === id) : null;
    if (!it && !g) return toast('그사이 목록이 바뀌었습니다. 다시 확인해 주세요.');
    const name = (it ? it.r.guestName : g.guestName) || '이름 없음', desc = it ? `${it.r.channel || ''} 예약 · ${ST[it.how]}` : `체크인 접수 · 채널 '${g.channel || '미입력'}'`;
    dlg.innerHTML = `<form method="dialog" class="cg-form">
      <h2>${esc(name)} 님, 확인한 내용을 남겨 주세요</h2>
      <p>${esc(desc)}<br>이름과 시각이 함께 남습니다.</p>
      <div class="cg-chips" role="group" aria-label="자주 쓰는 사유">${(QUICK[it ? it.how : 'log'] || []).map(q => `<button type="button" data-cg="quick">${esc(q)}</button>`).join('')}</div>
      <label class="sr" for="cg-reason">확인 내용</label>
      <textarea id="cg-reason" class="cg-in" maxlength="${REASON_MAX}" placeholder="예: 게스트에게 문자 보냄, 21시 도착 예정" required></textarea>
      <div class="cg-err" role="alert" id="cg-err"></div>
      <div class="cg-act"><button type="button" class="cg-b ghost" data-cg="cancel">취소</button><button type="submit" class="cg-b" id="cg-save">확인 기록 남기기</button></div>
    </form>`;
    S.target = { day: S.day, kind, item: id, state: it ? it.how : 'log' };   // 화면에서 본 상태 그대로 기록한다
    if (!dlg.open) dlg.showModal();
    dlg.querySelector('#cg-reason').focus();
  }
  async function saveAck(e) {
    e.preventDefault();
    if (S.busy) return;
    const u = ctx.me(), t = S.target; if (!u || !t) return;
    const ta = dlg.querySelector('#cg-reason'), errEl = dlg.querySelector('#cg-err'), btn = dlg.querySelector('#cg-save');
    const reason = (ta.value || '').trim(), msg = validateReason(reason);
    if (msg) { errEl.textContent = msg; ta.focus(); return; }
    if (t.day !== S.day) { errEl.textContent = '날짜가 바뀌어 저장하지 않았습니다. 창을 닫고 다시 확인해 주세요.'; return; }
    S.busy = true; btn.disabled = true; errEl.textContent = '';
    try {
      await fs.addDoc(fs.collection(db, 'checkinItemAcks'), { ...t, reason, by: u.uid, byName: u.name || '', at: fs.serverTimestamp() });
      if (S.target === t) dlg.close(); toast('확인 기록을 남겼습니다.');
    } catch (er) {
      console.error('[checkin-gap] save', er);
      errEl.textContent = er && er.code === 'permission-denied' ? '저장 권한이 없습니다. 새로고침 후 다시 시도해 주세요.' : '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.';
    } finally { S.busy = false; if (btn) btn.disabled = false; }
  }
  async function undoAck(id) {
    if ((ctx.me() || {}).role !== 'admin') return toast('확인 취소는 점장만 할 수 있습니다.');
    const a = S.items.find(x => x.id === id); if (!a || S.busy) return;
    if (!confirm(`${a.byName || ''}님의 확인 기록을 지웁니다. 지우면 되돌릴 수 없고, 이 항목을 다시 확인해야 합니다. 계속할까요?`)) return;
    S.busy = true;
    try { await fs.deleteDoc(fs.doc(db, 'checkinItemAcks', id)); toast('확인을 취소했습니다.'); }
    catch (er) { console.error('[checkin-gap] undo', er); toast('취소하지 못했습니다. 잠시 후 다시 시도해 주세요.'); }
    finally { S.busy = false; }
  }
  const onClick = e => {
    const t = e.target.closest('[data-cg]'); if (!t) return;
    const a = t.dataset.cg;
    if (a === 'item') openAck({ kind: t.dataset.kind, id: t.dataset.id });
    else if (a === 'undo') undoAck(t.dataset.id);
    else if (a === 'cancel') dlg.close();
    else if (a === 'det') openDet();
    else if (a === 'det-close') det.close();
    else if (a === 'emg-later') dismissEmg();
    else if (a === 'quick') { const ta = dlg.querySelector('#cg-reason'); if (ta) { ta.value = t.textContent; ta.focus(); } }
  };
  const onSubmit = e => { if (e.target.closest && e.target.closest('.cg-dlg')) saveAck(e); };
  dlg.addEventListener('close', () => { S.target = null; if (!dead) evalEmg(); });
  document.addEventListener('click', onClick);
  document.addEventListener('submit', onSubmit, true);

  return {
    /** 근무 시작 직후 등, 바로 다시 판정하고 싶을 때 */
    evaluate() { try { evalEmg(); } catch (e) { console.error('[checkin-gap] evaluate', e); } },
    /** 지금 상태(시험·미리보기용) */
    snapshot() { return { day: S.day, inWindow: inWindow(now()), calc: (match() || {}).c || null, acks: S.acks, items: S.items, err: { ...S.err } }; },
    /** 콘솔 상단 경고(HTML 문자열 배열) */
    banners() {
      const u = ctx.me(); if (!u || !inWindow(now())) return [];
      const go = `<button data-act="cgrsv" data-day="${esc(S.day)}">오늘 예약 보기</button>`;
      if (S.err.rsv || S.err.gl) return [`<div class="banner b-warn cg" role="alert">${ICON}<div class="grow"><b>오늘 체크인 미접수 건수를 계산하지 못했습니다.</b><span class="cg-sub">퇴근 전에 오늘 예약과 체크인 접수를 직접 대조해 주세요. 새로고침하면 다시 시도합니다.</span></div><div class="cg-btns">${go}</div></div>`];
      const m = match(), c = m && m.c; if (!c) return [];
      const st = alertState(m, S.acks, S.items);
      if (st.kind === 'none') { S.shownOpen = false; return []; }
      const who = t => `<button data-cg="det">${t}</button>`;
      const hbBad = ctx.collectorOk && !ctx.collectorOk();
      const parts = c.rows.filter(r => r.short > 0).map(r => `${esc(r.label)} 예약 <span class="cg-num">${r.rsv}</span>·접수 <span class="cg-num">${r.got}</span>`);
      const notes = [];
      if (c.other) notes.push(`채널을 '기타'로 고른 접수 ${c.other}건이 있어 실제 미접수는 더 적을 수 있습니다.`);
      if (hbBad) notes.push('예약 수집이 멈춰 있어 실제 미접수는 더 많을 수 있습니다.');
      if (st.kind === 'acked') {
        const a = st.ack, t = msOf(a.at);
        if (st.items) return [`<div class="banner b-info cg cg-mute">${ICON_OK}<div class="grow">체크인 미접수 <b class="cg-num">${c.gap}건</b> · 항목 ${st.items}건 모두 확인함 · 마지막 <b>${esc(a.byName || '')}</b> ${t ? fClock.format(new Date(t)) : ''}</div><div class="cg-btns">${who('확인 내용 보기')}${go}</div></div>`];
        return [`<div class="banner b-info cg cg-mute">${ICON_OK}<div class="grow">체크인 미접수 <b class="cg-num">${c.gap}건</b> · <b>${esc(a.byName || '')}</b> ${t ? fClock.format(new Date(t)) : ''} 확인 — ${esc(a.reason || '')}</div><div class="cg-btns">${who('내용 보기')}${go}</div></div>`];
      }
      const fresh = !S.shownOpen; S.shownOpen = true;
      const prev = st.prev ? `<span class="cg-sub">앞서 ${esc(st.prev.byName || '')}님이 ${msOf(st.prev.at) ? fClock.format(new Date(msOf(st.prev.at))) : ''}에 ${Number(st.prev.gap) || 0}건으로 확인했지만 미접수가 늘었습니다.</span>` : '';
      const done = st.need > st.left ? `<span class="cg-sub">확인할 예약 ${st.need}건 중 ${st.need - st.left}건 확인함</span>` : '';
      return [`<div class="banner b-bad cg${fresh ? ' cg-new' : ''}" role="alert">${ICON}<div class="grow"><b>오늘 체크인 미접수 <span class="cg-num">${c.gap}</span>건, 퇴근 전에 확인해 주세요.</b><span class="cg-sub">${parts.join(' · ')}${notes.length ? ' · ' + notes.join(' ') : ''}</span>${prev}${done}</div><div class="cg-btns">${who('항목별로 확인')}${go}</div></div>`];
    },
    stop() {
      dead = true; clearInterval(timer);
      unsubs.splice(0).forEach(f => { try { f(); } catch (e) { console.error(e); } });
      document.removeEventListener('click', onClick); document.removeEventListener('submit', onSubmit, true);
      document.removeEventListener('visibilitychange', onVis); window.removeEventListener('pageshow', onVis);
      if (emg.open) emg.close(); emg.remove();
      if (det.open) det.close(); det.remove();
      if (dlg.open) dlg.close(); dlg.remove(); style.remove();
    }
  };
}
