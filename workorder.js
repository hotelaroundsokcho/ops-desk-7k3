/* 중요업무 모듈 — 통합운영콘솔 '중요업무' 탭 (2026-12-08)
 * 화면 이름: 업무지시 → 도전업무 → 중요업무(2026-12-11 보스 요청). 파일·컬렉션 이름은 그대로.
 * index.html 이 로그인 뒤 동적으로 불러온다. 이 파일이 없거나 오류여도 예약·문의·인계 기능은 그대로 동작해야 한다.
 * - import 문 없음: Firestore 함수는 start() 로 주입받는다(handover.js 와 같은 방식).
 * - 클릭 속성은 data-wo 만 쓴다(index.html 의 data-act, handover.js 의 data-ho 와 분리).
 * - 예약 건은 Firestore 규칙상 released == true 가 되기 전에는 받는 사람이 읽을 수 없다(화면에서 숨기는 것이 아님).
 *   공개는 호텔체크인API GAS(1시간 트리거, 2026-12-11 1분→1시간)가 하고, 점장 콘솔도 보조로 한다(releaseDue).
 * - 작성·예약은 점장·부점장·매니저 모두(규칙이 직급 확인). 수정·취소·종결과 공개 전 열람은 쓴 사람 본인과 점장(role admin)만.
 *   받는 사람은 '확인' → '완료 보고' 만. (2026-12-08 보스 요청으로 작성 권한 확대)
 * - 보낸 뒤 수정(2026-12-10 보스 요청): 쓴 사람·점장이 진행 중인 건의 제목·내용·기한·긴급을 고친다(받는 사람은 못 바꿈).
 *   고치기 전 내용은 workOrders/{id}/versions/{rev} 에 남고 지울 수 없다(규칙이 같은 저장 묶음을 강제).
 *   받는 사람의 확인·완료 표시는 그대로 두고, 수정 전에 누른 것이면 '수정 전'이라고 표시한다.
 * - 알림 메일·메신저 발송은 이번 범위가 아니다(콘솔 안 안내·배지만).
 */
const MAX_RCPT = 10, PAST_LIMIT = 50, MAX_DAYS = 60;
const LOG_LABEL = { send: '보냄', edit: '수정', seen: '확인', done: '완료 보고', close: '종결', cancel: '취소' };
const SENSITIVE = /(01\d[- .]?\d{3,4}[- .]?\d{4})|비밀번호|비번|password/i;
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const LATE_MIN = 75;   // 공개 지연 경고 기준(분). GAS 가 1시간마다 공개하므로 60분 + 여유 15분 (2026-12-11, 이전 3분)

const fDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
const fClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toDate = v => v && typeof v.toDate === 'function' ? v.toDate() : v instanceof Date ? v : null;
const ms = v => toDate(v)?.getTime() || 0;
const today = () => fDay.format(new Date());
const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const md = ymd => isYmd(ymd) ? `${+ymd.slice(5, 7)}.${+ymd.slice(8, 10)}` : '';
const wd = ymd => isYmd(ymd) ? WEEK[new Date(ymd + 'T00:00:00+09:00').getUTCDay()] : '';
const stamp = v => { const d = toDate(v); if (!d) return ''; return `${md(fDay.format(d))} ${fClock.format(d)}`; };
const whenLong = v => { const d = toDate(v); if (!d) return ''; const s = fDay.format(d); return `${md(s)}(${wd(s)}) ${fClock.format(d)}`; };
const newId = () => 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const str = v => typeof v === 'string' ? v : '';

