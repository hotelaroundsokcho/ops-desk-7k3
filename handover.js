/* 업무인수인계 모듈 — 통합운영콘솔 '인계' 탭
 * index.html 이 로그인 뒤 동적으로 불러온다. 이 파일이 없거나 오류여도 예약·문의 기능은 그대로 동작해야 한다.
 * - import 문 없음: Firestore 함수는 start() 로 주입받는다.
 * - 구독 오류는 이 모듈 안에서만 처리한다(콘솔 전체 차단 금지).
 * - 클릭 속성은 data-ho 만 쓴다(index.html 의 data-act 와 분리).
 * - 알림 메일(개인 주소 등록·발송)은 이번 범위가 아니다.
 */
const LIVE = ['sent', 'returned', 'accepted', 'completed'];
const REASSIGNABLE = ['sent', 'returned', 'accepted'];   // 승인된 기본안 ⑥
/* 탭 숫자(2026-12-16 보스 결정)
 * 인수: 내가 인수자이고 아직 '완료 보고'를 안 한 건(수락 대기·보완 요청·수락 중).
 * 보낸 인계: 내가 보낸 건 중 아직 '종결'되지 않은 건(완료 보고 뒤 종결 대기 포함). 임시저장은 세지 않는다. */
const IN_OPEN = ['sent', 'returned', 'accepted'];
const OUT_OPEN = LIVE;
const STATUS = {
  draft: ['작성 중', ''], sent: ['수락 대기', 'warn'], returned: ['보완 요청', 'bad'], accepted: ['수락 중', 'sea'],
  completed: ['완료 보고', 'ok'], closed: ['종결', 'ok'], cancelled: ['취소', '']
};
const LOG_LABEL = { send: '전달', resend: '보완 후 다시 전달', accept: '수락', return: '보완 요청', check: '항목 완료', uncheck: '체크 해제', report: '완료 보고', close: '종결', cancel: '취소', reassign: '인수자 변경' };
const MAX_ITEMS = 30, ROUTE_LIMIT = 12, PAST_LIMIT = 50;
const SENSITIVE = /(01\d[- .]?\d{3,4}[- .]?\d{4})|비밀번호|비번|password/i;

const fDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
const fClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toDate = v => v && typeof v.toDate === 'function' ? v.toDate() : v instanceof Date ? v : null;
const today = () => fDay.format(new Date());
const addDays = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); if (Number.isNaN(d.getTime())) return ''; d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const md = ymd => /^\d{4}-\d{2}-\d{2}$/.test(ymd || '') ? `${+ymd.slice(5, 7)}.${+ymd.slice(8, 10)}` : '';
const stamp = v => { const d = toDate(v); if (!d) return ''; return `${md(fDay.format(d))} ${fClock.format(d)}`; };
const period = h => h.startDate === h.endDate ? `${md(h.startDate)} 하루` : `${md(h.startDate)}~${md(h.endDate)}`;
const newId = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const blankItem = () => ({ id: newId('i'), text: '', due: '', urgent: false, rsv: '', need: false });

/** 제목 — 날짜는 마지막 전달일(기본안 ①), 직접 입력 칸 없음(③) */
export function titleOf(h) {
  const d = toDate(h.sentAt);
  const names = `(From : ${h.fromName || '?'} / To : ${h.toName || '?'})`;
  if (!d) return `작성 중인 인수인계서${names}`;
  const s = fDay.format(d);
  return `${s.slice(5, 7)}월 ${s.slice(8, 10)}일 업무인수인계서${names}`;
}

/** 권한 — 설계서 권한표. firestore.rules 와 같은 판정이어야 한다. */
export function can(act, h, me) {
  if (!h || !me || !me.uid) return false;
  const isFrom = h.fromUid === me.uid, isTo = h.toUid === me.uid, gm = me.role === 'admin', s = h.status;
  switch (act) {
    case 'edit': return (s === 'draft' && isFrom) || (s === 'returned' && (isFrom || (gm && !isTo)));
    case 'accept': case 'return': return s === 'sent' && isTo;
    case 'check': case 'report': return s === 'accepted' && isTo;
    case 'uncheck': return gm && (s === 'accepted' || s === 'completed');
    case 'reassign': return gm && REASSIGNABLE.includes(s);
    case 'cancel':
      if (s === 'draft') return isFrom;
      if (!LIVE.includes(s)) return false;
      return gm || (isFrom && (s === 'sent' || s === 'returned'));
    case 'close': return s === 'completed' && (isFrom || (gm && !isTo));
    default: return false;
  }
}

export function validateForm(form, { forSend, todayStr, staff }) {
  if (!form.toUid || form.toUid === form.fromUid) return '본인이 아닌 인수자를 골라 주세요.';
  if (forSend && !staff.some(s => s.id === form.toUid && s.active === true)) return '사용 중인 직원을 인수자로 골라 주세요.';
  if (!md(form.startDate) || !md(form.endDate)) return '부재 시작일과 끝나는 날을 입력해 주세요.';
  if (form.endDate < form.startDate) return '부재 끝나는 날이 시작일보다 빠릅니다.';
  if (forSend && form.endDate < todayStr) return '이미 지난 부재 기간입니다. 날짜를 확인해 주세요.';
  if (form.memo.length > 2000) return '전체 참고사항은 2,000자까지입니다.';
  if (form.items.length < 1 || form.items.length > MAX_ITEMS) return '업무는 1개에서 30개까지 넣을 수 있습니다.';
  if (forSend && form.items.some(i => !i.text.trim())) return '비어 있는 업무가 있습니다. 내용을 적거나 빼 주세요.';
  if (form.items.some(i => i.text.length > 500)) return '업무 내용은 500자까지입니다.';
  if (form.items.some(i => i.due && !md(i.due))) return '기한 날짜를 확인해 주세요.';
  if (form.items.some(i => i.rsv && !/^H\d{10}$/.test(i.rsv))) return '접수번호는 H와 숫자 10자리입니다.';
  return '';
}

