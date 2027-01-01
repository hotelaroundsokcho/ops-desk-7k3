/* 체크인 예약·접수 대조와 19시 경고 모듈 (2026-12-13 보스 요청, 2027-01-01 한 건씩 대조로 바꿈) — 통합운영콘솔 상단 경고
 * 목적: 오늘 체크인 예약 수보다 게스트 체크인 접수가 적으면, 직원이 확인하지 않고 퇴근하지 않도록 경고한다.
 *
 * 한 건씩 대조(2027-01-01 보스 요청: 게스트가 엉뚱한 채널을 고른 접수를 잡아낼 것):
 *   채널별 건수 비교만으로는 채널을 잘못 고른 접수·취소된 예약의 접수가 다른 손님의 미접수를 가린다. 그래서 예약과 접수를 이름·전화번호로 짝지어(matchAll) 네 가지로 나눈다(classify).
 *     1) 접수를 확인할 예약  2) 취소된 예약의 접수  3) 채널을 다르게 고른 접수  4) 예약을 못 찾은 접수(참고, 확인은 선택)
 *   낮에는 2)·3)만 알린다(아직 도착 전인 손님의 미접수는 정상이므로). 19:00 부터 1)도 알린다.
 *   급함(hard, 빨간 경고·비상알림): 예약 수보다 접수가 적은 채널의 항목(아래 computeGap, 12-13 기준 그대로), 그리고 가려졌던 미접수(접수 못 찾은 예약이 같은 채널의 짝 없는 접수보다 많음).
 *   그 밖(soft, 노란 경고만): 같은 채널에 짝 없는 접수가 있어 이름 표기만 다를 가능성이 큰 예약, 부족하지 않은 채널의 채널 불일치, 취소된 예약의 접수.
 *   이름 대조는 참고용이다(한글·영문·한자 표기가 다르면 못 찾거나 틀릴 수 있다). 예약·접수·객실·키 기록을 자동으로 고치지 않는다. 직원이 누른 확인 기록만 남는다.
 *
 * 채널별 부족분(보스 결정 12-13: '채널별 부족분 합'):
 *   예약 = reservations 중 checkIn == 운영일, 취소(CANCELLED) 제외. 날짜 변경 메일은 수집기가 checkIn 을 새 날짜로 고쳐 둔다. 메일이 안 오는 수동 변경은 manualCheckIn(아래 effCheckIn).
 *   접수 = guestLogs 중 checkin == 운영일, 체크인 접수만, 합쳐진(mergedInto) 접수 제외, 같은 전화번호는 1건. 채널마다 max(0, 예약 − 접수).
 * 운영일: 한국 시간 03:00 에 바뀐다(00~03시 늦은 도착 접수도 전날 체크인으로 센다). 빨간 경고·비상알림은 19:00~다음 날 03:00 에만 보인다.
 * 확인 기록: 항목마다 checkinItemAcks/{자동 id} 에 새 문서로만 쌓는다(수정 불가, 삭제=확인 취소는 점장만). 규칙 docs/firestore-checkin-item-acks-rules.txt (이번 변경으로 바뀌지 않음)
 *   kind 'rsv' = 예약 항목(item = 접수번호), 'log' = 접수 항목(item = guestLogs 문서 id. 취소된 예약의 접수·예약을 못 찾은 접수). 고객명은 넣지 않는다.
 *   확인 뒤 상태가 더 나빠지면(예: 연결됐던 접수가 사라짐) 그 확인은 효력을 잃고 다시 확인하게 한다.
 *   이름이나 전화가 그대로 맞는 채널 불일치는 한 번 눌러 기록한다(여러 건이면 한꺼번에). 추정이거나 객실·키 기록이 남은 취소 건은 사유를 고르게 한다.
 *   예전 건수 단위 기록(checkinGapAcks)은 새로 만들지 않고, 남아 있으면 계속 인정한다.
 * 비상알림(2026-12-13 보스 요청): 19:00 이후 콘솔이 열려 있는 기기에서 급한 항목이 있고 아직 확인이 끝나지 않았으면 화면을 덮는 창을 띄운다(소리·진동·화면이 가려져 있으면 브라우저 알림).
 *   급한 항목이 남았을 때만 띄운다. 기기별(localStorage, 운영일 단위)로 한 번 띄우고, 창을 닫으면 30분 뒤 1회만 다시 띄운다. 급한 항목이 늘면 즉시 다시 띄운다. 모두 확인되면 모든 기기에서 닫힌다.
 *   창은 Esc·바깥 클릭으로 닫히지 않는다(작은 '30분 뒤 다시 알림' 버튼으로만 닫힘). 잠금·백그라운드 모바일은 타이머가 멈추므로 화면을 다시 켜는 순간(visibilitychange)에 판정한다.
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
const loose = s => s.replace(/ae|ai/g, '@').replace(/eo|eu|oo|ou/g, 'u').replace(/ee|ui/g, 'i').replace(/@/g, 'e').replace(/wu/g, 'u').replace(/v/g, 'b').replace(/sh/g, 's').replace(/ch/g, 'j')
  .replace(/g/g, 'k').replace(/d/g, 't').replace(/b/g, 'p').replace(/r/g, 'l').replace(/(.)\1+/g, '$1');
const SURNAME = { 이: 'lee yi rhee', 박: 'park pak', 최: 'choi', 정: 'jung chung', 임: 'lim im', 림: 'lim', 오: 'oh', 유: 'yoo you ryu', 류: 'yoo ryu', 노: 'noh roh', 우: 'woo', 구: 'koo', 안: 'ahn', 전: 'jun chun', 고: 'koh', 손: 'sohn', 백: 'paik baik beak beack back', 서: 'suh', 황: 'whang', 허: 'hur huh', 곽: 'kwak', 나: 'na ra', 지: 'jee', 엄: 'um', 여: 'yeo', 조: 'cho', 주: 'joo' };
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
/** 유효한 퇴실일(수동 일정변경 반영) */
const outDay = r => (r.manualCheckIn && r.manualCheckOut && r.manualFrom === r.checkIn) ? r.manualCheckOut : r.checkOut;
/** 한 글자만 다른 영문 표기(YOUNGHOAN/영환, YUNKEONG/윤경)인가. 혼자서는 약한 근거라 채널·퇴실일이 같고 서로 유일할 때만 쓴다(matchAll) */
export function romanNear(a, b) {
  let ko = nameTokens(a).join(''), en = nameTokens(b);
  if (!isHangul(ko)) { ko = nameTokens(b).join(''); en = nameTokens(a); }
  if (!isHangul(ko) || ko.length < 3 || ko.length > 4 || en.length < 2 || !en.every(isLatin)) return false;
  const given = loose(roman(ko.slice(1))), sur = [roman(ko[0]), ...(SURNAME[ko[0]] || '').split(' ')].filter(Boolean).map(loose);
  const fit = (s, g) => sur.includes(loose(s)) && dist(loose(g.join('')), given) <= 1;
  return fit(en[0], en.slice(1)) || fit(en[en.length - 1], en.slice(0, -1));
}
function dist(a, b) {   // 편집 거리
  let p = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) { const q = [i]; for (let j = 1; j <= b.length; j++) q[j] = Math.min(p[j] + 1, q[j - 1] + 1, p[j - 1] + (a[i - 1] !== b[j - 1])); p = q; }
  return p[b.length];
}
/** 예약과 접수를 한 건씩 짝짓는다(채널 부족 여부와 무관하게 전부).
 *  rsv 에는 취소된 예약도 그대로 넣는다. 유효한 예약과 먼저 짝짓고, 남은 접수만 취소된 예약과 비교한다.
 *  반환 items[]: { r, key, how, g, n, far } — 유효한 예약마다 1건
 *    how: none(못 찾음) | multi(같은 이름 접수가 있으나 이미 다른 예약과 짝지어짐) | maybe(로마자 추정) | cross(다른 채널·기타로 접수) | same(같은 채널 접수)
 *    far: 짝지은 접수의 채널이 예약 채널과 다른가(= 채널 불일치. cross 는 항상, maybe 는 추정으로)
 *  반환 gone[]: { g, n, r, sure } — 취소된 예약과만 맞는 접수. sure=false 는 로마자 추정
 *  반환 left[]: 어느 예약과도 못 맞춘 접수 */