/** 한국 시간 날짜(YYYY-MM-DD)+시각(HH:MM) → Date. 형식이 틀리면 null */
export function kstDate(ymd, hm) {
  if (!isYmd(ymd) || !/^\d{2}:\d{2}$/.test(hm || '')) return null;
  const d = new Date(`${ymd}T${hm}:00+09:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}
/** 10분 단위 시각 목록 */
/** 작성할 수 있는 직급 — 규칙의 woTitleOk() 와 같아야 한다 */
export const TITLES = ['점장', '부점장', '매니저'];
export const canWrite = me => !!me && TITLES.includes(me.title);
/** 이 건을 관리(수정·취소·종결·공개)할 수 있나: 쓴 사람 본인 또는 점장 */
export const manages = (w, me) => !!me && (me.role === 'admin' || w.fromUid === me.uid);

export const SLOTS = Array.from({ length: 144 }, (_, i) => `${String(Math.floor(i / 6)).padStart(2, '0')}:${String(i % 6 * 10).padStart(2, '0')}`);

/** 받는 사람 한 명의 상태: none(미확인) / seen(확인) / done(완료) */
export function rcptState(w, uid) { const r = (w.rcpt || {})[uid]; return !r ? 'none' : r.doneAt ? 'done' : 'seen'; }

/** 종결 대기(2026-12-18 보스 요청): 공개된 진행 건인데 받는 사람 모두가 완료 보고를 마쳤다 → 쓴 사람·점장이 확인하고 종결할 차례.
 *  받는 사람이 없는(비정상) 문서는 종결 대기로 보지 않는다. 상태값(status)은 바꾸지 않고 화면에서만 판정한다. */
export function awaitingClose(w) {
  const ids = (w && w.toUids) || [];
  return phase(w) === 'open' && ids.length > 0 && ids.every(id => rcptState(w, id) === 'done');
}

/** 몇 번 고쳤는지 */
export const revOf = w => Number.isInteger(w?.rev) && w.rev > 0 ? w.rev : 0;
/** 받는 사람의 확인·완료가 마지막 수정보다 먼저였나 */
export function beforeEdit(w, uid) {
  const r = (w.rcpt || {})[uid], at = ms(w.editedAt);
  if (!r || !at) return false;
  const t = ms(r.doneAt || r.seenAt);
  return !!t && t < at;
}
/** 보낸 뒤 수정 검사 — 기한은 바꿨을 때만 지난 날짜를 막는다(이미 기한이 지난 건의 내용 수정은 허용) */
export function validateRevise(f, old) {
  if (!f.title.trim()) return '중요업무 제목을 적어 주세요.';
  if (f.title.length > 80) return '제목은 80자까지입니다.';
  if (f.memo.length > 2000) return '내용은 2,000자까지입니다.';
  if (f.due && !isYmd(f.due)) return '기한 날짜를 확인해 주세요.';
  if (f.due && f.due !== old.due && f.due < today()) return '새 기한이 이미 지난 날짜입니다. 날짜를 확인해 주세요.';
  if (!changedFields(f, old).length) return '바뀐 내용이 없습니다.';
  return '';
}
export function changedFields(f, old) {
  const out = [];
  if (f.title.trim() !== old.title) out.push('제목');
  if (f.memo.trim() !== old.memo) out.push('내용');
  if (f.due !== old.due) out.push('기한');
  if (f.urgent !== old.urgent) out.push('긴급');
  return out;
}

/** 화면 상태 — scheduled(공개 전) / open(진행) / closed / cancelled */
export function phase(w) { return w.status === 'open' ? (w.released === true ? 'open' : 'scheduled') : w.status; }

/** 권한 — firestore-workorders-rules.txt 와 같은 판정이어야 한다. */
export function can(act, w, me) {
  if (!w || !me || !me.uid) return false;
  const gm = manages(w, me), p = phase(w), mine = (w.toUids || []).includes(me.uid);
  switch (act) {
    case 'edit': return gm && p === 'scheduled';
    case 'revise': return gm && p === 'open';
    case 'cancel': return gm && (p === 'scheduled' || p === 'open');
    case 'close': return gm && p === 'open';
    case 'seen': return mine && p === 'open' && rcptState(w, me.uid) === 'none';
    case 'done': return mine && p === 'open' && rcptState(w, me.uid) === 'seen';
    default: return false;
  }
}

/** 작성 검사 — 규칙과 같은 한도. now 는 ms */
export function validateForm(f, { now, staff, meUid }) {
  if (!f.title.trim()) return '중요업무 제목을 적어 주세요.';
  if (f.title.length > 80) return '제목은 80자까지입니다.';
  if (f.memo.length > 2000) return '내용은 2,000자까지입니다.';
  if (!f.toUids.length) return '받는 사람을 한 명 이상 골라 주세요.';
  if (f.toUids.length > MAX_RCPT) return `받는 사람은 ${MAX_RCPT}명까지입니다.`;
  if (f.toUids.includes(meUid)) return '본인에게는 중요업무를 보낼 수 없습니다.';
  if (f.toUids.some(id => !staff.some(s => s.id === id && s.active === true))) return '사용 중지된 직원이 들어 있습니다. 다시 골라 주세요.';
  if (f.due && !isYmd(f.due)) return '기한 날짜를 확인해 주세요.';
  if (f.scheduled) {
    const at = kstDate(f.date, f.time);
    if (!at) return '보낼 날짜와 시각을 골라 주세요.';
    if (at.getTime() <= now + 60000) return '예약 시각은 지금보다 1분 이상 뒤여야 합니다. 바로 보내려면 ‘지금 보내기’를 고르세요.';
    if (at.getTime() >= now + MAX_DAYS * 864e5) return `예약은 ${MAX_DAYS}일 안으로만 걸 수 있습니다.`;
    if (f.due && f.due < f.date) return '기한이 보내는 날보다 빠릅니다.';
  } else if (f.due && f.due < today()) return '기한이 이미 지났습니다. 날짜를 확인해 주세요.';
  return '';
}

const WO_CSS = `
.wo-tools{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 14px}
.wo-tools .seg{flex-wrap:wrap;margin-right:auto}.wo-tools .seg button{padding:0 12px;white-space:nowrap}
.wo-b{min-height:44px;padding:0 18px;border-radius:999px;border:0;background:var(--sea);color:var(--on-sea);font-weight:700;font-size:14px}
.wo-b.ghost{background:var(--surface2);color:var(--ink);box-shadow:inset 0 0 0 1.5px var(--line)}
.wo-b.danger{background:var(--rust-t);color:var(--rust-ink)}.wo-b.small{min-height:36px;padding:0 13px;font-size:13px}
.wo-b[disabled]{opacity:.5;cursor:not-allowed}
.wo-card{background:var(--surface);border-radius:var(--r);box-shadow:var(--sh-s);margin-bottom:12px;min-width:0;overflow-wrap:anywhere;position:relative}
.wo-card.sealed{background:repeating-linear-gradient(135deg,var(--surface) 0 14px,color-mix(in srgb,var(--amber) 7%,var(--surface)) 14px 15px);box-shadow:var(--sh-s),inset 0 0 0 1.5px color-mix(in srgb,var(--amber) 45%,transparent)}
.wo-card.urgent:not(.sealed)::before{content:"";position:absolute;left:0;top:14px;bottom:14px;width:4px;border-radius:0 4px 4px 0;background:var(--rust)}
.wo-head{display:block;width:100%;text-align:left;border:0;background:transparent;padding:17px 18px 14px;border-radius:var(--r)}
.wo-ttl{display:block;font:600 16.5px/1.4 var(--disp);text-wrap:balance}
.wo-meta,.wo-sub{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:8px;font-size:12.5px;color:var(--ink2)}
.wo-pill{display:inline-flex;align-items:center;gap:5px;min-height:25px;padding:0 10px;border-radius:999px;background:var(--surface2);font-size:12.5px;font-weight:700;color:var(--ink2);white-space:nowrap}
.wo-pill.warn{background:var(--amber-t);color:var(--amber-ink)}.wo-pill.bad{background:var(--rust-t);color:var(--rust-ink)}
.wo-pill.ok{background:var(--glass-t);color:var(--glass-ink)}.wo-pill.sea{background:var(--sea-t);color:var(--sea-d)}
.wo-pill svg{width:14px;height:14px}
.wo-who{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:12px;font-size:13px;font-weight:600}
.wo-p{display:inline-flex;align-items:center;gap:7px}
.wo-dot{width:13px;height:13px;border-radius:50%;border:2px solid var(--line);background:var(--surface);flex:none}
.wo-dot.seen{border-color:var(--sea);background:var(--sea-t)}.wo-dot.done{border-color:var(--glass);background:var(--glass)}
.wo-dot.new{animation:wo-light .9s ease-out}
@keyframes wo-light{0%{transform:scale(.5);box-shadow:0 0 0 0 color-mix(in srgb,var(--glass) 80%,transparent)}60%{transform:scale(1.35)}100%{transform:scale(1);box-shadow:0 0 0 12px transparent}}
.wo-count{color:var(--ink2);font-weight:600;font-variant-numeric:tabular-nums}
.wo-body{border-top:1px solid var(--line);padding:6px 18px 18px}
.wo-note{margin:12px 0 0;padding:11px 14px;border-radius:14px;background:var(--surface2);font-size:14px;white-space:pre-wrap}
.wo-note.bad{background:var(--rust-t);color:var(--rust-ink)}.wo-note.warn{background:var(--amber-t);color:var(--amber-ink)}.wo-note.ok{background:var(--glass-t);color:var(--glass-ink)}
.wo-old{margin:8px 0 0;padding:0;list-style:none}
.wo-old li{margin-top:8px;padding:11px 14px;border-radius:14px;border:1.5px dashed var(--line);font-size:13.5px;color:var(--ink2);white-space:pre-wrap}
.wo-old b{display:block;color:var(--ink);font-size:14px;margin:2px 0}
.wo-edited{color:var(--amber-ink);font-weight:700}
.wo-rl{list-style:none;margin:10px 0 0;padding:0}
.wo-rl li{display:grid;grid-template-columns:20px minmax(0,1fr);gap:2px 10px;padding:10px 0;border-bottom:1px solid var(--line);font-size:14px}
.wo-rl .wo-dot{margin-top:4px}.wo-res{grid-column:2;font-size:13.5px;color:var(--glass-ink);white-space:pre-wrap}.wo-when{grid-column:2;font-size:12.5px;color:var(--ink2)}
.wo-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:12px}
.wo-hint{font-size:13px;color:var(--ink2);margin:0}
.wo-log{margin-top:14px;font-size:13px;color:var(--ink2)}.wo-log ol{margin:8px 0 0;padding-left:20px}
dialog.wo-dlg{width:min(580px,calc(100% - 24px));max-height:calc(100% - 24px);padding:22px}
.wo-dlg h2{font:600 18px/1.35 var(--disp);margin:0 0 4px;overflow-wrap:anywhere}
.wo-f{display:grid;gap:5px;margin-top:13px;min-width:0;border:0;padding:0}.wo-f label,.wo-lab{font-size:13px;font-weight:700;color:var(--ink2)}
.wo-in{width:100%;min-width:0;min-height:44px;padding:9px 13px;border-radius:13px;border:1px solid var(--line);background:var(--surface2);font:inherit;color:var(--ink)}
textarea.wo-in{min-height:90px;resize:vertical}.wo-in[disabled]{opacity:.6}
.wo-off .wo-in{opacity:.4;cursor:not-allowed}.wo-off label{opacity:.45}
.wo-two{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:0 10px}
.wo-picks{display:flex;flex-wrap:wrap;gap:8px;margin-top:4px}
.wo-pick{display:inline-flex;align-items:center;gap:7px;min-height:40px;padding:0 14px 0 11px;border-radius:999px;background:var(--surface2);box-shadow:inset 0 0 0 1.5px var(--line);font-size:14px;cursor:pointer}
.wo-pick input{width:17px;height:17px;accent-color:var(--sea)}.wo-pick:has(input:checked){background:var(--sea-t);box-shadow:inset 0 0 0 1.5px var(--sea)}
.wo-pick:has(input:focus-visible){outline:2px solid var(--sea);outline-offset:2px}
.wo-ck{display:flex;gap:8px;align-items:center;font-size:14px;min-height:36px}.wo-ck input{width:18px;height:18px;accent-color:var(--sea)}
.wo-err{min-height:1.5em;margin:12px 0 0;color:var(--rust-ink);font-size:13.5px;font-weight:700}
@media (prefers-reduced-motion:reduce){.wo-dot.new{animation:none}}
`;
const CLOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>';

/**
 * @param {object} ctx
 * @param {object} ctx.db  Firestore 인스턴스
 * @param {object} ctx.fs  firebase-firestore 모듈
 * @param {() => object|null} ctx.me  현재 직원 {uid,name,role}
 * @param {(msg:string, ms?:number) => void} ctx.toast
 * @param {() => void} ctx.refresh  콘솔의 배지·경고·화면 다시 그리기
 * @param {() => void} [ctx.alert]  완료 보고 도착 시 소리·바탕화면 알림(콘솔이 소리 켜짐·알림 허용 상태일 때만 실제로 울림)
 */
export function start(ctx) {
  const { db, fs, toast } = ctx;
  const S = {
    live: [], past: [], staff: [], liveLoaded: false, staffLoaded: false, pastLoaded: false, pastLoading: false,
    errors: {}, view: 'in', open: new Set(), logs: new Map(), vers: new Map(), oldOpen: new Set(), ask: null, busy: false, primed: false, mine: new Set(),
    resultFor: null, resultText: '', fresh: null, releasing: new Set()
  };
  let form = null, dead = false, target = null, opener = null;
  const unsubs = [];
  const me = () => ctx.me();
  const gm = () => me()?.role === 'admin';
  const src = { recv: [], own: [], recvOk: false, ownOk: false };   // 직원: 받은 건 + 내가 쓴 건 두 구독을 합친다

  const style = document.createElement('style'); style.id = 'wo-style'; style.textContent = WO_CSS; document.head.appendChild(style);
  const dlg = document.createElement('dialog'); dlg.className = 'wo-dlg'; dlg.setAttribute('aria-label', '중요업무'); document.body.appendChild(dlg);

  const safeRefresh = () => { if (dead) return; try { ctx.refresh(); } catch (e) { console.error('[workorder] refresh', e); } };
  const fail = key => e => { console.error('[workorder]', key, e); S.errors[key] = e && e.code === 'permission-denied' ? 'denied' : 'error'; if (key === 'live') S.liveLoaded = true; if (key === 'staff') S.staffLoaded = true; safeRefresh(); };
  const read = d => ({ ...d.data({ serverTimestamps: 'estimate' }), id: d.id });
  const byRelease = a => a.sort((x, y) => ms(y.releaseAt) - ms(x.releaseAt));

  /* 1분마다: 점장 콘솔이 지난 예약을 공개(GAS 보조), 화면의 남은 시간·기한 표시 갱신 */
  const tick = setInterval(() => { if (dead) return; releaseDue(); safeRefresh(); }, 60000);

  /* ───────── 조회 ─────────
   * 점장: 진행 중(status == open) 전체 — 예약 건 포함. 규칙상 점장은 모두 읽을 수 있다.
   * 부점장·매니저: ① 나에게 온 것 중 공개된 진행 건(규칙이 released == true 조건을 요구) + ② 내가 쓴 진행 건(fromUid == 나). */
  function subscribe() {
    const u = me(); if (!u) return;
    try {
      const C = fs.collection(db, 'workOrders');
      const apply = () => {
        if (!gm() && !(src.recvOk && src.ownOk)) return;
        const byId = new Map();
        (gm() ? src.recv : [...src.own, ...src.recv]).forEach(w => byId.set(w.id, w));
        const next = byRelease([...byId.values()]);
        announce(next);
        next.forEach(w => { const old = S.live.find(x => x.id === w.id); if (!old || ms(old.updatedAt) !== ms(w.updatedAt)) { S.logs.delete(w.id); if (S.open.has(w.id)) loadLogs(w.id); }
          if (old && revOf(old) !== revOf(w)) { S.vers.delete(w.id); if (S.oldOpen.has(w.id)) loadVersions(w.id); } });
        if (S.live.some(o => !next.some(n => n.id === o.id))) { S.pastLoaded = false; if (S.view === 'past') loadPast(); }
        S.live = next; S.liveLoaded = true; delete S.errors.live; S.primed = true;
        releaseDue(); safeRefresh();
      };
      if (gm()) {
        unsubs.push(fs.onSnapshot(fs.query(C, fs.where('status', '==', 'open')), snap => { src.recv = snap.docs.map(read); apply(); }, fail('live')));
      } else {
        unsubs.push(fs.onSnapshot(fs.query(C, fs.where('toUids', 'array-contains', u.uid), fs.where('released', '==', true), fs.where('status', '==', 'open')), snap => { src.recv = snap.docs.map(read); src.recvOk = true; apply(); }, fail('live')));
        unsubs.push(fs.onSnapshot(fs.query(C, fs.where('fromUid', '==', u.uid), fs.where('status', '==', 'open')), snap => { src.own = snap.docs.map(read); src.ownOk = true; apply(); }, fail('live')));
      }
      unsubs.push(fs.onSnapshot(fs.collection(db, 'staff'), snap => {
        S.staff = snap.docs.map(d => ({ ...d.data(), id: d.id })); S.staffLoaded = true; delete S.errors.staff; safeRefresh();
      }, fail('staff')));
    } catch (e) { fail('live')(e); }
  }

  /* 콘솔 안내(소리 없음). 내가 방금 한 행위는 알리지 않는다. */
  function announce(next) {
    if (!S.primed) return;
    const u = me(); if (!u) return;
    let ring = false;
    for (const w of next) {
      if (S.mine.has(w.id)) continue;
      const old = S.live.find(x => x.id === w.id), toMe = (w.toUids || []).includes(u.uid);
      if (toMe && w.released === true && (!old || old.released !== true)) { toast(w.urgent ? '긴급 중요업무가 도착했습니다. 중요업무(인계포함) 탭에서 확인해 주세요.' : '새 중요업무가 도착했습니다. 중요업무(인계포함) 탭에서 확인해 주세요.', 7000); continue; }
      if (toMe && old && revOf(w) > revOf(old)) toast(`‘${w.title}’ 중요업무 내용이 수정됐습니다. 다시 확인해 주세요.`, 8000);
      if (!old || !manages(w, u)) continue;   // 완료 보고 알림: 종결 권한이 있는 쓴 사람·점장(2026-12-18)
      const newly = (w.toUids || []).filter(id => rcptState(w, id) === 'done' && rcptState(old, id) !== 'done');
      if (!newly.length) continue;
      const who = newly.map(id => (w.toNames || {})[id] || '받는 사람').join(', ');
      toast(awaitingClose(w) ? `${who}님이 ‘${w.title}’ 완료를 보고했습니다. 모두 끝났으니 확인하고 종결해 주세요.` : `${who}님이 ‘${w.title}’ 완료를 보고했습니다.`, 8000);
      ring = true;
    }
    if (ring) { try { ctx.alert?.(); } catch (e) { console.error('[workorder] alert', e); } }   // 소리·바탕화면 알림은 한 번에 한 번
    for (const old of S.live) {
      if (next.some(n => n.id === old.id) || S.mine.has(old.id)) continue;
      if ((old.toUids || []).includes(u.uid) && old.released === true) toast('받은 중요업무 1건이 끝났습니다(종결 또는 취소). 지난 건에서 볼 수 있습니다.', 6000);
    }
  }

  /* 점장 콘솔의 보조 공개: 예약 시각이 지난 미공개 건. 규칙이 서버 시각으로 다시 확인하므로 화면 시계가 빨라도 일찍 공개되지 않는다.
   * 실패(시각 전·다른 콘솔이 먼저 공개)는 조용히 넘긴다. GAS 가 1시간마다 같은 일을 한다. */
  function releaseDue() {
    const u = me(); if (!u || dead) return;
    const now = Date.now();
    S.live.filter(w => manages(w, u) && w.status === 'open' && w.released === false && ms(w.releaseAt) && ms(w.releaseAt) <= now - 5000 && !S.releasing.has(w.id)).forEach(w => {
      S.releasing.add(w.id);
      fs.updateDoc(fs.doc(db, 'workOrders', w.id), { released: true, releasedAt: fs.serverTimestamp() })
        .catch(e => { if (e?.code !== 'permission-denied') console.error('[workorder] release', e); })
        .finally(() => setTimeout(() => S.releasing.delete(w.id), 30000));
    });
  }

  async function loadPast() {
    if (S.pastLoading) return;
    const u = me(); if (!u) return;
    S.pastLoading = true; delete S.errors.past; safeRefresh();
    try {
      const C = fs.collection(db, 'workOrders');
      // 점장: 끝난 건 전체(endedAt 이 있는 문서만 정렬됨). 직원: 나에게 공개됐다가 끝난 건.
      const qs = gm()
        ? [fs.query(C, fs.orderBy('endedAt', 'desc'), fs.limit(PAST_LIMIT))]
        : [fs.query(C, fs.where('toUids', 'array-contains', u.uid), fs.where('released', '==', true), fs.where('status', 'in', ['closed', 'cancelled'])),
           fs.query(C, fs.where('fromUid', '==', u.uid), fs.where('status', 'in', ['closed', 'cancelled']))];
      const snaps = await Promise.all(qs.map(q => fs.getDocs(q)));
      const byId = new Map(); snaps.forEach(sn => sn.docs.forEach(d => byId.set(d.id, read(d))));
      S.past = [...byId.values()].sort((x, y) => ms(y.endedAt) - ms(x.endedAt)).slice(0, PAST_LIMIT); S.pastLoaded = true;
    } catch (e) { fail('past')(e); }
    S.pastLoading = false; safeRefresh();
  }
  async function loadLogs(id) {
    S.logs.set(id, { loading: true, rows: [] });
    try {
      const snap = await fs.getDocs(fs.query(fs.collection(db, 'workOrders', id, 'logs'), fs.orderBy('at', 'desc'), fs.limit(40)));
      S.logs.set(id, { loading: false, rows: snap.docs.map(read) });
    } catch (e) { console.error('[workorder] logs', e); S.logs.set(id, { loading: false, rows: [], error: true }); }
    safeRefresh();
  }
  async function loadVersions(id) {
    S.vers.set(id, { loading: true, rows: [] });
    try {
      const snap = await fs.getDocs(fs.query(fs.collection(db, 'workOrders', id, 'versions'), fs.orderBy('rev', 'desc'), fs.limit(30)));
      S.vers.set(id, { loading: false, rows: snap.docs.map(read) });
    } catch (e) { console.error('[workorder] versions', e); S.vers.set(id, { loading: false, rows: [], error: true }); }
    safeRefresh();
  }
  const find = id => S.live.find(w => w.id === id) || S.past.find(w => w.id === id);

  /* ───────── 저장 ───────── */
  const ref = id => fs.doc(db, 'workOrders', id);
  function addLog(batch, id, action, note = '') {
    const u = me();
    batch.set(fs.doc(fs.collection(db, 'workOrders', id, 'logs')), { uid: u.uid, name: u.name, action, note: String(note).slice(0, 600), at: fs.serverTimestamp() });
  }
  const moved = action => ({ lastAction: action, actionAt: fs.serverTimestamp(), updatedAt: fs.serverTimestamp() });

  async function commit(id, build, okMsg) {
    if (S.busy) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { toast('인터넷 연결이 끊겨 저장하지 않았습니다. 연결 후 다시 눌러 주세요.', 5000); return false; }
    S.busy = true; S.mine.add(id); safeRefresh(); setDialogBusy(true);
    let ok = false;
    try { const batch = fs.writeBatch(db); build(batch); await batch.commit(); ok = true; S.logs.delete(id); toast(okMsg); }
    catch (e) {
      console.error('[workorder] save', e);
      toast(e && e.code === 'permission-denied' ? '상태가 바뀌었거나(이미 공개·종결 등) 권한이 없어 저장하지 못했습니다. 화면을 다시 확인해 주세요.' : '저장하지 못했습니다. 잠시 후 다시 눌러 주세요.', 6000);
    }
    setTimeout(() => S.mine.delete(id), 3000);
    S.busy = false; setDialogBusy(false);
    if (ok && S.open.has(id)) loadLogs(id);
    safeRefresh(); return ok;
  }

  async function run(act, w, arg) {
    const u = me();
    if (!can(act, w, u)) { toast('상태가 바뀌었습니다. 화면을 다시 확인해 주세요.'); safeRefresh(); return false; }
    const id = w.id;
    if (act === 'seen') return commit(id, b => { b.update(ref(id), { [`rcpt.${u.uid}`]: { name: u.name, seenAt: fs.serverTimestamp() }, ...moved('seen') }); addLog(b, id, 'seen'); }, '확인했다고 알렸습니다.');
    if (act === 'done') {
      const r = w.rcpt[u.uid], result = String(arg || '').trim().slice(0, 500);
      S.fresh = { id: id + u.uid, at: 0 };
      // 이름·확인 시각은 저장된 값 그대로 보내야 규칙이 통과시킨다
      return commit(id, b => { b.update(ref(id), { [`rcpt.${u.uid}`]: { name: r.name, seenAt: r.seenAt, doneAt: fs.serverTimestamp(), result }, ...moved('done') }); addLog(b, id, 'done', result.slice(0, 80)); }, '완료를 보고했습니다.');
    }
    if (act === 'close') return commit(id, b => { b.update(ref(id), { status: 'closed', endedAt: fs.serverTimestamp(), closedByName: u.name, ...moved('close') }); addLog(b, id, 'close'); }, '종결했습니다. 지난 건에서 볼 수 있습니다.');
    if (act === 'cancel') return commit(id, b => { b.update(ref(id), { status: 'cancelled', endedAt: fs.serverTimestamp(), closedByName: u.name, ...moved('cancel') }); addLog(b, id, 'cancel', phase(w) === 'scheduled' ? '공개 전 취소' : ''); }, phase(w) === 'scheduled' ? '예약을 취소했습니다. 받는 사람에게는 보이지 않습니다.' : '중요업무를 취소했습니다.');
    return false;
  }

  /* ───────── 대화상자(작성·수정) ───────── */
  const val = id => { const el = dlg.querySelector('#' + id); return el ? el.value : ''; };
  const setErr = t => { const el = dlg.querySelector('.wo-err'); if (el) el.textContent = t; };
  function setDialogBusy(b) { dlg.querySelectorAll('button').forEach(el => { if (el.dataset.wo !== 'dlg-close') el.disabled = b; }); }
  function openDlg(html) {
    if (!dlg.open) { const a = document.activeElement; opener = a?.dataset?.fk || null; }
    dlg.innerHTML = html; if (!dlg.open) dlg.showModal();
  }
  function closeDlg() { form = null; if (dlg.open) dlg.close(); dlg.innerHTML = ''; backToOpener(); }
  function backToOpener() { if (dead || !opener) return; const k = opener; opener = null; setTimeout(() => { const el = target && [...target.querySelectorAll('[data-fk]')].find(x => x.dataset.fk === k); el?.focus({ preventScroll: true }); }, 0); }

  function defaultSlot() {   // 기본 예약: 내일 09:00
    const d = new Date(Date.now() + 864e5); return { date: fDay.format(d), time: '09:00' };
  }
  /* 보낸 뒤 수정: 받는 사람·보내는 시각은 바꾸지 않는다 */
  function openRevise(w) {
    const old = { title: str(w.title), memo: str(w.memo), due: str(w.due), urgent: w.urgent === true };
    form = { id: w.id, mode: 'revise', ...old, old, rev: revOf(w), warned: '' };
    openDlg(`<h2 id="wo-h">중요업무 고치기</h2><p class="wo-hint">고치기 전 내용은 기록에 남고 지울 수 없습니다. 받는 사람은 그대로입니다.</p>
      <div class="wo-f"><label for="wo-ttl-in">무엇을 해야 하나요?</label><input class="wo-in" id="wo-ttl-in" maxlength="80" value="${esc(form.title)}"></div>
      <div class="wo-f"><label for="wo-memo">자세한 내용 (선택)</label><textarea class="wo-in" id="wo-memo" maxlength="2000" rows="6">${esc(form.memo)}</textarea></div>
      <div class="wo-two"><div class="wo-f"><label for="wo-due">기한 (선택)</label><input class="wo-in" type="date" id="wo-due" value="${esc(form.due)}"></div><div class="wo-f"><span class="wo-lab">중요도</span><label class="wo-ck"><input type="checkbox" id="wo-urgent"${form.urgent ? ' checked' : ''}>긴급으로 표시</label></div></div>
      <p class="wo-err" role="alert"></p>
      <div class="wo-actions"><button type="button" class="wo-b" data-wo="f-send" id="wo-send">고친 내용 저장</button><button type="button" class="wo-b ghost" data-wo="dlg-close">닫기</button></div>`);
    dlg.querySelector('#wo-memo')?.focus();
  }
  async function submitRevise() {
    const f = form, u = me();
    f.title = val('wo-ttl-in'); f.memo = val('wo-memo'); f.due = val('wo-due'); f.urgent = !!dlg.querySelector('#wo-urgent')?.checked;
    const cur = S.live.find(w => w.id === f.id);
    if (!cur || !can('revise', cur, u)) { setErr('종결·취소됐거나 권한이 바뀌어 저장할 수 없습니다. 적은 내용을 복사해 둔 뒤 닫아 주세요.'); return; }
    if (revOf(cur) !== f.rev) { setErr('그 사이 다른 사람이 먼저 고쳤습니다. 적은 내용을 복사해 둔 뒤 닫고 다시 ‘고치기’를 눌러 주세요.'); return; }
    const problem = validateRevise(f, f.old);
    if (problem) { setErr(problem); return; }
    const words = f.title + '\n' + f.memo;
    if (f.warned !== words && SENSITIVE.test(words)) { f.warned = words; setErr('연락처나 비밀번호로 보이는 내용이 있습니다. 저장하면 지울 수 없는 기록에 남습니다. 그대로 두려면 한 번 더 눌러 주세요.'); return; }
    const rev = f.rev + 1, what = changedFields(f, f.old).join(', ');
    const ok = await commit(f.id, b => {
      b.set(fs.doc(db, 'workOrders', f.id, 'versions', String(rev)), { rev, ...f.old, uid: u.uid, name: u.name, at: fs.serverTimestamp() });
      b.update(ref(f.id), { title: f.title.trim(), memo: f.memo.trim(), due: f.due, urgent: f.urgent, rev, editedAt: fs.serverTimestamp(), editedByName: u.name, ...moved('edit') });
      addLog(b, f.id, 'edit', `${what} 수정`);
    }, '고쳤습니다. 이전 내용은 ‘수정 전 내용’에 남았습니다.');
    if (ok) { S.vers.delete(f.id); if (S.oldOpen.has(f.id)) loadVersions(f.id); closeDlg(); safeRefresh(); }
    else if (form) setErr('저장하지 못했습니다. 적은 내용은 그대로 있습니다. 계속 안 되면 점장에게 알려 주세요.');
  }
  function openForm(w) {
    const u = me();
    if (!S.staffLoaded || S.errors.staff) { toast('직원 목록을 불러오지 못해 작성할 수 없습니다. 새로고침해 주세요.', 5000); return; }
    if (!S.staff.some(s => s.id !== u.uid && s.active === true)) { toast('중요업무를 받을 직원이 없습니다.'); return; }
    const slot = w ? { date: fDay.format(toDate(w.releaseAt) || new Date()), time: fClock.format(toDate(w.releaseAt) || new Date()) } : defaultSlot();
    form = w
      ? { id: w.id, mode: 'edit', title: str(w.title), memo: str(w.memo), due: str(w.due), urgent: w.urgent === true, toUids: [...(w.toUids || [])], scheduled: true, date: slot.date, time: SLOTS.includes(slot.time) ? slot.time : '09:00', warned: '', updatedAt: ms(w.updatedAt) }
      : { id: newId(), mode: 'new', title: '', memo: '', due: '', urgent: false, toUids: [], scheduled: false, date: slot.date, time: slot.time, warned: '' };
    drawForm();
    dlg.querySelector('#wo-ttl-in')?.focus();
  }
  function readForm() {
    if (!form) return;
    form.title = val('wo-ttl-in'); form.memo = val('wo-memo'); form.due = val('wo-due');
    form.urgent = !!dlg.querySelector('#wo-urgent')?.checked;
    form.toUids = [...dlg.querySelectorAll('input[name="wo-to"]:checked')].map(x => x.value);
    form.scheduled = dlg.querySelector('input[name="wo-when"]:checked')?.value === 'later';
    form.date = val('wo-date'); form.time = val('wo-time');
  }
  // '지금 보내기'면 날짜·시각을 흐리게 + 입력 불가(disabled: 탭 이동에서도 빠짐). 값은 지우지 않아 예약으로 돌아오면 그대로 쓴다.
  // 저장 때는 scheduled 가 false 면 날짜·시각을 아예 쓰지 않는다(save 의 when 참고) → 남아 있는 값이 섞이지 않는다.
  function slotHint(later) { return later ? '정한 시각부터 1시간 안에 보입니다. 바로 보여야 하면 지금 보내기를 고르세요.' : '지금 보내기는 보내는 즉시 보입니다. 날짜·시각은 예약을 고르면 정할 수 있습니다.'; }
  function setSlot(later) {
    const box = dlg.querySelector('#wo-slot'); if (!box) return;
    box.classList.toggle('wo-off', !later);
    box.querySelectorAll('input,select').forEach(x => { x.disabled = !later; });
    const h = dlg.querySelector('#wo-slot-hint'); if (h) h.textContent = slotHint(later);
  }
  function drawForm() {
    const u = me(), edit = form.mode === 'edit';
    const people = S.staff.filter(s => s.id !== u.uid && (s.active === true || form.toUids.includes(s.id))).sort((a, b) => String(a.name).localeCompare(String(b.name), 'ko'));
    openDlg(`<h2 id="wo-h">${edit ? '예약한 중요업무 고치기' : '새 중요업무'}</h2><p class="wo-hint">${edit ? '공개되기 전까지만 고칠 수 있습니다.' : '받는 사람과 점장만 볼 수 있습니다. 예약하면 그 시각까지는 받는 사람에게도 보이지 않습니다.'}</p>
      <div class="wo-f"><label for="wo-ttl-in">무엇을 해야 하나요?</label><input class="wo-in" id="wo-ttl-in" maxlength="80" value="${esc(form.title)}" placeholder="예: 1701호 욕실 실리콘 재시공 업체 일정 잡기"></div>
      <div class="wo-f"><label for="wo-memo">자세한 내용 (선택)</label><textarea class="wo-in" id="wo-memo" maxlength="2000">${esc(form.memo)}</textarea></div>
      <fieldset class="wo-f"><legend class="wo-lab">받는 사람 (최대 ${MAX_RCPT}명)</legend><div class="wo-picks">${people.map(s => `<label class="wo-pick"><input type="checkbox" name="wo-to" value="${esc(s.id)}"${form.toUids.includes(s.id) ? ' checked' : ''}>${esc(s.name)}${s.title ? ' · ' + esc(s.title) : ''}${s.active === true ? '' : ' (사용 중지)'}</label>`).join('')}</div></fieldset>
      <div class="wo-two"><div class="wo-f"><label for="wo-due">기한 (선택)</label><input class="wo-in" type="date" id="wo-due" value="${esc(form.due)}"></div><div class="wo-f"><span class="wo-lab">중요도</span><label class="wo-ck"><input type="checkbox" id="wo-urgent"${form.urgent ? ' checked' : ''}>긴급으로 표시</label></div></div>
      <fieldset class="wo-f"><legend class="wo-lab">언제 보일까요?</legend>
        <label class="wo-ck"><input type="radio" name="wo-when" value="now"${form.scheduled ? '' : ' checked'}>지금 보내기</label>
        <label class="wo-ck"><input type="radio" name="wo-when" value="later"${form.scheduled ? ' checked' : ''}>예약 — 정한 시각에 받는 사람에게 보입니다 (한국 시간)</label>
        <div class="wo-two${form.scheduled ? '' : ' wo-off'}" id="wo-slot" aria-describedby="wo-slot-hint"><div class="wo-f"><label for="wo-date">날짜</label><input class="wo-in" type="date" id="wo-date" value="${esc(form.date)}" min="${today()}"${form.scheduled ? '' : ' disabled'}></div><div class="wo-f"><label for="wo-time">시각 (10분 단위)</label><select class="wo-in" id="wo-time"${form.scheduled ? '' : ' disabled'}>${SLOTS.map(t => `<option${t === form.time ? ' selected' : ''}>${t}</option>`).join('')}</select></div></div>
        <p class="wo-hint" id="wo-slot-hint">${slotHint(form.scheduled)}</p>
      </fieldset>
      <p class="wo-err" role="alert"></p>
      <div class="wo-actions"><button type="button" class="wo-b" data-wo="f-send" id="wo-send">${form.scheduled ? '예약하기' : '보내기'}</button><button type="button" class="wo-b ghost" data-wo="dlg-close">닫기</button></div>`);
  }
  async function submitForm() {
    if (!form || S.busy) return;
    if (form.mode === 'revise') return submitRevise();
    readForm();
    const f = form, u = me(), now = Date.now();
    if (f.mode === 'edit') {
      const cur = S.live.find(w => w.id === f.id);
      if (!cur || phase(cur) !== 'scheduled') { closeDlg(); toast('이미 공개됐거나 취소된 중요업무입니다. 공개된 뒤에는 고칠 수 없습니다.', 6000); safeRefresh(); return; }
    }
    const problem = validateForm(f, { now, staff: S.staff, meUid: u.uid });
    if (problem) { setErr(problem); return; }
    const words = f.title + '\n' + f.memo;
    if (f.warned !== words && SENSITIVE.test(words)) { f.warned = words; setErr('연락처나 비밀번호로 보이는 내용이 있습니다. 지우거나, 그대로 두려면 한 번 더 눌러 주세요.'); return; }
    const toNames = Object.fromEntries(f.toUids.map(id => [id, S.staff.find(s => s.id === id)?.name || '']));
    const at = f.scheduled ? kstDate(f.date, f.time) : null;
    const when = f.scheduled
      ? { scheduled: true, releaseAt: fs.Timestamp.fromDate(at), released: false, releasedAt: null }
      : { scheduled: false, releaseAt: fs.serverTimestamp(), released: true, releasedAt: fs.serverTimestamp() };
    const body = { title: f.title.trim(), memo: f.memo.trim(), due: f.due, urgent: f.urgent, toUids: f.toUids, toNames, ...when };
    const names = f.toUids.map(id => toNames[id]).join(', ');
    let ok;
    if (f.mode === 'edit') {
      ok = await commit(f.id, b => { b.update(ref(f.id), { ...body, ...moved('edit') }); addLog(b, f.id, 'edit', f.scheduled ? `공개 ${whenLong(at)}` : '지금 보내기로 변경'); },
        f.scheduled ? `고쳤습니다. ${whenLong(at)}에 보입니다.` : '고쳐서 바로 보냈습니다.');
    } else {
      ok = await commit(f.id, b => {
        b.set(ref(f.id), { ...body, fromUid: u.uid, fromName: u.name, status: 'open', rcpt: {}, createdAt: fs.serverTimestamp(), ...moved('send') });
        addLog(b, f.id, 'send', (f.scheduled ? `예약 ${whenLong(at)} · ` : '') + names);
      }, f.scheduled ? `예약했습니다. ${whenLong(at)}에 ${names}님에게 보입니다.` : `${names}님에게 보냈습니다.`);
    }
    if (ok) { S.view = f.scheduled ? 'sched' : 'sent'; S.open.add(f.id); loadLogs(f.id); closeDlg(); safeRefresh(); }
    else if (form) setErr('저장하지 못했습니다. 입력한 내용은 그대로 있습니다. 예약 시각이 이미 지났다면 시각을 바꿔 주세요.');
  }

  /* ───────── 그리기 ───────── */
  function visible() {
    const u = me();
    if (S.view === 'past') return S.past;
    if (S.view === 'in') return S.live.filter(w => (w.toUids || []).includes(u.uid) && w.released === true);
    if (S.view === 'sched') return S.live.filter(w => phase(w) === 'scheduled').sort((x, y) => ms(x.releaseAt) - ms(y.releaseAt));
    const sent = S.live.filter(w => phase(w) === 'open' && (gm() || w.fromUid === u.uid));   // sent: 점장=공개된 진행 건 전체, 그 외=내가 보낸 건
    return [...sent.filter(awaitingClose), ...sent.filter(w => !awaitingClose(w))];   // 종결 대기를 맨 위로(각 묶음 안의 순서는 그대로)
  }
  const dueLate = w => phase(w) === 'open' && isYmd(w.due) && w.due < today() && (w.toUids || []).some(id => rcptState(w, id) !== 'done');
  function dotHtml(w, id) {
    const st = rcptState(w, id), cls = st === 'none' ? '' : ' ' + st;
    let fresh = '';
    if (S.fresh && S.fresh.id === w.id + id && st === 'done') {
      if (!S.fresh.at) S.fresh.at = Date.now();
      const passed = Date.now() - S.fresh.at;
      if (passed < 900) fresh = ` new" style="animation-delay:-${passed}ms`; else S.fresh = null;
    }
    return `<i class="wo-dot${cls}${fresh}" aria-hidden="true"></i>`;
  }
  const STLABEL = { none: '확인 전', seen: '확인함', done: '완료' };
  function whoHtml(w) {
    const ids = w.toUids || [], done = ids.filter(id => rcptState(w, id) === 'done').length;
    if (phase(w) === 'scheduled') return `<span class="wo-who"><span>받는 사람: ${ids.map(id => esc((w.toNames || {})[id] || '?')).join(', ')}</span></span>`;
    return `<span class="wo-who">${ids.map(id => `<span class="wo-p">${dotHtml(w, id)}${esc((w.toNames || {})[id] || '?')}<span class="sr"> ${STLABEL[rcptState(w, id)]}</span></span>`).join('')}<span class="wo-count">${done}/${ids.length} 완료</span></span>`;
  }
  function pillsHtml(w) {
    const p = phase(w), u = me(), out = [];
    if (p === 'scheduled') {
      const late = ms(w.releaseAt) < Date.now() - LATE_MIN * 60000;
      out.push(`<span class="wo-pill ${late ? 'bad' : 'warn'}">${CLOCK}${late ? '공개 지연 · ' : ''}${esc(whenLong(w.releaseAt))} 공개</span>`);
    } else if (p === 'open') {
      const mine = (w.toUids || []).includes(u.uid);
      if (manages(w, u) && awaitingClose(w)) out.push('<span class="wo-pill ok">종결 대기</span>');
      else if (mine) { const st = rcptState(w, u.uid); out.push(`<span class="wo-pill ${st === 'none' ? 'warn' : st === 'seen' ? 'sea' : 'ok'}">${st === 'none' ? '확인 전' : st === 'seen' ? '진행 중' : '완료 보고함'}</span>`); }
      else out.push('<span class="wo-pill sea">진행 중</span>');
    } else out.push(`<span class="wo-pill${p === 'closed' ? ' ok' : ''}">${p === 'closed' ? '종결' : '취소'}</span>`);
    if (w.urgent) out.push('<span class="wo-pill bad">긴급</span>');
    if (revOf(w)) out.push(`<span class="wo-pill warn">수정됨 ${esc(stamp(w.editedAt))}</span>`);
    if (isYmd(w.due)) out.push(dueLate(w) ? `<span class="wo-pill bad">기한 지남 ${md(w.due)}</span>` : `<span class="wo-pill${w.due === today() && p === 'open' ? ' warn' : ''}">기한 ${md(w.due)}(${wd(w.due)})${w.due === today() && p === 'open' ? ' 오늘' : ''}</span>`);
    out.push(`<span>${esc(w.fromName || '')} · ${esc(stamp(w.released === true ? (w.releasedAt || w.releaseAt) : w.createdAt))}${w.released === true ? '' : ' 작성'}</span>`);
    return out.join('');
  }
  function cardHtml(w) {
    const u = me(), open = S.open.has(w.id), p = phase(w);
    let body = '';
    if (open) {
      const a = [], off = S.busy ? ' disabled' : '';
      const btn = (act, text, cls = '') => `<button type="button" class="wo-b ${cls}" data-wo="${act}" data-id="${esc(w.id)}" data-fk="${act}-${esc(w.id)}"${off}>${text}</button>`;
      if (can('seen', w, u)) a.push(btn('seen', '확인했습니다'));
      if (can('done', w, u)) {
        a.push(S.resultFor === w.id
          ? `<div class="wo-f" style="width:100%"><label for="wo-res-${esc(w.id)}">처리 결과 (선택)</label><textarea class="wo-in" id="wo-res-${esc(w.id)}" maxlength="500" data-wo-result>${esc(S.resultText)}</textarea><div class="wo-actions">${btn('done', '완료 보고 보내기')}<button type="button" class="wo-b ghost small" data-wo="close-result">닫기</button></div></div>`
          : btn('open-result', '완료 보고'));
      }
      if (can('edit', w, u)) a.push(btn('edit', '고치기', 'ghost'));
      if (can('revise', w, u)) a.push(btn('revise', '고치기', 'ghost'));
      if (can('close', w, u)) a.push(btn('close', '확인하고 종결'));
      if (can('cancel', w, u)) { const asking = S.ask === 'x' + w.id; a.push(btn('cancel', asking ? '한 번 더 누르면 취소합니다' : (p === 'scheduled' ? '예약 취소' : '중요업무 취소'), asking ? 'danger' : 'ghost')); }
      if (p === 'open' && manages(w, u) && (w.toUids || []).some(id => rcptState(w, id) !== 'done')) a.push('<p class="wo-hint">모두 완료하지 않아도 종결할 수 있습니다.</p>');
      const waitNote = manages(w, u) && awaitingClose(w) ? '<div class="wo-note ok">받는 사람 모두 완료를 보고했습니다. 결과를 확인하고 ‘확인하고 종결’을 눌러 주세요.</div>' : '';
      const rows = p === 'scheduled' ? '' : `<ul class="wo-rl">${(w.toUids || []).map(id => { const r = (w.rcpt || {})[id]; return `<li>${dotHtml(w, id)}<span><b>${esc((w.toNames || {})[id] || '?')}</b> · ${STLABEL[rcptState(w, id)]}${beforeEdit(w, id) ? ' <span class="wo-edited">(수정 전 내용 기준)</span>' : ''}</span>${r ? `<span class="wo-when">확인 ${esc(stamp(r.seenAt))}${r.doneAt ? ` · 완료 ${esc(stamp(r.doneAt))}` : ''}</span>` : ''}${r && r.result ? `<span class="wo-res">결과: ${esc(r.result)}</span>` : ''}</li>`; }).join('')}</ul>`;
      const lg = S.logs.get(w.id);
      const logHtml = !lg ? '' : `<div class="wo-log"><span class="wo-lab">기록</span>${lg.loading ? '<p class="wo-hint">불러오는 중입니다.</p>' : lg.error ? '<p class="wo-hint">기록을 불러오지 못했습니다. 카드를 닫았다가 다시 열어 주세요.</p>' : !lg.rows.length ? '<p class="wo-hint">기록이 없습니다.</p>' : `<ol>${[...lg.rows].reverse().map(r => `<li>${esc(stamp(r.at))} ${esc(r.name)} ${esc(LOG_LABEL[r.action] || r.action)}${r.note ? ': ' + esc(r.note) : ''}</li>`).join('')}</ol>`}</div>`;
      const sealNote = p === 'scheduled' ? `<div class="wo-note warn">${esc(whenLong(w.releaseAt))}까지는 받는 사람에게 보이지 않습니다. 그 전까지 고치거나 취소할 수 있습니다.</div>` : '';
      let oldHtml = '';
      if (revOf(w)) {
        const shown = S.oldOpen.has(w.id), v = S.vers.get(w.id);
        const list = !shown ? '' : !v || v.loading ? '<p class="wo-hint">불러오는 중입니다.</p>' : v.error ? '<p class="wo-hint">수정 전 내용을 불러오지 못했습니다. 접었다가 다시 눌러 주세요.</p>'
          : `<ul class="wo-old">${v.rows.map(r => `<li>${esc(stamp(r.at))} ${esc(r.name)}님이 고치기 전<b>${esc(r.title)}</b>${r.memo ? esc(r.memo) : '(내용 없음)'}\n기한 ${r.due ? esc(md(r.due)) : '없음'}${r.urgent ? ' · 긴급' : ''}</li>`).join('')}</ul>`;
        oldHtml = `<div class="wo-actions"><button type="button" class="wo-b ghost small" data-wo="old" data-id="${esc(w.id)}" data-fk="old-${esc(w.id)}" aria-expanded="${shown}">${shown ? '수정 전 내용 접기' : `수정 전 내용 보기 (${revOf(w)})`}</button></div>${list}`;
      }
      body = `<div class="wo-body">${sealNote}${waitNote}${w.memo ? `<div class="wo-note">${esc(w.memo)}</div>` : ''}${oldHtml}${rows}${a.length ? `<div class="wo-actions">${a.join('')}</div>` : ''}${logHtml}</div>`;
    }
    return `<article class="wo-card${p === 'scheduled' ? ' sealed' : ''}${w.urgent ? ' urgent' : ''}"><button type="button" class="wo-head" data-wo="toggle" data-id="${esc(w.id)}" data-fk="t-${esc(w.id)}" aria-expanded="${open}"><span class="wo-ttl">${esc(w.title)}</span>
      <span class="wo-meta">${pillsHtml(w)}</span>${whoHtml(w)}</button>${body}</article>`;
  }
  function html() {
    const u = me(); if (!u) return '';
    if (S.errors.live) return `<div class="empty"><b>중요업무를 불러오지 못했습니다</b>${S.errors.live === 'denied' ? '이 기능의 권한 설정이 아직 없습니다. 점장에게 알려 주세요.' : '새로고침해 주세요.'} 예약·문의 화면은 그대로 쓸 수 있습니다.</div>`;
    if (!S.liveLoaded) return '<div class="empty"><b>중요업무를 불러오는 중입니다</b></div>';
    const admin = u.role === 'admin', writer = canWrite(u);
    const nSched = S.live.filter(w => phase(w) === 'scheduled').length;
    const views = [['in', '나에게 온 업무'], ['sent', admin ? '진행 중' : '내가 보낸 업무'], ['sched', `예약${nSched ? ' ' + nSched : ''}`], ['past', '지난 건']];
    if (!S.viewSet) { S.viewSet = true; S.view = admin ? 'sent' : 'in'; }
    if (!views.some(([k]) => k === S.view)) S.view = views[0][0];
    const empty = {
      in: ['받은 중요업무가 없습니다', '누군가 중요업무를 보내면 여기에 나타납니다.'],
      sent: ['진행 중인 중요업무가 없습니다', '‘새 업무 → 업무’로 직원에게 일을 맡길 수 있습니다.'],
      sched: ['예약한 중요업무가 없습니다', '‘새 업무 → 업무’에서 ‘예약’을 고르면 정한 시각에 보냅니다.'],
      past: ['지난 건이 없습니다', '종결하거나 취소한 중요업무가 여기에 모입니다.']
    }[S.view];
    const rows = visible();
    let listHtml;
    if (S.view === 'past' && S.pastLoading) listHtml = '<div class="empty"><b>지난 건을 불러오는 중입니다</b></div>';
    else if (S.view === 'past' && S.errors.past) listHtml = '<div class="empty"><b>지난 건을 불러오지 못했습니다</b>‘지난 건’을 다시 눌러 주세요.</div>';
    else listHtml = rows.length ? rows.map(cardHtml).join('') : `<div class="empty"><b>${empty[0]}</b>${empty[1]}</div>`;
    return `<div class="wo-tools"><div class="seg" role="group" aria-label="목록 고르기">${views.map(([k, l]) => `<button type="button" data-wo="view" data-k="${k}" data-fk="v-${k}" aria-pressed="${S.view === k}">${l}</button>`).join('')}</div>${writer ? '<button type="button" class="wo-b" data-wo="new" data-fk="new">+ 새 중요업무</button>' : ''}</div>
      ${S.errors.staff && writer ? '<p class="wo-note bad">직원 목록을 불러오지 못해 새 중요업무를 만들 수 없습니다.</p>' : ''}${listHtml}`;
  }
  function render(el) {
    target = el;
    const active = document.activeElement, inside = active && el.contains(active);
    const keep = inside && active.dataset?.fk ? active.dataset.fk : null;
    const typing = inside && active.matches('[data-wo-result]') ? [active.id, active.selectionStart, active.selectionEnd] : null;
    el.innerHTML = html();
    if (typing) { const t = el.querySelector('#' + CSS.escape(typing[0])); if (t) { t.focus({ preventScroll: true }); t.setSelectionRange(typing[1], typing[2]); } }
    else if (keep && !dlg.open) { const n = [...el.querySelectorAll('[data-fk]')].find(x => x.dataset.fk === keep); if (n && !n.disabled) n.focus({ preventScroll: true }); }
  }

  /* ───────── 입력 ───────── */
  async function onClick(e) {
    const b = e.target.closest?.('[data-wo]');
    if (!b || b.disabled) return;
    try {
      const act = b.dataset.wo, w = b.dataset.id ? find(b.dataset.id) : null;
      if (act !== 'cancel') S.ask = null;
      if (b.dataset.id && !w) { closeDlg(); toast('상태가 바뀌었습니다. 목록을 다시 확인해 주세요.'); safeRefresh(); return; }
      if (act === 'view') { S.view = b.dataset.k; S.resultFor = null; if (S.view === 'past') loadPast(); safeRefresh(); }
      else if (act === 'toggle') { if (S.open.has(w.id)) S.open.delete(w.id); else { S.open.add(w.id); loadLogs(w.id); } safeRefresh(); }
      else if (act === 'seen' || act === 'close') await run(act, w);
      else if (act === 'open-result') { S.resultFor = w.id; S.resultText = ''; safeRefresh(); target?.querySelector('#wo-res-' + CSS.escape(w.id))?.focus(); }
      else if (act === 'close-result') { S.resultFor = null; safeRefresh(); }
      else if (act === 'done') { if (await run('done', w, S.resultText)) { S.resultFor = null; S.resultText = ''; safeRefresh(); } }
      else if (act === 'cancel') { if (S.ask === 'x' + w.id) { S.ask = null; await run('cancel', w); } else { S.ask = 'x' + w.id; safeRefresh(); } }
      else if (act === 'new') { if (canWrite(me())) openForm(null); else toast('점장·부점장·매니저만 중요업무를 보낼 수 있습니다.'); }
      else if (act === 'edit') { if (can('edit', w, me())) openForm(w); }
      else if (act === 'revise') { if (can('revise', w, me())) openRevise(w); }
      else if (act === 'old') { if (S.oldOpen.has(w.id)) S.oldOpen.delete(w.id); else { S.oldOpen.add(w.id); loadVersions(w.id); } safeRefresh(); }
      else if (act === 'f-send') await submitForm();
      else if (act === 'dlg-close') closeDlg();
    } catch (err) { console.error('[workorder] click', err); S.busy = false; toast('처리하지 못했습니다. 새로고침해 주세요.'); }
  }
  function onInput(e) {
    if (e.target.matches?.('[data-wo-result]')) S.resultText = e.target.value;
    if (form && e.target.name === 'wo-when') {
      const later = e.target.value === 'later';
      setSlot(later);
      dlg.querySelector('#wo-send').textContent = later ? '예약하기' : '보내기';
    }
  }
  const onClose = () => { if (!dlg.open) { form = null; backToOpener(); } };
  const onCancelKey = e => { if (form && !confirm('작성 중인 내용을 버리고 닫을까요?')) e.preventDefault(); };
  document.addEventListener('click', onClick);
  document.addEventListener('input', onInput);
  document.addEventListener('change', onInput);
  dlg.addEventListener('close', onClose);
  dlg.addEventListener('cancel', onCancelKey);

  subscribe();

  return {
    render,
    /** 허브의 ‘새 업무 → 업무’ 에서 호출 */
    openNew() { if (canWrite(me())) openForm(null); else toast('점장·부점장·매니저만 중요업무를 보낼 수 있습니다.'); },
    /** 허브 '업무' 배지·왼쪽 메뉴(2026-12-16 보스: '진행 중이 2개면 배지도 2'). 공개됐고 종결 전인 건만, 같은 건은 한 번만 센다.
     *  - 점장: '진행 중' 목록 건수 그대로(공개된 진행 건 전체 — 남의 건·내가 완료 보고한 건 포함).
     *  - 부점장·매니저: 내가 보낸 건(종결 전) + 나에게 온 건 중 내가 아직 완료 보고 전인 건.
     *  예약(공개 전)·지난 건은 세지 않는다. */
    openCount() {
      const u = me(); if (!u) return 0;
      if (gm()) return S.live.filter(w => phase(w) === 'open').length;
      return S.live.filter(w => phase(w) === 'open' && (w.fromUid === u.uid || ((w.toUids || []).includes(u.uid) && rcptState(w, u.uid) !== 'done'))).length;
    },
    /** 허브 첫 화면 고르기: 내가 아직 '확인' 안 한 공개된 지시 수 */
    badge() { const u = me(); return u ? S.live.filter(w => w.released === true && (w.toUids || []).includes(u.uid) && rcptState(w, u.uid) === 'none').length : 0; },
    /** 콘솔 상단 경고(HTML 문자열 배열) */
    banners() {
      const u = me(); if (!u || S.errors.live) return [];
      const out = [], go = '<button data-act="tab" data-tab="wo">보기</button>';
      const mine = S.live.filter(w => w.released === true && (w.toUids || []).includes(u.uid));
      const urg = mine.filter(w => w.urgent && rcptState(w, u.uid) === 'none').length;
      if (urg) out.push(`<div class="banner b-bad" role="alert"><div class="grow"><b>확인하지 않은 긴급 중요업무 ${urg}건</b></div>${go}</div>`);
      const wait = S.live.filter(w => manages(w, u) && awaitingClose(w)).length;
      if (wait) out.push(`<div class="banner b-info"><div class="grow"><b>완료 보고가 들어와 종결을 기다리는 중요업무 ${wait}건</b> — 결과를 확인하고 종결해 주세요.</div><button data-act="tab" data-tab="wo" data-kind="wo" data-wo="view" data-k="sent">보기</button></div>`);
      const late = S.live.filter(w => dueLate(w) && (manages(w, u) || ((w.toUids || []).includes(u.uid) && rcptState(w, u.uid) !== 'done'))).length;
      if (late) out.push(`<div class="banner b-warn"><div class="grow"><b>기한이 지난 중요업무 ${late}건</b></div>${go}</div>`);
      {
        const stuck = S.live.filter(w => manages(w, u) && phase(w) === 'scheduled' && ms(w.releaseAt) < Date.now() - LATE_MIN * 60000).length;
        if (stuck) out.push(`<div class="banner b-bad" role="alert"><div class="grow"><b>예약 시각이 ${LATE_MIN}분 넘게 지났는데 공개되지 않은 중요업무 ${stuck}건</b> — 받는 사람에게 아직 안 보입니다. 새로고침해도 그대로면 알려 주세요.</div>${go}</div>`);
      }
      return out;
    },
    /** 로그아웃·계정 전환 시 호출: 구독 해제, 작성 중 내용·목록 즉시 비움 */
    stop() {
      dead = true; clearInterval(tick);
      unsubs.splice(0).forEach(f => { try { f(); } catch (e) { console.error(e); } });
      document.removeEventListener('click', onClick); document.removeEventListener('input', onInput); document.removeEventListener('change', onInput);
      dlg.removeEventListener('close', onClose); dlg.removeEventListener('cancel', onCancelKey);
      closeDlg(); dlg.remove(); style.remove(); if (target) target.innerHTML = ''; target = null;
      S.live = []; S.past = []; S.staff = []; S.logs.clear(); S.vers.clear(); S.oldOpen.clear(); S.open.clear(); S.resultText = '';
    }
  };
}