const CSS = `
.ho-tools{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 14px}
.ho-tools .seg{flex-wrap:wrap;margin-right:auto}.ho-tools .seg button{padding:0 12px;white-space:nowrap}
.ho-b{min-height:44px;padding:0 18px;border-radius:999px;border:0;background:var(--sea);color:var(--on-sea);font-weight:700;font-size:14px}
.ho-b.ghost{background:var(--surface2);color:var(--ink);box-shadow:inset 0 0 0 1.5px var(--line)}
.ho-b.danger{background:var(--rust-t);color:var(--rust-ink)}.ho-b.small{min-height:36px;padding:0 13px;font-size:13px}
.ho-b[disabled]{opacity:.5;cursor:not-allowed}
.ho-card{background:var(--surface);border-radius:var(--r);box-shadow:var(--sh-s);margin-bottom:12px;min-width:0;overflow-wrap:anywhere}
.ho-head{display:block;width:100%;text-align:left;border:0;background:transparent;padding:17px 18px 14px;border-radius:var(--r)}
.ho-ttl{display:block;font:600 16.5px/1.4 var(--disp);text-wrap:balance}
.ho-meta,.ho-sub{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:8px;font-size:12.5px;color:var(--ink2)}
.ho-pill{display:inline-flex;align-items:center;min-height:25px;padding:0 10px;border-radius:999px;background:var(--surface2);font-size:12.5px;font-weight:700;color:var(--ink2);white-space:nowrap}
.ho-pill.warn{background:var(--amber-t);color:var(--amber-ink)}.ho-pill.bad{background:var(--rust-t);color:var(--rust-ink)}
.ho-pill.ok{background:var(--glass-t);color:var(--glass-ink)}.ho-pill.sea{background:var(--sea-t);color:var(--sea-d)}
.ho-route{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;margin-top:13px;font-size:13px;font-weight:700}
.ho-line{flex:1;min-width:60px;display:flex;justify-content:space-between;align-items:center;position:relative;height:22px}
.ho-line::before{content:"";position:absolute;left:0;right:0;top:50%;border-top:2px dashed color-mix(in srgb,var(--sea) 55%,transparent)}
.ho-buoy{position:relative;width:13px;height:13px;border-radius:50%;background:var(--surface);border:2px solid var(--sea);flex:0 1 13px;min-width:5px}
.ho-buoy.done{background:var(--glass);border-color:var(--glass)}.ho-buoy.late{border-color:var(--rust);background:var(--rust-t)}
.ho-buoy.today{border-color:var(--amber);background:var(--amber-t)}.ho-buoy.new{animation:ho-light .9s ease-out}
@keyframes ho-light{0%{transform:scale(.5);box-shadow:0 0 0 0 color-mix(in srgb,var(--amber) 80%,transparent)}60%{transform:scale(1.35)}100%{transform:scale(1);box-shadow:0 0 0 14px transparent}}
.ho-meter{flex:1;min-width:60px;height:10px;border-radius:5px;background:var(--surface2);overflow:hidden}.ho-meter i{display:block;height:100%;background:var(--glass)}
.ho-count{color:var(--ink2);font-weight:600;font-variant-numeric:tabular-nums}
.ho-body{border-top:1px solid var(--line);padding:6px 18px 18px}
.ho-note{margin:12px 0 0;padding:11px 14px;border-radius:14px;background:var(--surface2);font-size:14px;white-space:pre-wrap}
.ho-note.bad{background:var(--rust-t);color:var(--rust-ink)}
.ho-items{list-style:none;margin:0;padding:0}
.ho-item{display:grid;grid-template-columns:28px minmax(0,1fr);gap:4px 10px;padding:13px 0;border-bottom:1px solid var(--line)}
.ho-mark{width:24px;height:24px;border-radius:50%;border:2px solid var(--line);display:grid;place-items:center;font-size:13px;font-weight:700}
.ho-item.done .ho-mark{background:var(--glass);border-color:var(--glass);color:var(--surface)}
.ho-text{font-weight:500;white-space:pre-wrap}.ho-result{margin-top:7px;font-size:13.5px;color:var(--glass-ink);white-space:pre-wrap}
.ho-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:12px}
.ho-hint{font-size:13px;color:var(--ink2);margin:0}
.ho-log{margin-top:14px;font-size:13px;color:var(--ink2)}.ho-log ol{margin:8px 0 0;padding-left:20px}
dialog.ho-dlg{width:min(580px,calc(100% - 24px));max-height:calc(100% - 24px);padding:22px}
.ho-dlg h2{font:600 18px/1.35 var(--disp);margin:0 0 4px;overflow-wrap:anywhere}
.ho-f{display:grid;gap:5px;margin-top:13px;min-width:0}.ho-f label,.ho-lab{font-size:13px;font-weight:700;color:var(--ink2)}
.ho-in{width:100%;min-width:0;min-height:44px;padding:9px 13px;border-radius:13px;border:1px solid var(--line);background:var(--surface2);font:inherit;color:var(--ink)}
textarea.ho-in{min-height:70px;resize:vertical}.ho-in[disabled]{opacity:.6}
.ho-two{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:0 10px}
.ho-ied{border:1px solid var(--line);border-radius:16px;padding:12px;margin:10px 0 0;min-width:0}
.ho-row{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;margin-top:9px}
.ho-ck{display:flex;gap:8px;align-items:center;font-size:14px;min-height:32px}.ho-ck input{width:18px;height:18px;accent-color:var(--sea)}
.ho-err{min-height:1.5em;margin:12px 0 0;color:var(--rust-ink);font-size:13.5px;font-weight:700}
@media (prefers-reduced-motion:reduce){.ho-buoy.new{animation:none}}
`;

/**
 * @param {object} ctx
 * @param {object} ctx.db  Firestore 인스턴스
 * @param {object} ctx.fs  firebase-firestore 모듈
 * @param {() => object|null} ctx.me  현재 직원 {uid,name,role}
 * @param {(msg:string, ms?:number) => void} ctx.toast
 * @param {() => void} ctx.refresh  콘솔의 배지·경고·화면 다시 그리기
 */