const HOW = ['none', 'multi', 'maybe', 'cross', 'same'];
export function matchAll(rsv, gl) {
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
  const G = [...groups].map(([main, all]) => ({ main, all, chs: new Set(all.map(x => chanKey(x.channel))), names: new Set(all.flatMap(x => nameKeys(x.guestName))), phones: new Set(all.map(x => digits(x.phone)).filter(p => p.length >= 8)), used: false }));
  const row = r => ({ r, key: chanKey(r.channel), keys: nameKeys(r.guestName), phone: digits(r.phone), how: '', g: null });
  const items = (rsv || []).filter(r => r && r.status !== 'CANCELLED').map(row), dropped = (rsv || []).filter(r => r && r.status === 'CANCELLED').map(row);
  const exact = (i, g) => i.keys.some(k => g.names.has(k)) || (i.phone.length >= 8 && g.phones.has(i.phone));
  const alike = (i, g) => g.all.some(x => romanAlike(i.r.guestName, x.guestName));
  const near = (i, g) => g.chs.has(i.key);   // 채널을 고쳐 다시 접수했으면 그중 하나만 맞아도 된다
  const pair = (i, g, how) => { i.how = how; i.g = g.main; i.n = g.all.length; i.all = g.all; i.far = !near(i, g); g.used = true; };
  for (const sameCh of [true, false]) for (const i of items) { if (i.how) continue; const g = G.find(g => !g.used && near(i, g) === sameCh && exact(i, g)); if (g) pair(i, g, sameCh ? 'same' : 'cross'); }
  // 취소된 예약과 이름·전화가 그대로 맞는 접수는 추정 연결보다 먼저 떼어 둔다(취소한 손님의 접수가 다른 손님의 미접수를 가리지 않게)
  const gone = [], drop = (g, i, sure) => { g.used = true; gone.push({ g: g.main, n: g.all.length, r: i.r, sure, all: g.all }); };
  for (const sameCh of [true, false]) for (const g of G) { if (g.used) continue; const i = dropped.find(i => near(i, g) === sameCh && exact(i, g)); if (i) drop(g, i, true); }
  const close = (i, g) => near(i, g) && g.all.some(x => x.checkout && x.checkout === outDay(i.r) && romanNear(i.r.guestName, x.guestName));
  for (const ok of [(i, g) => near(i, g) && alike(i, g), close, (i, g) => !near(i, g) && alike(i, g)]) {
    const open = items.filter(i => !i.how), free = G.filter(g => !g.used);   // 서로 유일한 짝일 때만 추정으로 연결
    for (const i of open) { const hit = free.filter(g => ok(i, g)); if (hit.length === 1 && open.filter(o => ok(o, hit[0])).length === 1) pair(i, hit[0], 'maybe'); }
  }
  for (const g of G) { if (g.used) continue; const i = dropped.find(i => near(i, g) && alike(i, g)); if (i) drop(g, i, false); }
  for (const i of items) if (!i.how) { const g = G.find(g => g.used && (exact(i, g) || alike(i, g))); i.how = g ? 'multi' : 'none'; i.far = false; if (g) { i.g = g.main; i.n = g.all.length; } }
  return { items: items.map(({ r, key, how, g, n, far, all }) => ({ r, key, how, g, n, far: !!far, all: all || [] })), gone, left: G.filter(g => !g.used).map(g => g.main) };
}
/** 짝지은 결과를 화면의 네 묶음으로 나눈다. 반환:
 *  check[] 접수를 확인할 예약 · mis[] 채널 불일치 · ok[] 맞게 접수한 예약(rsv 항목, 각각 hard 표시) · gone[] 취소된 예약의 접수 · left[] 예약을 못 찾은 접수 · c 채널별 건수 */
export function classify(rsv, gl) {
  const c = computeGap(rsv, gl), m = matchAll(rsv, gl), short = new Set(c.rows.filter(r => r.short > 0).map(r => r.key));
  const count = (a, f) => a.reduce((o, x) => { const k = f(x); o[k] = (o[k] || 0) + 1; return o; }, {});
  const unmet = i => i.how === 'none' || i.how === 'multi';   // 제 몫의 접수가 없는 예약
  const lost = count(m.items.filter(unmet), i => i.key), spare = count(m.left, g => chanKey(g.channel));
  const out = { c, check: [], mis: [], ok: [], gone: m.gone, left: m.left };
  for (const i of m.items) {
    i.hard = short.has(i.key) || (unmet(i) && lost[i.key] > (spare[i.key] || 0));
    if (i.far) out.mis.push(i);
    else if (i.how === 'same' || i.how === 'maybe') out.ok.push(i);   // 추정 연결은 '맞게 접수한 예약'에 추정으로 표시만 한다(실데이터에서 거의 다 맞았고, 확인을 시키면 하루 10건 넘게 늘었다). 부족한 채널에는 짝 없는 예약이 따로 남는다
    else out.check.push(i);
  }
  const by = (a, b) => (b.hard - a.hard) || (HOW.indexOf(a.how) - HOW.indexOf(b.how));
  out.check.sort(by); out.mis.sort(by);
  return out;
}
/** 접수를 못 찾은 예약과 같은 손님일 수 있는 접수(참고용, 최대 2건): 짝 없는 접수 중 퇴실일이 같고 채널이 같거나 '기타'인 것. 더 많으면 도움이 안 되므로 내지 않는다. */
export function hints(i, left) {
  if (i.how !== 'none' || !outDay(i.r)) return [];
  const a = (left || []).filter(g => g.checkout === outDay(i.r) && [i.key, 'other'].includes(chanKey(g.channel)));
  return a.length <= 2 ? a : [];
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
/** 아직 확인하지 않은 것. late=false(19시 전)면 접수를 기다리는 예약은 세지 않는다.
 *  need: 확인해야 하는 전체, todo: 그중 남은 것, hard: 남은 것 중 급한 것, hardNeed: 급한 것 전체(비상알림을 다시 띄울지 비교용) */
export function pending(m, acks, late) {
  const rs = [...(late ? m.check : []), ...m.mis], open = i => !itemAck(acks, 'rsv', i.r.id, i.how);
  const check = late ? m.check.filter(open).length : 0, mis = m.mis.filter(open).length, gone = m.gone.filter(x => !itemAck(acks, 'log', x.g.id, 'log')).length;
  return { need: rs.length + m.gone.length, todo: check + mis + gone, check, mis, gone, hard: late ? rs.filter(i => i.hard && open(i)).length : 0, hardNeed: late ? rs.filter(i => i.hard).length : 0 };
}
/** 한 줄 요약: "접수를 확인할 예약 1건 · 채널 불일치 2건" */
export const summary = p => [p.check && `접수를 확인할 예약 ${p.check}건`, p.gone && `취소된 예약의 접수 ${p.gone}건`, p.mis && `채널 불일치 ${p.mis}건`].filter(Boolean).join(' · ');

/** 오늘 확인 기록 중 가장 최근 것 */
export const latestAck = acks => [...(acks || [])].sort((a, b) => msOf(b.at) - msOf(a.at))[0] || null;
/** 경고 상태: none(미접수 없음) | open(빨간 경고) | acked(확인됨, 회색) */
export function gapState(gap, acks) {
  if (!(gap > 0)) return { kind: 'none' };
  const last = latestAck(acks);
  if (last && Number(last.gap) >= gap) return { kind: 'acked', ack: last };
  return { kind: 'open', prev: last };
}
/** 전체 상태: none(확인할 것 없음) | open(급함, 빨강) | soft(노랑) | acked(모두 확인) */
export function alertState(m, dayAcks, itemAcks, late) {
  const p = pending(m, itemAcks, late);
  if (!p.need) return { kind: 'none', ...p };
  if (!p.todo) return { kind: 'acked', ...p, ack: latestAck(itemAcks) };
  const old = gapState(m.c.gap, dayAcks);
  if (old.kind === 'acked' && p.hard) return { kind: 'acked', ...p, legacy: true, ack: old.ack };
  return { kind: p.hard ? 'open' : 'soft', ...p };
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
  gone: ['취소한 손님, 입실하지 않음', '키 회수·무효 처리함', '취소 후 다시 예약한 손님으로 확인함', '다른 손님으로 확인함'],
  log: ['예약 확인함', '직접예약 손님으로 확인함', '다른 이름으로 예약한 손님으로 확인함']
};

const ONE = { cross: '채널을 잘못 고른 접수로 확인함', same: '이름 표기가 다른 같은 손님의 접수로 확인함', gone: '취소한 손님, 입실하지 않음' };   // 한 번 눌러 남기는 사유

const STYLE = `
.banner.cg-mute{padding:9px 16px;font-size:13px;box-shadow:none;opacity:.9}
.banner.cg .cg-sub{display:block;margin-top:2px;font-size:13px;opacity:.92}
.banner.cg .cg-btns{display:flex;gap:8px;flex-wrap:wrap}
.cg-num{font-variant-numeric:tabular-nums}
.mini-btn[data-cg] .cnt{display:inline-grid;place-items:center;min-width:18px;height:18px;padding:0 5px;margin-left:4px;border-radius:9px;background:var(--rust);color:var(--on-rust);font-size:11px;line-height:1}
.cg-tag{border:0;min-height:28px;text-decoration:underline;text-underline-offset:3px;cursor:pointer}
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
/* 채널 불일치: 예약 채널 → 접수 채널을 나란히 */
.cg-det .cg-cmp{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:6px 0 2px}
.cg-det .cg-cmp span{display:inline-flex;align-items:center;min-height:28px;padding:0 11px;border-radius:999px;background:var(--surface);color:var(--ink);font-weight:700;font-size:13px}
.cg-det .cg-cmp span.x{box-shadow:inset 0 0 0 1.5px var(--amber-ink)}
.cg-det li.cg-gone{background:var(--rust-t);color:var(--rust-ink)}
.cg-det li.cg-cross{background:var(--amber-t);color:var(--amber-ink)}
.cg-det li.cg-acked{background:var(--surface2);color:var(--ink)}
.cg-det .cg-sh{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 12px;margin:18px 0 8px}
.cg-det .cg-sh h3{margin:0}
.cg-det .cg-sh p{flex-basis:100%;margin:0;font-size:13px}
.cg-det .cg-two{flex:none;display:flex;flex-direction:column;gap:4px;align-items:stretch}
.cg-det .cg-etc{min-height:36px;border:0;background:transparent;color:inherit;font-size:13px;text-decoration:underline;text-underline-offset:3px}
.cg-det .cg-all{min-height:40px;padding:0 14px;border-radius:999px;border:0;background:var(--sea);color:var(--on-sea);font:700 13.5px/1.3 var(--body)}
.cg-det .cg-hint{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;justify-content:space-between;margin-top:8px;padding:8px 12px;border-radius:12px;background:var(--surface);color:var(--ink)}
.cg-det details{margin-top:14px;border-top:1px solid var(--line)}
.cg-det summary{min-height:44px;display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:600;font-size:14px;color:var(--ink2)}
.cg-det summary::before{content:'';width:7px;height:7px;border-right:2px solid;border-bottom:2px solid;transform:rotate(-45deg);margin:0 4px 0 2px}
.cg-det details[open] summary::before{transform:rotate(45deg)}
@media (max-width:560px){.cg-det li.cg-mis .cg-row,.cg-det li.cg-gone .cg-row{flex-direction:column;align-items:stretch}.cg-det li.cg-mis .cg-two,.cg-det li.cg-gone .cg-two{flex-direction:row;justify-content:space-between}.cg-det li.cg-mis .cg-ok,.cg-det li.cg-gone .cg-ok{flex:1 1 auto}}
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
  const S = { day: '', rsv: null, gl: null, acks: [], acksLoaded: false, items: [], itemsLoaded: false, err: {}, busy: false, shownOpen: false, fold: new Set() };
  let unsubs = [], dead = false;

  const style = document.createElement('style'); style.id = 'cg-style'; style.textContent = STYLE; document.head.appendChild(style);
  const dlg = document.createElement('dialog'); dlg.className = 'cg-dlg'; dlg.setAttribute('aria-label', '확인 내용 적기'); document.body.appendChild(dlg);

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

  const memo = {};   // 카드마다 부르므로 자료가 바뀔 때만 다시 계산한다
  const match = () => { if (!S.rsv || !S.gl) return null; if (memo.a !== S.rsv || memo.b !== S.gl) Object.assign(memo, { a: S.rsv, b: S.gl, v: classify(S.rsv, S.gl) }); return memo.v; };
  const late = () => inWindow(now());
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
  const ST = { none: '접수를 찾지 못함', multi: '같은 이름 접수는 있음', maybe: '접수한 것으로 추정', cross: '접수함, 채널만 다름', same: '접수함' };
  const WHY = { multi: '그 접수는 이미 다른 예약과 짝지어졌습니다. 객실을 여러 개 예약한 손님인지 확인해 주세요.', maybe: '한글·영문 이름의 소리가 비슷해 연결했습니다. 같은 사람인지 확인해 주세요.' };
  const room = a => [...new Set(a.flatMap(x => x.rooms || []))].join(', ');
  const ln = (...a) => { const t = join(a); return t ? `<span class="cg-ln">${t}</span>` : ''; };
  const rsvNo = r => ln(r.channelResNo && `채널예약번호 ${r.channelResNo}`, `접수번호 ${r.id}`);
  /** 한 번 눌러 기록(one) + 사유를 직접 적는 작은 버튼. 확인 기록을 읽지 못한 상태면 버튼을 내지 않는다 */
  const oneBtn = (label, sub, kind, id) => (acksReady() ? `<div class="cg-two"><button type="button" class="cg-ok" data-cg="one" data-kind="${kind}" data-id="${esc(id)}">${label}<small>${sub}</small></button><button type="button" class="cg-etc" data-cg="item" data-kind="${kind}" data-id="${esc(id)}">다른 사유 적기</button></div>` : '');
  function checkLi(i, left) {
    const { r, how, g, n } = i, ack = itemAck(S.items, 'rsv', r.id, how);
    const hs = ack || !acksReady() ? [] : hints(i, left).filter(x => !itemAck(S.items, 'log', x.id, 'log'));
    const hint = hs.map(x => `<div class="cg-hint"><span>혹시 이 접수인가요? <b>${esc(x.guestName || '이름 없음')}</b><span class="cg-ln">${join([`접수 ${stamp(x.receivedAt) || '시각 모름'}`, '퇴실일 같음', x.totalGuests && `${x.totalGuests}명`, (x.rooms || []).length && `${x.rooms.join(', ')}호`])}</span></span><button type="button" class="cg-ok opt" data-cg="same" data-id="${esc(r.id)}" data-log="${esc(x.id)}">같은 손님 맞음</button></div>`).join('');
    const lines = ln(r.channel, rsvWhen(r)) + (g ? `<span class="cg-ln">${glLine(g, n)}</span>` : '') + ln(r.roomType, r.nights && !r.manualCheckIn && `${r.nights}박`, Number(r.rooms) > 1 && `${r.rooms}실`, r.guestsText) + rsvNo(r)
      + (r.request ? `<span class="cg-ln">고객요청: ${esc(r.request)}</span>` : '') + (WHY[how] ? `<span class="cg-ln">${WHY[how]}</span>` : '') + tel(r.phone);
    return li(`cg-${how === 'none' && !i.hard ? 'maybe' : how}`, r.guestName || '(고객명 없음)', ST[how], lines, ack, okBtn('rsv', r.id)).replace(/<\/li>$/, () => hint + '</li>');
  }
  const cmp = (a, b) => `<div class="cg-cmp"><span>예약 ${esc(a || '미상')}</span>→<span class="x">접수 ${esc(b || '미입력')}</span></div>`;
  function misLi({ r, how, g, n }) {
    const ack = itemAck(S.items, 'rsv', r.id, how), sure = how === 'cross';
    const nm = r.guestName || '(고객명 없음)', other = g.guestName && g.guestName !== r.guestName ? `접수 이름 ${g.guestName}` : '';
    return li('cg-cross cg-mis', nm, sure ? ST.cross : '같은 손님으로 추정, 채널 다름', cmp(r.channel, g.channel) + ln(other, `접수 ${stamp(g.receivedAt) || '시각 모름'}`, n > 1 && `같은 손님 접수 ${n}번`, (g.rooms || []).length && `${g.rooms.join(', ')}호`) + rsvNo(r) + (sure ? '' : `<span class="cg-ln">${WHY.maybe}</span>`), ack,
      sure ? oneBtn('맞음', '채널만 잘못 고름', 'rsv', r.id) : okBtn('rsv', r.id));
  }
  const goneHeld = x => x.all.some(a => (a.rooms || []).length || a.keyIssued);   // 객실·키 기록이 남아 있으면 한 번에 넘기지 않는다
  function goneLi(x) {
    const { g, r, sure, all } = x, ack = itemAck(S.items, 'log', g.id, 'log'), rm = room(all), key = all.some(a => a.keyIssued);
    const held = [rm && `${rm}호 배정`, key && '객실키 발급'].filter(Boolean).join(' · ');
    return li('cg-gone', g.guestName || '이름 없음', sure ? '예약이 취소됨' : '취소된 예약의 손님으로 추정', ln(`${r.channel || ''} 예약 취소${stamp(r.lastEventAt) ? ' ' + stamp(r.lastEventAt) : ''}`, r.guestName !== g.guestName && `예약 이름 ${r.guestName || '없음'}`) + ln(`접수 ${stamp(g.receivedAt) || '시각 모름'}`, `채널 '${g.channel || '미입력'}'`) + rsvNo(r)
      + (held ? `<span class="cg-ln"><b>${esc(held)} 기록이 남아 있습니다.</b> 키를 회수했는지 확인하고, 체크인 카드에서 발급 취소와 객실 비우기를 따로 해 주세요.</span>` : '') + tel(g.phone), ack,
      sure && !goneHeld(x) ? oneBtn('입실 안 함', '취소 확인', 'log', g.id) : okBtn('log', g.id));
  }
  const okLi = ({ r, how, g, n }) => li(`cg-${how}x`, r.guestName || '(고객명 없음)', how === 'maybe' ? '접수함(이름 추정)' : ST.same, `<span class="cg-ln">${esc(r.channel || '')}</span><span class="cg-ln">${glLine(g, n)}</span>`, null, '');
  const logLi = g => li('cg-log', g.guestName || '이름 없음', `채널 '${esc(g.channel || '미입력')}'`,
    ln(`접수 ${stamp(g.receivedAt) || '시각 모름'}`, g.arrivalTime && `도착 ${g.arrivalTime}`, g.totalGuests && `${g.totalGuests}명`, (g.rooms || []).length && `${g.rooms.join(', ')}호`) + tel(g.phone),
    itemAck(S.items, 'log', g.id, 'log'), okBtn('log', g.id, true));
  /** 한꺼번에 확인할 수 있는 채널 불일치(이름이나 전화가 그대로 맞고 아직 확인 안 한 것) */
  const bulk = m => m.mis.filter(i => i.how === 'cross' && !itemAck(S.items, 'rsv', i.r.id, i.how));
  function detHtml() {
    const m = match(), foot = '<div class="cg-act"><button type="button" class="cg-b ghost" data-cg="det-close">닫기</button></div>';
    const wrap = (t, p, body) => `<div class="cg-dh"><h2 id="cg-det-t">${t}</h2><p style="margin:0">${p}</p></div><div class="cg-db" tabindex="0" role="region" aria-label="예약과 접수 대조">${body}</div>${foot}`;
    if (S.err.rsv || S.err.gl) return wrap('예약과 접수를 불러오지 못했습니다', '새로고침하면 다시 시도합니다.', '');
    if (!m) return wrap('불러오는 중입니다', '잠시만 기다려 주세요.', '');
    const L = late(), p = pending(m, S.items, L), day = S.day.replace(/-/g, '.');
    const title = p.todo ? `예약·접수 대조, 확인할 것 ${p.todo}건` : p.need ? '예약·접수 대조, 모두 확인했습니다' : '예약·접수 대조, 확인할 것이 없습니다';
    const lead = `${day} 체크인 · 이름과 전화번호로 맞춘 참고용 결과입니다. 한글·영문 표기가 다르면 틀릴 수 있으며, 예약과 접수 내용은 바꾸지 않습니다.`;
    const warn = S.err.acks || S.err.items ? '<p role="status"><b>확인 기록을 불러오지 못해 지금은 남길 수 없습니다. 새로고침해 주세요.</b></p>' : !acksReady() ? '<p role="status">확인 기록을 불러오는 중입니다.</p>' : '';
    const sec = (t, n, note, items, btn = '') => (items.length ? `<div class="cg-sh"><h3>${t}<small>${n}건</small></h3>${btn}${note ? `<p>${note}</p>` : ''}</div><ul>${items.join('')}</ul>` : '');
    const fold = (k, t, note, items) => (items.length ? `<details data-fold="${k}"${S.fold.has(k) ? ' open' : ''}><summary>${t} ${items.length}건</summary>${note ? `<p>${note}</p>` : ''}<ul>${items.join('')}</ul></details>` : '');
    const guess = m.ok.filter(i => i.how === 'maybe').length, check = m.check.map(i => checkLi(i, m.left)), many = acksReady() ? bulk(m).length : 0;
    const body = warn
      + (L ? sec('접수를 확인할 예약', check.length, '', check) : '')
      + sec('취소된 예약의 접수', m.gone.length, '예약은 취소됐는데 체크인 접수가 남아 있습니다.', m.gone.map(goneLi))
      + sec('채널 불일치', m.mis.length, '접수는 했지만 예약한 곳과 다른 채널을 골랐습니다.', m.mis.map(misLi), many > 1 ? `<button type="button" class="cg-all" data-cg="bulk">${many}건 모두 맞음</button>` : '')
      + (L ? '' : fold('wait', '아직 접수 전인 예약', '도착 전이면 정상입니다. 19시부터 확인할 것에 들어갑니다.', check))
      + fold('left', '예약을 못 찾은 접수', '직접 예약한 손님이거나 이름을 다르게 적은 손님일 수 있습니다. 확인은 선택입니다.', m.left.map(logLi))
      + fold('ok', '맞게 접수한 예약', guess ? `이 중 ${guess}건은 이름이 비슷해 추정으로 연결했습니다.` : '', [...m.ok].sort((a, b) => HOW.indexOf(a.how) - HOW.indexOf(b.how)).map(okLi));
    return wrap(title, lead, body || '<p>오늘 체크인 예약과 접수가 아직 없습니다.</p>');
  }
  let detSig = '';
  function renderDet(first) {
    if (!first && !det.open) return;
    const h = detHtml(); if (!first && h === detSig) return;
    const top = first ? 0 : (det.querySelector('.cg-db') || {}).scrollTop || 0, act = document.activeElement, foc = !first && det.contains(act) && act.dataset.cg && (act.dataset.id ? `[data-cg="${act.dataset.cg}"][data-id="${CSS.escape(act.dataset.id)}"]` : `[data-cg="${act.dataset.cg}"]`);
    detSig = h; det.innerHTML = h;
    det.querySelectorAll('details[data-fold]').forEach(d => d.addEventListener('toggle', () => { d.open ? S.fold.add(d.dataset.fold) : S.fold.delete(d.dataset.fold); }));
    const b = det.querySelector('.cg-db'); if (b) b.scrollTop = top;
    if (foc) (det.querySelector(foc) || det.querySelector('[data-cg="det-close"]')).focus();
  }
  function openDet() {
    if (!ctx.me()) return;
    renderDet(true); if (!det.open) det.showModal();
    det.querySelector('[data-cg="det-close"]').focus();
  }

  /* ───────── 비상알림 ───────── */
  function fx(p) {
    try { ctx.fx && ctx.fx(); } catch (e) { console.error('[checkin-gap] fx', e); }
    try { if (navigator.vibrate) navigator.vibrate([300, 150, 300, 150, 300]); } catch { }
    try { if (document.hidden && 'Notification' in window && Notification.permission === 'granted') new Notification('호텔어라운드 체크인 미접수', { body: `체크인 접수를 확인할 것이 ${p.hard}건 있습니다. 퇴근 전에 확인해 주세요.`, tag: 'cg-emg', renotify: true }); } catch { }
  }
  function closeEmg() { if (emg.open) emg.close(); }
  function openEmg(m, p, day, reason) {
    const names = [...m.check, ...m.mis].filter(i => i.hard && !itemAck(S.items, 'rsv', i.r.id, i.how)).slice(0, 3);
    emg.innerHTML = `<div class="cg-eh">${ICON}<h2 id="cg-emg-t">비상알림 · 체크인 접수 확인</h2></div>
      <div class="cg-en" data-gap="${p.hard}">${p.hard}<span style="font-size:22px;margin-left:4px">건</span></div>
      ${names.map(i => `<p><b>${esc(i.r.guestName || '(고객명 없음)')}</b> · ${esc(i.r.channel || '')} · ${ST[i.how]}</p>`).join('')}${p.hard > names.length ? `<p>외 ${p.hard - names.length}건</p>` : ''}
      <p class="cg-es">${reason === 'more' ? '확인할 것이 늘었습니다. ' : reason === 'again' ? '아직 확인이 끝나지 않았습니다. ' : ''}이 ${p.hard}건을 확인하면 알림이 꺼집니다.${p.todo > p.hard ? ` 그 밖에 확인할 것 ${p.todo - p.hard}건이 더 있습니다.` : ''}</p>
      <div class="cg-act"><button type="button" class="cg-b big" data-cg="det">한 건씩 확인하기</button>
      <button type="button" class="cg-later" data-cg="emg-later">${REMIND_MIN}분 뒤 다시 알림</button></div>`;
    if (!emg.open) emg.showModal();
    const rec = recGet(day) || {};
    recSet(day, { shownAt: Date.now(), dismissedAt: 0, gap: p.hardNeed, reshown: reason === 'again' ? true : !!rec.reshown });
    fx(p);
    const b = emg.querySelector('[data-cg="det"]'); if (b) b.focus();
  }
  /** 지금 상태를 보고 비상알림을 띄우거나 닫는다(구독 변경·30초 타이머·화면 다시 보임 때 호출) */
  function evalEmg() {
    if (dead) return;
    const u = ctx.me(), m = match(), c = m && m.c;
    const ready = ctx.ready ? !!ctx.ready() : true;   // '근무 시작' 화면에서는 띄우지 않는다(시작 버튼을 가리면 소리·알림 허용을 못 받는다)
    const inWin = !!u && ready && inWindow(now()) && !S.err.rsv && !S.err.gl && S.acksLoaded && (S.itemsLoaded || !!S.err.items) && !!c;
    const st = inWin ? alertState(m, S.acks, S.items, true) : { kind: 'none' };
    if (st.kind !== 'open') { if (emg.open) closeEmg(); return; }   // 확인됨·미접수 0·시간대 밖 → 닫힘
    if (emg.open) {   // 이미 떠 있으면 늘었을 때만 다시 울리고, 줄었으면 숫자만 고친다
      const n = emg.querySelector('.cg-en'); if (n && n.dataset.gap !== String(st.hard)) { const more = st.hard > Number(n.dataset.gap); more ? openEmg(m, st, S.day, 'more') : (n.dataset.gap = st.hard, n.firstChild.nodeValue = st.hard); }
      return;
    }
    if (dlg.open || det.open) return;   // 사유 입력 중이거나 상세를 보는 중에는 방해하지 않는다
    const rec = recGet(S.day);
    const d = decideEmergency({ inWin, stateKind: st.kind, gap: st.hardNeed, rec, now: now() });
    if (d === 'show') openEmg(m, st, S.day, !rec || !rec.shownAt ? 'first' : st.hardNeed > (rec.gap || 0) ? 'more' : 'again');
  }
  function dismissEmg() {
    const day = S.day, rec = recGet(day) || {}; recSet(day, { ...rec, dismissedAt: Date.now() }); closeEmg();
  }

  function openAck({ kind, id }) {
    const m = match(); if (!m || !acksReady() || !ctx.me() || S.busy) return;
    const it = kind === 'rsv' ? [...m.check, ...m.mis].find(i => i.r.id === id) : null, go = kind === 'log' ? m.gone.find(x => x.g.id === id) : null, g = go ? go.g : kind === 'log' ? m.left.find(x => x.id === id) : null;
    if (!it && !g) return toast('그사이 목록이 바뀌었습니다. 다시 확인해 주세요.');
    const name = (it ? it.r.guestName : g.guestName) || '이름 없음', desc = it ? `${it.r.channel || ''} 예약 · ${ST[it.how]}` : go ? '취소된 예약의 접수' : `체크인 접수 · 채널 '${g.channel || '미입력'}'`;
    dlg.innerHTML = `<form method="dialog" class="cg-form">
      <h2>${esc(name)} 님, 확인한 내용을 남겨 주세요</h2>
      <p>${esc(desc)}<br>이름과 시각이 함께 남습니다.</p>
      <div class="cg-chips" role="group" aria-label="자주 쓰는 사유">${(QUICK[it ? it.how : go ? 'gone' : 'log'] || []).map(q => `<button type="button" data-cg="quick">${esc(q)}</button>`).join('')}</div>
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
  /** 정해진 사유로 바로 기록. 화면을 그린 뒤 상태가 바뀌었으면 저장하지 않는다. 여러 건은 한 묶음으로 저장해 일부만 남지 않게 한다 */
  async function quickAck(list, reason) {
    const u = ctx.me(); if (!u || S.busy || !acksReady()) return;
    if (!list.length || list.some(x => !x)) return toast('그사이 목록이 바뀌었습니다. 다시 확인해 주세요.');
    S.busy = true;
    try {
      const w = fs.writeBatch(db), day = S.day;
      list.forEach(x => w.set(fs.doc(fs.collection(db, 'checkinItemAcks')), { day, ...x, reason, by: u.uid, byName: u.name || '', at: fs.serverTimestamp() }));
      await w.commit(); toast(list.length > 1 && reason !== ONE.same ? `${list.length}건을 확인했습니다.` : '확인 기록을 남겼습니다.');
    } catch (er) {
      console.error('[checkin-gap] quick', er);
      toast(er && er.code === 'permission-denied' ? '저장 권한이 없습니다. 새로고침 후 다시 시도해 주세요.' : '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.', 5000);
    } finally { S.busy = false; }
  }
  const BULK_MAX = 20;
  function one(d) {
    const m = match(); if (!m) return;
    if (d.cg === 'bulk') {
      const a = bulk(m).slice(0, BULK_MAX); if (!a.length) return;
      if (confirm(`${a.map(i => `${i.r.guestName} (예약 ${i.r.channel}, 접수 ${i.g.channel || '미입력'})`).join('\n')}\n\n위 ${a.length}건을 채널만 잘못 고른 접수로 기록할까요?`)) quickAck(a.map(i => ({ kind: 'rsv', item: i.r.id, state: i.how })), ONE.cross);
    } else if (d.cg === 'same') {
      const i = m.check.find(x => x.r.id === d.id && x.how === 'none'), g = m.left.find(x => x.id === d.log);
      quickAck([i && { kind: 'rsv', item: i.r.id, state: i.how }, g && { kind: 'log', item: g.id, state: 'log' }], ONE.same);
    } else if (d.kind === 'rsv') {
      const i = m.mis.find(x => x.r.id === d.id && x.how === 'cross'); quickAck([i && { kind: 'rsv', item: i.r.id, state: i.how }], ONE.cross);
    } else {
      const x = m.gone.find(x => x.g.id === d.id && x.sure && !goneHeld(x)); quickAck([x && { kind: 'log', item: x.g.id, state: 'log' }], ONE.gone);
    }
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
    else if (a === 'one' || a === 'bulk' || a === 'same') one(t.dataset);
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
    snapshot() { return { day: S.day, inWindow: inWindow(now()), calc: (match() || {}).c || null, pending: match() ? pending(match(), S.items, late()) : null, acks: S.acks, items: S.items, err: { ...S.err } }; },
    /** 콘솔 상단 경고(HTML 문자열 배열) */
    banners() {
      const u = ctx.me(), L = late(); if (!u) return [];
      const go = `<button data-act="cgrsv" data-day="${esc(S.day)}">오늘 예약 보기</button>`;
      if ((S.err.rsv || S.err.gl) && !L) return [];   // 낮에는 체크인 탭의 대조 버튼·창에서만 알린다
      if (S.err.rsv || S.err.gl) return [`<div class="banner b-warn cg" role="alert">${ICON}<div class="grow"><b>오늘 체크인 미접수 건수를 계산하지 못했습니다.</b><span class="cg-sub">퇴근 전에 오늘 예약과 체크인 접수를 직접 대조해 주세요. 새로고침하면 다시 시도합니다.</span></div><div class="cg-btns">${go}</div></div>`];
      const m = match(); if (!m || !acksReady() && !S.err.acks && !S.err.items) return [];   // 확인 기록을 읽기 전에 이미 처리한 것을 다시 경고하지 않는다
      const st = alertState(m, S.acks, S.items, L);
      if (st.kind !== 'open') S.shownOpen = false;
      if (st.kind === 'none' || (st.kind === 'acked' && !L)) return [];
      const who = t => `<button data-cg="det">${t}</button>`;
      if (st.kind === 'acked') {
        const a = st.ack || {}, t = msOf(a.at);
        return [`<div class="banner b-info cg cg-mute">${ICON_OK}<div class="grow">체크인 예약·접수 대조 <b class="cg-num">${st.need}건</b> 확인함 · 마지막 <b>${esc(a.byName || '')}</b> ${t ? fClock.format(new Date(t)) : ''}</div><div class="cg-btns">${who('확인 내용 보기')}${go}</div></div>`];
      }
      const hb = L && ctx.collectorOk && !ctx.collectorOk() ? '<span class="cg-sub">예약 수집이 멈춰 있어 확인할 것이 더 있을 수 있습니다.</span>' : '';
      const done = st.need > st.todo ? ` · ${st.need}건 중 ${st.need - st.todo}건 확인함` : '', hot = st.kind === 'open';
      const fresh = hot && !S.shownOpen; if (hot) S.shownOpen = true;
      const head = L ? `오늘 체크인 확인할 것 <span class="cg-num">${st.todo}</span>건, 퇴근 전에 확인해 주세요.` : `예약과 맞지 않는 체크인 접수 <span class="cg-num">${st.todo}</span>건이 있습니다.`;
      return [`<div class="banner ${hot ? 'b-bad' : 'b-warn'} cg${fresh ? ' cg-new' : ''}" role="${hot ? 'alert' : 'status'}">${ICON}<div class="grow"><b>${head}</b><span class="cg-sub">${summary(st)}${done}</span>${hb}</div><div class="cg-btns">${who('한 건씩 확인')}${L ? go : ''}</div></div>`];
    },
    /** 체크인 탭 도구줄의 '예약과 대조' 버튼 */
    button() {
      if (!ctx.me()) return '';
      const m = match(), n = m && acksReady() ? pending(m, S.items, late()).todo : 0;
      return `<button type="button" class="mini-btn" data-cg="det">예약과 대조${n ? ` <span class="cnt" aria-label="확인할 것 ${n}건">${n}</span>` : ''}</button>`;
    },
    /** 체크인 카드에 붙일 표시(오늘 체크인 접수만). 채널 불일치는 확인하면 사라지고, 취소된 예약은 확인해도 남는다 */
    tag(id) {
      const m = match(); if (!m) return '';
      const x = m.gone.find(x => x.all.some(a => a.id === id));
      if (x) return `<button type="button" class="tag t-cancel cg-tag" data-cg="det">${x.sure ? '예약 취소됨' : '예약 취소 추정'}</button>`;
      const i = m.mis.find(i => i.all.some(a => a.id === id));
      return i && !itemAck(S.items, 'rsv', i.r.id, i.how) ? `<button type="button" class="tag t-change cg-tag" data-cg="det">예약은 ${esc(i.r.channel || '다른 채널')}${i.how === 'cross' ? '' : ' 추정'}</button>` : '';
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