export function start(ctx) {
  const { db, fs, toast } = ctx;
  const S = {
    live: [], drafts: [], past: [], staff: [], liveLoaded: false, draftsLoaded: false, staffLoaded: false,
    pastLoaded: false, pastLoading: false, errors: {}, view: 'in', open: new Set(), logs: new Map(),
    resultFor: null, resultText: '', ask: null, busy: false, fresh: null, primed: false, mine: new Set()
  };
  let form = null, dialogMode = null, dead = false, target = null, opener = null;
  const unsubs = [];
  const me = () => ctx.me();

  const style = document.createElement('style'); style.id = 'ho-style'; style.textContent = CSS; document.head.appendChild(style);
  const dlg = document.createElement('dialog'); dlg.className = 'ho-dlg'; dlg.setAttribute('aria-label', '업무인수인계'); document.body.appendChild(dlg);

  let day = today();   // 자정이 지나면 '오늘'·'기한 지남' 표시를 다시 계산한다
  const dayTimer = setInterval(() => { const d = today(); if (d !== day) { day = d; safeRefresh(); } }, 60000);
  const safeRefresh = () => { if (dead) return; try { ctx.refresh(); } catch (e) { console.error('[handover] refresh', e); } };
  const fail = key => e => { console.error('[handover]', key, e); S.errors[key] = e && e.code === 'permission-denied' ? 'denied' : 'error'; if (key === 'live') S.liveLoaded = true; if (key === 'drafts') S.draftsLoaded = true; if (key === 'staff') S.staffLoaded = true; safeRefresh(); };
  const read = d => ({ ...d.data({ serverTimestamps: 'estimate' }), id: d.id });
  const sortLive = a => a.sort((x, y) => (toDate(y.updatedAt)?.getTime() || 0) - (toDate(x.updatedAt)?.getTime() || 0));

  /* ───────── 조회 ───────── */
  function subscribe() {
    const u = me(); if (!u) return;
    try {
      unsubs.push(fs.onSnapshot(fs.query(fs.collection(db, 'handovers'), fs.where('status', 'in', LIVE)), snap => {
        const next = sortLive(snap.docs.map(read));
        announce(next);
        next.forEach(h => { const old = S.live.find(x => x.id === h.id); if (!old || toDate(old.updatedAt)?.getTime() !== toDate(h.updatedAt)?.getTime()) { S.logs.delete(h.id); if (S.open.has(h.id)) loadLogs(h.id); } });
        if (S.live.some(o => !next.some(n => n.id === o.id))) { S.pastLoaded = false; if (S.view === 'past') loadPast(); }
        S.live = next; S.liveLoaded = true; delete S.errors.live; S.primed = true; safeRefresh();
      }, fail('live')));
      unsubs.push(fs.onSnapshot(fs.query(fs.collection(db, 'handoverDrafts'), fs.where('fromUid', '==', u.uid)), snap => {
        S.drafts = sortLive(snap.docs.map(d => ({ ...read(d), status: 'draft' }))); S.draftsLoaded = true; delete S.errors.drafts; safeRefresh();
      }, fail('drafts')));
      unsubs.push(fs.onSnapshot(fs.collection(db, 'staff'), snap => {
        S.staff = snap.docs.map(d => ({ ...d.data(), id: d.id })); S.staffLoaded = true; delete S.errors.staff; safeRefresh();
      }, fail('staff')));
    } catch (e) { fail('live')(e); }
  }

  /* 콘솔 안내(소리 없음). 내가 방금 한 행위는 알리지 않는다. */
  function announce(next) {
    if (!S.primed) return;
    const u = me(); if (!u) return;
    for (const h of next) {
      const old = S.live.find(x => x.id === h.id);
      if (old && old.lastAction === h.lastAction && toDate(old.actionAt)?.getTime() === toDate(h.actionAt)?.getTime()) continue;
      if (old && old.status === h.status && old.lastAction === h.lastAction && old.toUid === h.toUid && h.lastAction !== 'uncheck') continue;
      if (S.mine.has(h.id)) continue;
      const a = h.lastAction, isTo = h.toUid === u.uid, isFrom = h.fromUid === u.uid, gm = u.role === 'admin';
      let msg = '';
      if ((a === 'send' || a === 'resend') && isTo) msg = '새 인계가 도착했습니다. 중요업무(인계포함) 탭에서 수락해 주세요.';
      else if (a === 'reassign' && isTo) msg = '인계의 인수자로 지정됐습니다. 수락해 주세요.';
      else if (a === 'reassign' && h.prevToUid === u.uid) msg = '받았던 인계의 인수자가 바뀌었습니다.';
      else if (a === 'accept' && isFrom) msg = `${h.toName}님이 인계를 수락했습니다.`;
      else if (a === 'return' && isFrom) msg = `${h.toName}님이 보완을 요청했습니다.`;
      else if (a === 'report' && !isTo && (isFrom || gm)) msg = `${h.toName}님이 완료를 보고했습니다.`;
      else if (a === 'uncheck' && isTo) msg = '완료 체크가 해제됐습니다. 인계를 확인해 주세요.';
      if (msg) toast(msg, 6000);
    }
    for (const old of S.live) {
      if (next.some(n => n.id === old.id)) continue;
      if (S.mine.has(old.id)) continue;
      if (old.toUid === u.uid) toast('인수한 인계 1건이 끝났습니다(종결 또는 취소). 지난 건에서 확인해 주세요.', 6000);
    }
  }

  async function loadPast() {
    if (S.pastLoading) return;
    S.pastLoading = true; delete S.errors.past; safeRefresh();
    try {
      const snap = await fs.getDocs(fs.query(fs.collection(db, 'handovers'), fs.orderBy('endedAt', 'desc'), fs.limit(PAST_LIMIT)));
      S.past = snap.docs.map(read); S.pastLoaded = true;
    } catch (e) { fail('past')(e); }
    S.pastLoading = false; safeRefresh();
  }
  async function loadLogs(id) {
    S.logs.set(id, { loading: true, rows: [] });
    try {
      const snap = await fs.getDocs(fs.query(fs.collection(db, 'handovers', id, 'logs'), fs.orderBy('at', 'desc'), fs.limit(40)));
      S.logs.set(id, { loading: false, rows: snap.docs.map(read) });
    } catch (e) { console.error('[handover] logs', e); S.logs.set(id, { loading: false, rows: [], error: true }); }
    safeRefresh();
  }

  const find = id => S.live.find(h => h.id === id) || S.drafts.find(h => h.id === id) || S.past.find(h => h.id === id);
  // 규칙이 업무 항목 안쪽 형식까지는 검사하지 못하므로, 읽을 때 형식을 맞춰 한 건의 이상한 값이 화면 전체를 멈추지 않게 한다
  const str = v => typeof v === 'string' ? v : '';
  const itemsOf = h => (Array.isArray(h.itemIds) ? h.itemIds : []).map(id => { const x = (h.items || {})[id] || {}; return { id: String(id), text: str(x.text), due: str(x.due), rsv: str(x.rsv), urgent: x.urgent === true, need: x.need === true, check: (h.checks || {})[id] || null }; });
  const doneCount = h => itemsOf(h).filter(i => i.check).length;
  const isLate = (h, i) => !i.check && !!i.due && i.due < today() && h.status === 'accepted';
  const unacceptedSoon = h => (h.status === 'sent' || h.status === 'returned') && !!md(h.startDate) && today() >= addDays(h.startDate, -1);
  const inactiveTo = h => S.staffLoaded && !S.errors.staff && REASSIGNABLE.includes(h.status) && !S.staff.some(s => s.id === h.toUid && s.active === true);

  /* ───────── 저장 ───────── */
  const ref = id => fs.doc(db, 'handovers', id);
  function addLog(batch, id, action, note = '') {
    const u = me();
    batch.set(fs.doc(fs.collection(db, 'handovers', id, 'logs')), { uid: u.uid, name: u.name, action, note: String(note).slice(0, 600), at: fs.serverTimestamp() });
  }
  const moved = action => ({ lastAction: action, actionAt: fs.serverTimestamp(), updatedAt: fs.serverTimestamp() });

  async function commit(id, build, okMsg) {
    if (S.busy) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { toast('인터넷 연결이 끊겨 저장하지 않았습니다. 연결 후 다시 눌러 주세요.', 5000); return false; }
    S.busy = true; S.mine.add(id); safeRefresh(); setDialogBusy(true);
    let ok = false;
    try { const batch = fs.writeBatch(db); build(batch); await batch.commit(); ok = true; S.logs.delete(id); toast(okMsg); }
    catch (e) {
      console.error('[handover] save', e); S.fresh = null;
      toast(e && e.code === 'permission-denied' ? '상태가 바뀌었거나 권한이 없어 저장하지 못했습니다. 화면을 다시 확인해 주세요.' : '저장하지 못했습니다. 잠시 후 다시 눌러 주세요.', 5000);
    }
    S.mine.delete(id); S.busy = false; setDialogBusy(false);
    if (ok && S.open.has(id)) loadLogs(id);
    safeRefresh(); return ok;
  }

  async function run(act, h, arg) {
    if (!can(act, h, me())) { toast('상태가 바뀌었습니다. 화면을 다시 확인해 주세요.'); safeRefresh(); return false; }
    const u = me(), id = h.id;
    if (act === 'accept') return commit(id, b => { b.update(ref(id), { status: 'accepted', acceptedAt: fs.serverTimestamp(), ...moved('accept') }); addLog(b, id, 'accept'); }, '인계를 수락했습니다.');
    if (act === 'return') return commit(id, b => { b.update(ref(id), { status: 'returned', returnReason: arg, ...moved('return') }); addLog(b, id, 'return', arg); }, '보완을 요청했습니다.');
    if (act === 'check') {
      const i = itemsOf(h).find(x => x.id === arg.item);
      if (!i || i.check) return false;
      const result = String(arg.result || '').trim().slice(0, 500);
      if (i.need && !result) { toast('처리 결과를 적어야 완료할 수 있습니다.'); return false; }
      S.fresh = { id: i.id, at: 0 };
      return commit(id, b => { b.update(ref(id), { [`checks.${i.id}`]: { uid: u.uid, name: u.name, at: fs.serverTimestamp(), result }, lastKey: i.id, updatedAt: fs.serverTimestamp() }); addLog(b, id, 'check', i.text.slice(0, 40)); }, '완료로 표시했습니다.');
    }
    if (act === 'uncheck') {
      const i = itemsOf(h).find(x => x.id === arg);
      if (!i || !i.check) return false;
      return commit(id, b => {
        b.update(ref(id), { [`checks.${i.id}`]: fs.deleteField(), lastKey: i.id, status: 'accepted', completedAt: null, ...moved('uncheck') });   // 기본안 ⑤
        addLog(b, id, 'uncheck', `${i.check.name}의 기록 해제: ${i.text.slice(0, 40)}${i.check.result ? ' / 결과: ' + i.check.result : ''}`);
      }, '체크를 해제했습니다.');
    }
    if (act === 'report') {
      if (doneCount(h) !== (h.itemIds || []).length) { toast('남은 항목을 먼저 완료해 주세요.'); return false; }
      return commit(id, b => { b.update(ref(id), { status: 'completed', completedAt: fs.serverTimestamp(), ...moved('report') }); addLog(b, id, 'report'); }, '완료 보고를 보냈습니다.');
    }
    if (act === 'close') return commit(id, b => { b.update(ref(id), { status: 'closed', closedAt: fs.serverTimestamp(), closedByName: u.name, endedAt: fs.serverTimestamp(), ...moved('close') }); addLog(b, id, 'close'); }, '종결했습니다. 지난 건에서 볼 수 있습니다.');
    if (act === 'cancel') {
      if (h.status === 'draft') return commit(id, b => b.delete(fs.doc(db, 'handoverDrafts', id)), '작성 중이던 인계를 삭제했습니다.');
      return commit(id, b => { b.update(ref(id), { status: 'cancelled', endedAt: fs.serverTimestamp(), ...moved('cancel') }); addLog(b, id, 'cancel'); }, '인계를 취소했습니다.');
    }
    if (act === 'reassign') {
      const next = S.staff.find(s => s.id === arg && s.active === true);
      if (!next || next.id === h.fromUid || next.id === h.toUid) { toast('바꿀 수 있는 직원을 골라 주세요.'); return false; }
      return commit(id, b => {
        b.update(ref(id), { toUid: next.id, toName: next.name, prevToUid: h.toUid, status: 'sent', sentAt: fs.serverTimestamp(), acceptedAt: null, returnReason: '', ...moved('reassign') });
        addLog(b, id, 'reassign', `${h.toName} → ${next.name}`);
      }, '인수자를 바꿨습니다. 새 인수자의 수락을 기다립니다.');
    }
    return false;
  }

  /* ───────── 대화상자 ───────── */
  const val = id => { const el = dlg.querySelector('#' + id); return el ? el.value : ''; };
  const setErr = t => { const el = dlg.querySelector('.ho-err'); if (el) el.textContent = t; };
  function setDialogBusy(b) { dlg.querySelectorAll('button').forEach(el => { if (el.dataset.ho !== 'dlg-close') el.disabled = b || el.dataset.off === '1'; }); }
  function openDlg(mode, html) {
    if (!dlg.open) { const a = document.activeElement; opener = a?.dataset?.fk ? { key: a.dataset.fk, card: a.closest('.ho-card')?.querySelector('.ho-head')?.dataset.fk || '' } : null; }
    dialogMode = mode; dlg.innerHTML = html; if (!dlg.open) dlg.showModal();
  }
  function closeDlg() { form = null; dialogMode = null; if (dlg.open) dlg.close(); dlg.innerHTML = ''; backToOpener(); }
  function backToOpener() { if (dead || !opener) return; S.keep = opener; opener = null; setTimeout(restoreFocus, 0); }

  function openForm(h) {
    const u = me();
    if (!S.staffLoaded || S.errors.staff) { toast('직원 목록을 불러오지 못해 작성할 수 없습니다. 새로고침해 주세요.', 5000); return; }
    const fromUid = h ? h.fromUid : u.uid;
    const others = S.staff.filter(s => s.id !== fromUid && s.active === true);
    if (!h && !others.length) { toast('인계받을 직원이 없습니다.'); return; }
    form = h ? {
      id: h.id, mode: h.status, fromUid: h.fromUid, fromName: h.fromName, toUid: h.toUid, toName: h.toName, startDate: h.startDate, endDate: h.endDate, memo: h.memo || '',
      items: itemsOf(h).map(i => ({ id: i.id, text: i.text || '', due: i.due || '', urgent: !!i.urgent, rsv: i.rsv || '', need: !!i.need, locked: !!i.check })), warned: ''
    } : { id: newId('h'), mode: 'new', fromUid: u.uid, fromName: u.name, toUid: '', toName: '', startDate: addDays(today(), 1), endDate: addDays(today(), 1), memo: '', items: [blankItem()], warned: '' };
    drawForm();
  }
  function readForm() {
    if (!form) return;
    if (form.mode !== 'returned') { form.toUid = val('ho-to'); form.toName = S.staff.find(s => s.id === form.toUid)?.name || ''; }
    form.startDate = val('ho-start'); form.endDate = val('ho-end'); form.memo = val('ho-memo');
    form.items.forEach(i => {
      if (i.locked) return;
      i.text = val('ho-t-' + i.id); i.due = val('ho-d-' + i.id); i.rsv = val('ho-r-' + i.id).trim().toUpperCase();
      i.urgent = !!dlg.querySelector('#ho-u-' + i.id)?.checked; i.need = !!dlg.querySelector('#ho-n-' + i.id)?.checked;
    });
  }
  const formTitle = () => { const s = today(); return `${s.slice(5, 7)}월 ${s.slice(8, 10)}일 업무인수인계서(From : ${form.fromName} / To : ${form.toName || '인수자 선택'})`; };
  function drawForm() {
    const returned = form.mode === 'returned';
    const opts = S.staff.filter(s => s.id !== form.fromUid && (s.active === true || s.id === form.toUid)).sort((a, b) => String(a.name).localeCompare(String(b.name), 'ko'));
    openDlg('form', `<h2 id="ho-title">${esc(formTitle())}</h2><p class="ho-hint">제목은 전달하는 날짜와 두 사람 이름으로 자동으로 만들어집니다.</p>
      <div class="ho-f"><label for="ho-to">인수자</label><select class="ho-in" id="ho-to"${returned ? ' disabled' : ''}><option value="">직원을 골라 주세요</option>${opts.map(s => `<option value="${esc(s.id)}"${form.toUid === s.id ? ' selected' : ''}>${esc(s.name)}${s.title ? ' · ' + esc(s.title) : ''}${s.active === true ? '' : ' (사용 중지)'}</option>`).join('')}</select>${returned ? '<p class="ho-hint">인수자는 점장이 ‘인수자 변경’으로만 바꿀 수 있습니다.</p>' : ''}</div>
      <div class="ho-two"><div class="ho-f"><label for="ho-start">부재 시작 (휴가·휴무)</label><input class="ho-in" type="date" id="ho-start" value="${esc(form.startDate)}"></div><div class="ho-f"><label for="ho-end">부재 끝</label><input class="ho-in" type="date" id="ho-end" value="${esc(form.endDate)}"></div></div>
      <div class="ho-f"><label for="ho-memo">전체 참고사항 (선택)</label><textarea class="ho-in" id="ho-memo" maxlength="2000">${esc(form.memo)}</textarea></div>
      ${form.items.map((i, n) => { const off = i.locked ? ' disabled' : ''; return `<fieldset class="ho-ied"><legend class="ho-lab">업무 ${n + 1}${i.locked ? ' · 완료 기록이 있어 고칠 수 없음' : ''}</legend>
        <div class="ho-f"><label for="ho-t-${i.id}">해야 할 일</label><textarea class="ho-in" id="ho-t-${i.id}" maxlength="500"${off}>${esc(i.text)}</textarea></div>
        <div class="ho-two"><div class="ho-f"><label for="ho-d-${i.id}">기한 (선택)</label><input class="ho-in" type="date" id="ho-d-${i.id}" value="${esc(i.due)}"${off}></div><div class="ho-f"><label for="ho-r-${i.id}">예약 접수번호 (선택)</label><input class="ho-in mono" id="ho-r-${i.id}" maxlength="11" placeholder="H0000000000" value="${esc(i.rsv)}"${off}></div></div>
        <div class="ho-row"><label class="ho-ck"><input type="checkbox" id="ho-u-${i.id}"${i.urgent ? ' checked' : ''}${off}>긴급</label><label class="ho-ck"><input type="checkbox" id="ho-n-${i.id}"${i.need ? ' checked' : ''}${off}>끝낼 때 결과 입력 필수</label>${form.items.length > 1 && !i.locked ? `<button type="button" class="ho-b ghost small" data-ho="f-del" data-item="${i.id}">이 업무 빼기</button>` : ''}</div></fieldset>`; }).join('')}
      <div class="ho-row"><button type="button" class="ho-b ghost small" data-ho="f-add"${form.items.length >= MAX_ITEMS ? ' disabled data-off="1"' : ''}>+ 업무 추가</button><span class="ho-hint">비밀번호와 고객 연락처는 적지 마세요.</span></div>
      <p class="ho-err" role="alert"></p>
      <div class="ho-actions"><button type="button" class="ho-b" data-ho="f-send">전달하기</button>${returned ? '' : '<button type="button" class="ho-b ghost" data-ho="f-draft">임시저장</button>'}<button type="button" class="ho-b ghost" data-ho="dlg-close">닫기</button></div>`);
  }
  async function submitForm(forSend) {
    if (!form || S.busy) return;
    readForm();
    const f = form, u = me();
    const old = f.mode === 'returned' ? S.live.find(h => h.id === f.id) : null;
    if (f.mode === 'returned' && !can('edit', old, u)) { closeDlg(); toast('상태가 바뀌어 저장하지 않았습니다.'); safeRefresh(); return; }
    if (f.mode === 'draft' && !S.drafts.some(h => h.id === f.id)) { closeDlg(); toast('이미 전달했거나 삭제한 인계입니다. 목록을 확인해 주세요.'); safeRefresh(); return; }
    if (f.mode === 'returned' && !S.staff.some(s => s.id === f.toUid && s.active === true)) { setErr('인수자 계정이 중지됐습니다. 점장에게 ‘인수자 변경’을 요청해 주세요.'); return; }
    const problem = validateForm(f, { forSend, todayStr: today(), staff: S.staff });
    if (problem) { setErr(problem); return; }
    const words = [f.memo, ...f.items.map(i => i.text)].join('\n');
    if (f.warned !== words && SENSITIVE.test(words)) { f.warned = words; setErr('연락처나 비밀번호로 보이는 내용이 있습니다. 지우거나, 그대로 두려면 한 번 더 눌러 주세요.'); return; }
    const itemIds = f.items.map(i => i.id);
    const items = Object.fromEntries(f.items.map(i => [i.id, { text: i.text.trim(), due: i.due, urgent: i.urgent, rsv: i.rsv, need: i.need }]));
    const base = { memo: f.memo.trim(), startDate: f.startDate, endDate: f.endDate, itemIds, items };
    // 완료 기록이 있는 업무는 저장된 값 그대로 보낸다(공백 정리로 값이 달라지면 규칙이 거부한다)
    if (old) Object.keys(old.checks || {}).forEach(k => { items[k] = old.items[k]; });
    const draftRef = fs.doc(db, 'handoverDrafts', f.id);
    let ok;
    if (!forSend) {
      const existing = S.drafts.find(h => h.id === f.id);
      ok = await commit(f.id, b => b.set(draftRef, { ...base, fromUid: u.uid, fromName: u.name, toUid: f.toUid, toName: f.toName, createdAt: existing ? existing.createdAt : fs.serverTimestamp(), updatedAt: fs.serverTimestamp() }), '임시저장했습니다. 나만 볼 수 있습니다.');
    } else if (old) {
      ok = await commit(f.id, b => { b.update(ref(f.id), { ...base, status: 'sent', sentAt: fs.serverTimestamp(), returnReason: '', acceptedAt: null, ...moved('resend') }); addLog(b, f.id, 'resend'); }, '보완해서 다시 전달했습니다.');
    } else {
      const hadDraft = f.mode === 'draft';
      ok = await commit(f.id, b => {
        b.set(ref(f.id), { ...base, fromUid: u.uid, fromName: u.name, toUid: f.toUid, toName: f.toName, status: 'sent', checks: {}, lastKey: '', returnReason: '', prevToUid: '', acceptedAt: null, completedAt: null, sentAt: fs.serverTimestamp(), createdAt: fs.serverTimestamp(), ...moved('send') });
        if (hadDraft) b.delete(draftRef);
        addLog(b, f.id, 'send');
      }, '인계를 전달했습니다.');
    }
    if (ok) { S.view = f.fromUid === u.uid ? 'out' : 'all'; S.open.add(f.id); if (forSend) loadLogs(f.id); closeDlg(); safeRefresh(); }
    else if (form) setErr('저장하지 못했습니다. 입력한 내용은 그대로 있습니다.');
  }
  function openReturn(h) {
    openDlg('return', `<h2>보완 요청</h2><p class="ho-hint">${esc(titleOf(h))}</p><div class="ho-f"><label for="ho-why">무엇을 보완해야 하나요? (필수)</label><textarea class="ho-in" id="ho-why" maxlength="500"></textarea></div><p class="ho-err" role="alert"></p><div class="ho-actions"><button type="button" class="ho-b" data-ho="do-return" data-id="${esc(h.id)}">보완 요청 보내기</button><button type="button" class="ho-b ghost" data-ho="dlg-close">닫기</button></div>`);
  }
  function openReassign(h) {
    const opts = S.staff.filter(s => s.active === true && s.id !== h.fromUid && s.id !== h.toUid);
    openDlg('reassign', `<h2>인수자 변경</h2><p class="ho-hint">${esc(titleOf(h))}</p>${opts.length
      ? `<div class="ho-f"><label for="ho-newto">새 인수자</label><select class="ho-in" id="ho-newto">${opts.map(s => `<option value="${esc(s.id)}">${esc(s.name)}${s.title ? ' · ' + esc(s.title) : ''}</option>`).join('')}</select></div><p class="ho-hint">바꾸면 ‘수락 대기’로 돌아가고 새 인수자가 다시 수락합니다. 끝낸 업무 기록은 남습니다.</p><p class="ho-err" role="alert"></p><div class="ho-actions"><button type="button" class="ho-b" data-ho="do-reassign" data-id="${esc(h.id)}">변경하기</button><button type="button" class="ho-b ghost" data-ho="dlg-close">닫기</button></div>`
      : '<p class="ho-note">바꿀 수 있는 다른 직원이 없습니다.</p><div class="ho-actions"><button type="button" class="ho-b ghost" data-ho="dlg-close">닫기</button></div>'}`);
  }

  /* ───────── 그리기 ───────── */
  function visible() {
    const u = me();
    if (S.view === 'past') return S.past;
    if (S.view === 'in') return S.live.filter(h => h.toUid === u.uid);
    if (S.view === 'out') return [...S.drafts, ...S.live.filter(h => h.fromUid === u.uid)];
    return [...S.drafts, ...S.live];
  }
  /** 탭 숫자 — 목록(visible)에 보이는 건의 부분집합만 센다(숫자가 목록보다 커지지 않게) */
  function tabCounts() {
    const u = me(); if (!u) return { in: 0, out: 0 };
    return {
      in: S.live.filter(h => h.toUid === u.uid && IN_OPEN.includes(h.status)).length,
      out: S.live.filter(h => h.fromUid === u.uid && OUT_OPEN.includes(h.status)).length
    };
  }
  function buoyHtml(h, i) {
    const cls = i.check ? ' done' : isLate(h, i) ? ' late' : (h.status === 'accepted' && i.due === today()) ? ' today' : '';
    if (S.fresh && S.fresh.id === i.id && i.check) {
      if (!S.fresh.at) S.fresh.at = Date.now();
      const passed = Date.now() - S.fresh.at;
      if (passed < 900) return `<i class="ho-buoy${cls} new" style="animation-delay:-${passed}ms"></i>`;
      S.fresh = null;
    }
    return `<i class="ho-buoy${cls}"></i>`;
  }
  function routeHtml(h) {
    const list = itemsOf(h), n = list.length, k = list.filter(i => i.check).length;
    const line = n > ROUTE_LIMIT
      ? `<span class="ho-meter" aria-hidden="true"><i style="width:${n ? Math.round(k / n * 100) : 0}%"></i></span>`
      : `<span class="ho-line" aria-hidden="true">${[...list].sort((a, b) => !!b.check - !!a.check).map(buoyHtml.bind(null, h)).join('')}</span>`;
    return `<span class="ho-route"><span>${esc(h.fromName)}</span>${line}<span>${esc(h.toName || '미정')}</span><span class="ho-count">${k}/${n} 완료</span></span>`;
  }
  function itemHtml(h, i) {
    const u = me(), c = i.check, off = S.busy ? ' disabled' : '';
    let act = '';
    if (!c && can('check', h, u)) {
      act = S.resultFor === i.id
        ? `<div class="ho-f"><label for="ho-res-${i.id}">처리 결과${i.need ? ' (필수)' : ''}</label><textarea class="ho-in" id="ho-res-${i.id}" maxlength="500" data-ho-result>${esc(S.resultText)}</textarea><div class="ho-actions"><button type="button" class="ho-b small" data-ho="save-result" data-id="${esc(h.id)}" data-item="${esc(i.id)}"${off}>완료로 표시</button><button type="button" class="ho-b ghost small" data-ho="close-result">닫기</button></div></div>`
        : `<div class="ho-actions"><button type="button" class="ho-b small" data-ho="${i.need ? 'open-result' : 'quick'}" data-id="${esc(h.id)}" data-item="${esc(i.id)}" data-fk="c-${esc(i.id)}"${off}>${i.need ? '결과 적고 완료' : '완료'}</button>${i.need ? '' : `<button type="button" class="ho-b ghost small" data-ho="open-result" data-id="${esc(h.id)}" data-item="${esc(i.id)}">결과 남기기</button>`}</div>`;
    } else if (c && can('uncheck', h, u)) {
      act = `<div class="ho-actions"><button type="button" class="ho-b ghost small" data-ho="uncheck" data-id="${esc(h.id)}" data-item="${esc(i.id)}" data-fk="u-${esc(i.id)}"${off}>${S.ask === 'u' + i.id ? '한 번 더 누르면 해제합니다' : '체크 해제'}</button></div>`;
    }
    const due = isLate(h, i) ? `<span class="ho-pill bad">기한 지남 ${md(i.due)}</span>` : i.due ? `<span class="ho-pill${!c && i.due === today() ? ' warn' : ''}">기한 ${md(i.due)}${!c && i.due === today() ? ' 오늘' : ''}</span>` : '';
    return `<li class="ho-item${c ? ' done' : ''}"><span class="ho-mark" aria-hidden="true">${c ? '✓' : ''}</span><div><div class="ho-text"><span class="sr">${c ? '완료' : '미완료'}: </span>${esc(i.text)}</div>
      <div class="ho-sub">${i.urgent ? '<span class="ho-pill bad">긴급</span>' : ''}${due}${i.rsv ? `<span class="ho-pill mono">${esc(i.rsv)}</span>` : ''}${i.need && !c ? '<span>결과 입력 필수</span>' : ''}${c ? `<span>${esc(c.name)} · ${esc(stamp(c.at))}</span>` : ''}</div>
      ${c && c.result ? `<div class="ho-result">결과: ${esc(c.result)}</div>` : ''}${act}</div></li>`;
  }
  function cardHtml(h) {
    const u = me(), open = S.open.has(h.id), [label, tone] = STATUS[h.status] || [h.status, ''];
    const list = itemsOf(h), late = list.filter(i => isLate(h, i)).length;
    let body = '';
    if (open) {
      const a = [], off = S.busy ? ' disabled' : '';
      const btn = (act, text, cls = '') => `<button type="button" class="ho-b ${cls}" data-ho="${act}" data-id="${esc(h.id)}" data-fk="${act}-${esc(h.id)}"${off}>${text}</button>`;
      if (can('accept', h, u)) a.push(btn('accept', '인수 수락'), btn('ask-return', '보완 요청', 'ghost'));
      if (can('report', h, u)) {
        const rest = list.length - doneCount(h);
        a.push(`<button type="button" class="ho-b" data-ho="report" data-id="${esc(h.id)}" data-fk="report-${esc(h.id)}"${rest || S.busy ? ' disabled' : ''}>완료 보고</button>`);
        if (rest) a.push(`<p class="ho-hint">남은 ${rest}건을 끝내면 누를 수 있습니다.</p>`);
      }
      if (can('close', h, u)) a.push(btn('close', '확인하고 종결'));
      if (can('edit', h, u)) a.push(btn('edit', h.status === 'draft' ? '이어서 작성' : '보완해서 다시 전달'));
      if (can('reassign', h, u)) a.push(btn('ask-reassign', '인수자 변경', 'ghost'));
      if (can('cancel', h, u)) { const asking = S.ask === 'x' + h.id; a.push(btn('cancel', asking ? '한 번 더 누르면 ' + (h.status === 'draft' ? '삭제합니다' : '취소합니다') : (h.status === 'draft' ? '작성 중 삭제' : '인계 취소'), asking ? 'danger' : 'ghost')); }
      if (h.status === 'completed' && u.uid === h.toUid) a.push('<p class="ho-hint">인계자나 점장의 확인을 기다립니다.</p>');
      const lg = h.status === 'draft' ? null : S.logs.get(h.id);
      const logHtml = !lg ? '' : `<div class="ho-log"><span class="ho-lab">기록</span>${lg.loading ? '<p class="ho-hint">불러오는 중입니다.</p>' : lg.error ? '<p class="ho-hint">기록을 불러오지 못했습니다. 카드를 닫았다가 다시 열어 주세요.</p>' : `<ol>${[...lg.rows].reverse().map(r => `<li>${esc(stamp(r.at))} ${esc(r.name)} ${esc(LOG_LABEL[r.action] || r.action)}${r.note ? ': ' + esc(r.note) : ''}</li>`).join('')}</ol>`}</div>`;
      body = `<div class="ho-body" id="ho-body-${esc(h.id)}">${h.returnReason && h.status === 'returned' ? `<div class="ho-note bad">보완 요청 사유: ${esc(h.returnReason)}</div>` : ''}${h.memo ? `<div class="ho-note">${esc(h.memo)}</div>` : ''}<ul class="ho-items">${list.map(i => itemHtml(h, i)).join('')}</ul>${a.length ? `<div class="ho-actions">${a.join('')}</div>` : ''}${logHtml}</div>`;
    }
    return `<article class="ho-card"><button type="button" class="ho-head" data-ho="toggle" data-id="${esc(h.id)}" data-fk="t-${esc(h.id)}" aria-expanded="${open}"><span class="ho-ttl">${esc(titleOf(h))}</span>
      <span class="ho-meta"><span class="ho-pill ${tone}">${label}</span><span>부재 ${esc(period(h))}</span>${unacceptedSoon(h) ? '<span class="ho-pill bad">부재 임박, 미수락</span>' : ''}${late ? `<span class="ho-pill bad">기한 지남 ${late}건</span>` : ''}${inactiveTo(h) ? '<span class="ho-pill bad">인수자 변경 필요</span>' : ''}</span>${routeHtml(h)}</button>${body}</article>`;
  }
  function html() {
    if (!me()) return '';
    if (S.errors.live) return `<div class="empty"><b>인계를 불러오지 못했습니다</b>${S.errors.live === 'denied' ? '이 기능의 권한 설정이 아직 없습니다. 점장에게 알려 주세요.' : '새로고침해 주세요.'} 예약·문의 화면은 그대로 쓸 수 있습니다.</div>`;
    if (!S.liveLoaded || !S.draftsLoaded) return '<div class="empty"><b>인계를 불러오는 중입니다</b></div>';
    const views = [['in', '인수'], ['out', '보낸 인계'], ['all', '전체'], ['past', '지난 건']];
    const n = tabCounts(), cntSr = { in: '완료 보고 전', out: '종결 전' };
    const cnt = k => n[k] ? `<span class="cnt" aria-hidden="true">${n[k]}</span><span class="sr">, ${cntSr[k]} ${n[k]}건</span>` : '';
    const rows = visible();
    const empty = { in: ['인수할 인계가 없습니다', '누군가 인계를 보내면 여기에 나타납니다.'], out: ['보낸 인계가 없습니다', '부재 전에 ‘새 업무 → 인계’로 업무를 넘겨 주세요.'], all: ['진행 중인 인계가 없습니다', '‘새 업무 → 인계’로 시작할 수 있습니다.'], past: ['지난 건이 없습니다', '종결하거나 취소한 인계가 여기에 모입니다.'] }[S.view];
    let listHtml;
    if (S.view === 'past' && S.pastLoading) listHtml = '<div class="empty"><b>지난 건을 불러오는 중입니다</b></div>';
    else if (S.view === 'past' && S.errors.past) listHtml = '<div class="empty"><b>지난 건을 불러오지 못했습니다</b>‘지난 건’을 다시 눌러 주세요.</div>';
    else listHtml = rows.length ? rows.map(cardHtml).join('') : `<div class="empty"><b>${empty[0]}</b>${empty[1]}</div>`;
    return `<div class="ho-tools"><div class="seg" role="group" aria-label="목록 고르기">${views.map(([k, l]) => `<button type="button" data-ho="view" data-k="${k}" data-fk="v-${k}" aria-pressed="${S.view === k}">${l}${cnt(k)}</button>`).join('')}</div><button type="button" class="ho-b" data-ho="new" data-fk="new">+ 새 인계</button></div>
      ${S.errors.drafts ? '<p class="ho-note bad">임시저장 목록을 불러오지 못했습니다.</p>' : ''}${S.errors.staff ? '<p class="ho-note bad">직원 목록을 불러오지 못해 새 인계를 만들 수 없습니다.</p>' : ''}${listHtml}`;
  }
  function render(el) {
    target = el;
    const active = document.activeElement;
    const inside = active && el.contains(active);
    if (inside && active.dataset?.fk) S.keep = { key: active.dataset.fk, card: active.closest('.ho-card')?.querySelector('.ho-head')?.dataset.fk || '' };
    else if (inside || (active && active !== document.body)) S.keep = null;
    const typing = inside && active.matches('[data-ho-result]') ? [active.id, active.selectionStart, active.selectionEnd] : null;
    el.innerHTML = html();
    if (typing) { const t = el.querySelector('#' + typing[0]); if (t) { t.focus({ preventScroll: true }); t.setSelectionRange(typing[1], typing[2]); } }
    else restoreFocus();
  }
  /* 다시 그린 뒤 키보드 초점을 되돌린다. 저장 중이라 잠긴 버튼은 풀린 뒤에 되돌리고, 사라졌으면 그 카드 제목으로 옮긴다. */
  function restoreFocus() {
    if (!S.keep || !target || dlg.open) return;
    const byKey = k => k ? [...target.querySelectorAll('[data-fk]')].find(x => x.dataset.fk === k) : null;
    let next = byKey(S.keep.key);
    if (!next && !S.busy) next = byKey(S.keep.card);
    if (next && !next.disabled) { next.focus({ preventScroll: true }); S.keep = null; }
  }

  /* ───────── 입력 ───────── */
  async function onClick(e) {
    const b = e.target.closest?.('[data-ho]');
    if (!b || b.disabled) return;
    try {
      const act = b.dataset.ho, h = b.dataset.id ? find(b.dataset.id) : null, item = b.dataset.item, k = b.dataset.k;
      if (act !== 'cancel' && act !== 'uncheck') S.ask = null;
      if (b.dataset.id && !h) { closeDlg(); toast('상태가 바뀌었습니다. 목록을 다시 확인해 주세요.'); safeRefresh(); return; }
      if (act === 'view') { S.view = k; S.resultFor = null; if (k === 'past') loadPast(); safeRefresh(); }
      else if (act === 'toggle') { if (S.open.has(h.id)) S.open.delete(h.id); else { S.open.add(h.id); if (h.status !== 'draft') loadLogs(h.id); } safeRefresh(); }
      else if (act === 'accept' || act === 'report' || act === 'close') await run(act, h);
      else if (act === 'cancel') { if (S.ask === 'x' + h.id) { S.ask = null; await run('cancel', h); } else { S.ask = 'x' + h.id; safeRefresh(); } }
      else if (act === 'uncheck') { if (S.ask === 'u' + item) { S.ask = null; await run('uncheck', h, item); } else { S.ask = 'u' + item; safeRefresh(); } }
      else if (act === 'quick') await run('check', h, { item, result: '' });
      else if (act === 'open-result') { S.resultFor = item; S.resultText = ''; safeRefresh(); target?.querySelector('#ho-res-' + item)?.focus(); }
      else if (act === 'close-result') { S.resultFor = null; safeRefresh(); }
      else if (act === 'save-result') { if (await run('check', h, { item, result: S.resultText })) { S.resultFor = null; safeRefresh(); } }
      else if (act === 'new') openForm(null);
      else if (act === 'edit') { if (can('edit', h, me())) openForm(h); }
      else if (act === 'f-add') { readForm(); if (form && form.items.length < MAX_ITEMS) { form.items.push(blankItem()); drawForm(); dlg.querySelector('#ho-t-' + form.items.at(-1).id)?.focus(); } }
      else if (act === 'f-del') { readForm(); if (form) { form.items = form.items.filter(i => i.id !== item || i.locked); drawForm(); } }
      else if (act === 'f-send') await submitForm(true);
      else if (act === 'f-draft') await submitForm(false);
      else if (act === 'dlg-close') closeDlg();
      else if (act === 'ask-return') openReturn(h);
      else if (act === 'do-return') { const why = val('ho-why').trim(); if (!why) setErr('보완할 내용을 적어 주세요.'); else if (await run('return', h, why)) closeDlg(); else setErr('보내지 못했습니다. 연결을 확인하고 다시 눌러 주세요. 계속 안 되면 닫고 상태를 확인해 주세요.'); }
      else if (act === 'ask-reassign') openReassign(h);
      else if (act === 'do-reassign') { if (await run('reassign', h, val('ho-newto'))) closeDlg(); else setErr('바꾸지 못했습니다. 연결을 확인하고 다시 눌러 주세요. 계속 안 되면 닫고 상태를 확인해 주세요.'); }
    } catch (err) { console.error('[handover] click', err); S.busy = false; toast('처리하지 못했습니다. 새로고침해 주세요.'); }
  }
  function onInput(e) {
    if (e.target.matches?.('[data-ho-result]')) S.resultText = e.target.value;
    if (form && e.target.id === 'ho-to') { form.toUid = e.target.value; form.toName = S.staff.find(s => s.id === form.toUid)?.name || ''; const t = dlg.querySelector('#ho-title'); if (t) t.textContent = formTitle(); }
  }
  const onClose = () => { if (!dlg.open) { form = null; dialogMode = null; backToOpener(); } };
  const onCancelKey = e => { if (dialogMode === 'form' && !confirm('작성 중인 내용을 버리고 닫을까요?')) e.preventDefault(); };
  document.addEventListener('click', onClick);
  document.addEventListener('input', onInput);
  dlg.addEventListener('close', onClose);
  dlg.addEventListener('cancel', onCancelKey);

  subscribe();

  return {
    render,
    /** 허브의 ‘새 업무 → 인계’ 에서 호출 */
    openNew() { openForm(null); },
    /** 허브 '인계' 배지: 안쪽 '인수' + '보낸 인계' 숫자의 합(2026-12-16 보스 요청). 한 건이 두 쪽에 동시에 들 수 없어 중복이 없다. */
    openCount() { const n = tabCounts(); return n.in + n.out; },
    /** 왼쪽 메뉴 배지와 허브 첫 화면 고르기: 내가 수락해야 하는 인계 수 */
    badge() { const u = me(); return u ? S.live.filter(h => h.status === 'sent' && h.toUid === u.uid).length : 0; },
    /** 콘솔 상단 경고(HTML 문자열 배열) */
    banners() {
      const u = me(); if (!u || S.errors.live) return [];
      const gm = u.role === 'admin', out = [];
      const go = '<button data-act="tab" data-tab="ho">보기</button>';
      const soon = S.live.filter(h => unacceptedSoon(h) && (gm || h.toUid === u.uid || h.fromUid === u.uid));
      if (soon.length) out.push(`<div class="banner b-bad" role="alert"><div class="grow"><b>부재가 임박했는데 수락되지 않은 인계 ${soon.length}건</b></div>${go}</div>`);
      const late = S.live.filter(h => gm || h.toUid === u.uid).reduce((n, h) => n + itemsOf(h).filter(i => isLate(h, i)).length, 0);
      if (late) out.push(`<div class="banner b-warn"><div class="grow"><b>기한 지난 인계 업무 ${late}건</b></div>${go}</div>`);
      const gone = gm ? S.live.filter(inactiveTo).length : 0;
      if (gone) out.push(`<div class="banner b-warn"><div class="grow"><b>인수자 계정이 중지된 인계 ${gone}건</b> — 인수자 변경이 필요합니다.</div>${go}</div>`);
      return out;
    },
    /** 로그아웃·계정 전환 시 호출: 구독 해제, 작성 중 내용·목록 즉시 비움 */
    stop() {
      dead = true; clearInterval(dayTimer);
      unsubs.splice(0).forEach(f => { try { f(); } catch (e) { console.error(e); } });
      document.removeEventListener('click', onClick); document.removeEventListener('input', onInput);
      dlg.removeEventListener('close', onClose); dlg.removeEventListener('cancel', onCancelKey);
      closeDlg(); dlg.remove(); style.remove(); if (target) target.innerHTML = ''; target = null;
      S.live = []; S.drafts = []; S.past = []; S.staff = []; S.logs.clear(); S.open.clear(); S.resultText = '';
    }
  };
}
