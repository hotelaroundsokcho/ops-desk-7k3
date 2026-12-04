/* 전자세금계산서(매입) 탭 — 2026-12-04 추가
 * 데이터: Firestore taxInvoices (수집기 rsv-console-collector 의 TaxInvoice.gs 가 서비스 계정으로만 생성)
 *        taxInvoiceFiles/{id}  홈택스 암호화 원본(필요할 때만 1건씩 읽음)
 *        config/taxHeartbeat   수집 상태
 * 직원이 바꿀 수 있는 것은 처리 완료 표시(done, doneBy, doneByName, doneAt)뿐이다(Firestore 규칙으로 강제).
 * 처리 완료 해제는 점장(admin)만 — 예약 탭 '확인 해제'와 같은 원칙.
 * 이 파일이 실패해도 예약·문의·체크인 화면에는 영향이 없어야 한다(index.html 이 따로 불러옴). */

const LIVE_MAX = 300;   // 실시간 목록 상한. 날짜 필터는 이 목록 안에서 거른다(월 15건 안팎이라 1년 반치 이상).
const STALE_MIN = 75;   // 30분 주기 기준, 운영시간 중 이 시간 넘게 수집 기록이 없으면 안내

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toMs = v => v && typeof v.toDate === 'function' ? v.toDate().getTime() : v instanceof Date ? v.getTime() : 0;
const fDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
const fClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const kstHour = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
const md = ymd => /^\d{4}-\d{2}-\d{2}$/.test(ymd || '') ? `${+ymd.slice(5, 7)}.${+ymd.slice(8, 10)}` : '';
const stamp = t => t ? `${md(fDay.format(new Date(t)))} ${fClock.format(new Date(t))}` : '';
const won = n => typeof n === 'number' && isFinite(n) ? n.toLocaleString('ko-KR') + '원' : '';
const safeUrl = u => /^https:\/\//i.test(String(u || '')) ? String(u) : '';
// 원본 링크 2차 검증(2026-12-04): 업체별 '계산서 확인' 주소 모양이 아니면 버튼을 숨긴다.
// 스마트빌 메일의 광고 배너가 같은 smartbill.co.kr 주소라 광고가 '원본'으로 열린 사고 재발 방지. 수집기(TaxInvoice.gs)와 같은 규칙.
const VIEW_RULES = {
  '팝빌': /^https:\/\/(www\.)?popbill\.com\/App\/Taxinvoice\//i,
  '스마트빌': /^https:\/\/www2?\.smartbill\.co\.kr\/xDti\/n_mem\/loginCookieClear\.aspx\?login_ticket=/i,
  '이카운트': /^https:\/\/l\.ecount\.com\/[A-Za-z0-9]{6,40}$/
};
const viewUrlFor = r => { const u = safeUrl(r.viewUrl), re = VIEW_RULES[r.platform]; return u && re && re.test(u) && !/banner|redirect|except|unsubscribe|click/i.test(u) ? u : ''; };

const CSS = `
.tx-head{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:0 0 14px}
.tx-note{font-size:13px;color:var(--ink2);margin:-6px 0 14px}
.tx-card{display:grid;grid-template-columns:1fr auto;gap:10px 16px;align-items:start}
.tx-l1{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.tx-sup{font-size:16px;font-weight:700;word-break:break-all}
.tx-meta{display:flex;flex-wrap:wrap;gap:4px 16px;font-size:14px;color:var(--ink)}
.tx-meta b{color:var(--ink2);font-weight:500;margin-right:4px}
.tx-amt{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.tx-amt strong{display:block;font-size:18px}
.tx-amt small{display:block;color:var(--ink2);font-size:12.5px}
.tx-act{grid-column:1/-1;display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.tx-btn{min-height:40px;padding:0 14px;border-radius:12px;border:0;background:var(--surface2);box-shadow:inset 0 0 0 1.5px var(--line);color:var(--ink);font-weight:600;font-size:13.5px;display:inline-flex;align-items:center;gap:6px;text-decoration:none}
.tx-btn:focus-visible{outline:2px solid var(--sea);outline-offset:2px}
.tx-btn[disabled]{opacity:.55;cursor:default}
.tx-pw{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;color:var(--ink2);word-break:break-all}
.tx-done{margin-left:auto;display:inline-flex;align-items:center;gap:10px;min-height:44px;padding:0 16px 0 6px;border-radius:999px;border:0;background:var(--amber-t);box-shadow:inset 0 0 0 1.5px color-mix(in srgb,var(--amber) 70%,transparent);color:var(--amber-ink);font-weight:700;font-size:14px;transition:background .2s,box-shadow .2s}
.tx-done .box{width:32px;height:32px;border-radius:50%;border:2px solid var(--amber);background:var(--surface);display:grid;place-items:center;transition:background .2s,border-color .2s}
.tx-done .box svg{width:16px;height:16px;opacity:0;stroke:#fff}
.tx-done[aria-checked=true]{background:var(--glass-t);box-shadow:none;color:var(--glass-ink)}
.tx-done[aria-checked=true] .box{background:var(--glass);border-color:var(--glass)} .tx-done[aria-checked=true] .box svg{opacity:1}
.tx-done small{display:block;font-weight:500;font-size:11.5px;opacity:.85}
.tx-done[aria-disabled=true]{cursor:default}
.tx-done:focus-visible{outline:2px solid var(--sea);outline-offset:2px}
.tx-date{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:0 0 12px;font-size:13.5px;color:var(--ink2)}
.tx-date select,.tx-date input{min-height:40px}
.tx-pick{display:inline-flex;gap:6px;align-items:center}
.tx-date .seg button{min-height:40px}
.tx-sum{font-size:13px;color:var(--ink2);margin:0 0 12px}
.tx-warn{color:var(--rust-ink);font-size:13px}
@media (max-width:560px){.tx-card{grid-template-columns:1fr}.tx-amt{text-align:left}.tx-done{margin-left:0;width:100%}}
@media (prefers-reduced-motion:reduce){.tx-done,.tx-done .box{transition:none}}
`;
const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

export function start(ctx) {
  const { db, fs, toast } = ctx;
  const me = () => ctx.me();
  const S = { rows: [], loaded: false, error: '', hb: null, view: 'open', q: '', busy: new Set(),
    // 날짜 필터 (2026-12-04 보스 요청): range=all|month|day, basis=issue(작성일)|recv(수신일)
    range: 'all', basis: 'issue', ym: '', ymd: '' };
  let dirty = false;
  let target = null, dead = false;
  const unsubs = [];
  const style = document.createElement('style'); style.id = 'tx-style'; style.textContent = CSS; document.head.appendChild(style);
  const refresh = () => { if (dead) return; try { ctx.refresh(); } catch (e) { console.error('[taxinv] refresh', e); } };

  try {
    unsubs.push(fs.onSnapshot(fs.query(fs.collection(db, 'taxInvoices'), fs.orderBy('receivedAt', 'desc'), fs.limit(LIVE_MAX)), snap => {
      S.rows = snap.docs.map(d => ({ ...d.data({ serverTimestamps: 'estimate' }), id: d.id })); S.loaded = true; S.error = ''; refresh();
    }, e => { console.error('[taxinv]', e); S.loaded = true; S.error = e && e.code === 'permission-denied' ? 'denied' : 'error'; refresh(); }));
    unsubs.push(fs.onSnapshot(fs.doc(db, 'config', 'taxHeartbeat'), s => { S.hb = s.exists() ? s.data() : null; refresh(); }, e => console.error('[taxinv] hb', e)));
  } catch (e) { console.error('[taxinv] subscribe', e); S.loaded = true; S.error = 'error'; }

  const openRows = () => S.rows.filter(r => !r.done);
  const today = () => fDay.format(new Date());
  const recvDay = r => { const t = toMs(r.receivedAt); return t ? fDay.format(new Date(t)) : ''; };
  // 작성일 기준인데 작성일을 못 읽은 건은 수신일로 대신 거른다(목록에서 빠지지 않게)
  const dayOf = r => (S.basis === 'issue' && /^\d{4}-\d{2}-\d{2}$/.test(r.issueDate || '')) ? r.issueDate : recvDay(r);
  const inRange = r => {
    if (S.range === 'all') return true;
    const d = dayOf(r); if (!d) return false;
    return S.range === 'month' ? d.slice(0, 7) === S.ym : d === S.ymd;
  };
  const ymAdd = (ym, n) => { const y = +ym.slice(0, 4), m = +ym.slice(5, 7) - 1 + n; const yy = y + Math.floor(m / 12), mm = ((m % 12) + 12) % 12 + 1; return `${yy}-${String(mm).padStart(2, '0')}`; };
  const ymdAdd = (d, n) => fDay.format(new Date(new Date(d + 'T12:00:00+09:00').getTime() + n * 86400000));
  const pickerFocused = () => { const a = document.activeElement; return !!(a && target && target.contains(a) && a.matches('.tx-date select, .tx-date input')); };
  function yearsList() {   // 데이터에 있는 해부터 올해까지
    const y0 = +today().slice(0, 4); let lo = Math.min(y0, +(S.ym || today()).slice(0, 4));
    S.rows.forEach(r => { const d = dayOf(r); if (d) lo = Math.min(lo, +d.slice(0, 4)); });
    const out = []; for (let y = y0; y >= lo; y--) out.push(y); return out;
  }
  function dateBar() {
    const rg = S.range, b = S.basis;
    const segR = `<div class="seg" role="group" aria-label="기간"><button data-tx="range" data-v="all" aria-pressed="${rg === 'all'}">전체 기간</button><button data-tx="range" data-v="month" aria-pressed="${rg === 'month'}">월별</button><button data-tx="range" data-v="day" aria-pressed="${rg === 'day'}">일별</button></div>`;
    let pick = '';
    if (rg === 'month') {
      const y = S.ym.slice(0, 4), m = +S.ym.slice(5, 7);
      pick = `<button class="tx-btn" data-tx="step" data-v="-1" aria-label="이전 달">‹</button>
        <select class="field" id="txy" aria-label="연도">${yearsList().map(v => `<option value="${v}" ${String(v) === y ? 'selected' : ''}>${v}년</option>`).join('')}</select>
        <select class="field" id="txm" aria-label="월">${Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}" ${i + 1 === m ? 'selected' : ''}>${i + 1}월</option>`).join('')}</select>
        <button class="tx-btn" data-tx="step" data-v="1" aria-label="다음 달" ${S.ym >= today().slice(0, 7) ? 'disabled' : ''}>›</button>`;
    } else if (rg === 'day') {
      pick = `<button class="tx-btn" data-tx="step" data-v="-1" aria-label="전날">‹</button>
        <input class="field" type="date" id="txd" value="${esc(S.ymd)}" max="${today()}" aria-label="날짜 선택">
        <button class="tx-btn" data-tx="step" data-v="1" aria-label="다음 날" ${S.ymd >= today() ? 'disabled' : ''}>›</button>`;
    }
    const segB = rg === 'all' ? '' : `<div class="seg" role="group" aria-label="기준 날짜"><button data-tx="basis" data-v="issue" aria-pressed="${b === 'issue'}">작성일 기준</button><button data-tx="basis" data-v="recv" aria-pressed="${b === 'recv'}">수신일 기준</button></div>`;
    const back = rg === 'all' ? '' : `<button class="tx-btn" data-tx="range" data-v="all">전체 기간으로 돌아가기</button>`;
    return `<div class="tx-date">${segR}${pick ? `<span class="tx-pick">${pick}</span>` : ''}${segB}${back}</div>`;
  }
  function rangeLabel() {
    const k = S.basis === 'issue' ? '작성' : '수신';
    if (S.range === 'month') return `${+S.ym.slice(0, 4)}년 ${+S.ym.slice(5, 7)}월 ${k}`;
    if (S.range === 'day') return `${+S.ymd.slice(0, 4)}년 ${md(S.ymd).replace('.', '월 ')}일 ${k}`;
    return '';
  }

  function hbNote() {
    const h = S.hb;
    if (!h) return '<p class="tx-note">계산서 수집이 아직 시작되지 않았습니다.</p>';
    const ok = toMs(h.lastOkAt), h0 = kstHour();
    const active = h0 >= 8 && h0 < 21;
    if (h.lastError && toMs(h.lastRunAt) >= ok) return `<p class="tx-note tx-warn">최근 계산서 수집에 실패했습니다(${esc(stamp(toMs(h.lastRunAt)))}). 잠시 뒤 자동으로 다시 시도합니다.</p>`;
    // 밤사이(21~08시)는 수집하지 않으므로, 아침 8시 이후 경과 시간으로만 지연을 판단한다
    const k = new Date(Date.now() + 9 * 3600e3); k.setUTCHours(8, 0, 0, 0);
    const since = Math.max(ok, k.getTime() - 9 * 3600e3);
    if (active && ok && Date.now() - since > STALE_MIN * 60000) return `<p class="tx-note tx-warn">계산서 수집이 ${STALE_MIN}분 넘게 멈춰 있습니다. 마지막 수집 ${esc(stamp(ok))}</p>`;
    return `<p class="tx-note">마지막 수집 ${esc(stamp(ok))} · 오전 8시~오후 9시 사이 30분마다 새 계산서를 가져옵니다.</p>`;
  }

  function card(r) {
    const u = me() || {}, admin = u.role === 'admin', busy = S.busy.has(r.id);
    const hasAmt = typeof r.supplyAmount === 'number';
    const total = hasAmt ? r.supplyAmount + (typeof r.taxAmount === 'number' ? r.taxAmount : 0) : null;
    const amt = hasAmt
      ? `<div class="tx-amt"><strong>${esc(won(total))}</strong><small>공급가 ${esc(won(r.supplyAmount))} · 세액 ${esc(won(r.taxAmount) || '0원')}</small></div>`
      : `<div class="tx-amt"><small>금액은 원본에서 확인</small></div>`;
    const tags = [`<span class="tag t-new">${esc(r.platform)}</span>`];
    if (r.modified) tags.push('<span class="tag t-change">수정</span>');
    if (r.kind) tags.push(`<span class="tag t-change">${esc(r.kind)}</span>`);
    if (r.authOk === false) tags.push('<span class="tag t-cancel">발신 확인 실패</span>');
    const meta = [
      r.issueDate && `<span><b>작성일</b>${esc(md(r.issueDate))}</span>`,
      `<span><b>수신</b>${esc(stamp(toMs(r.receivedAt)))}</span>`,
      r.approvalNo && `<span><b>승인번호</b>${esc(r.approvalNo)}</span>`
    ].filter(Boolean).join('');
    const acts = [];
    const url = viewUrlFor(r);
    if (url) acts.push(`<a class="tx-btn" href="${esc(url)}" target="_blank" rel="noopener noreferrer">원본 보기 (새 탭)</a>`);
    if (r.hasFile) acts.push(`<button class="tx-btn" data-tx="file" data-id="${esc(r.id)}">원본 내려받기</button><span class="tx-pw">열 때 비밀번호: 사업자등록번호 10자리</span>`);
    if (r.guestPw) acts.push(`<span class="tx-pw">비회원 비밀번호 ${esc(r.guestPw)}</span><button class="tx-btn" data-tx="copy" data-v="${esc(r.guestPw)}">복사</button>`);
    if (r.linkExpires) acts.push(`<span class="tx-pw">링크 유효: ${esc(r.linkExpires)}</span>`);
    if (!url && !r.hasFile && r.platform !== '홈택스') acts.push(`<span class="tx-pw">원본 링크를 확인하지 못했습니다. ${r.platform === '스마트빌' ? '스마트빌(smartbill.co.kr) 비회원 조회에서 위 비밀번호로 열거나, ' : ''}홈택스에서 승인번호·공급자로 조회해 주세요.</span>`);
    const canToggle = !busy && (!r.done || admin);
    const doneBtn = `<button class="tx-done" role="checkbox" aria-checked="${!!r.done}" ${canToggle ? '' : 'aria-disabled="true"'} data-tx="done" data-id="${esc(r.id)}">
      <span class="box" aria-hidden="true">${CHECK}</span><span>${r.done ? '처리 완료' : '처리 전'}${r.done ? `<small>${esc(r.doneByName || '')} · ${esc(stamp(toMs(r.doneAt)))}</small>` : '<small>확인했으면 눌러 주세요</small>'}</span></button>`;
    return `<article class="card tx-card" aria-label="${esc(r.supplier)} 세금계산서">
      <div><div class="tx-l1">${tags.join('')}<span class="tx-sup">${esc(r.supplier)}</span></div><div class="tx-meta" style="margin-top:8px">${meta}</div></div>
      ${amt}
      <div class="tx-act">${acts.join('')}${doneBtn}</div></article>`;
  }

  function render(el, force) {
    target = el;
    if (!force && pickerFocused()) { dirty = true; return; }   // 날짜를 고르는 중에는 다시 그리지 않는다(선택창 닫힘 방지)
    dirty = false;
    if (!S.loaded) { el.innerHTML = '<div class="empty"><b>계산서를 불러오는 중입니다</b></div>'; return; }
    if (S.error) { el.innerHTML = `<div class="empty"><b>계산서를 불러오지 못했습니다</b>${S.error === 'denied' ? '열람 권한이 아직 설정되지 않았습니다. 점장에게 알려 주세요.' : '새로고침해 주세요. 다른 화면은 그대로 쓸 수 있습니다.'}</div>`; return; }
    const q = S.q.trim().toLowerCase();
    let rows = (S.view === 'open' ? openRows() : S.rows).filter(inRange);
    if (q) rows = rows.filter(r => [r.supplier, r.approvalNo, r.platform].some(v => String(v || '').toLowerCase().includes(q)));
    const nOpen = openRows().length;
    const focusQ = document.activeElement && document.activeElement.id === 'txq';
    el.innerHTML = `<div class="tx-head">
        <div class="seg" role="group" aria-label="보기"><button data-tx="view" data-v="open" aria-pressed="${S.view === 'open'}">처리 전${nOpen ? ` ${nOpen}` : ''}</button><button data-tx="view" data-v="all" aria-pressed="${S.view === 'all'}">전체</button></div>
        <div class="search grow"><input class="field" id="txq" type="search" placeholder="공급자 · 승인번호" value="${esc(S.q)}" aria-label="계산서 검색" style="padding-left:15px"></div></div>
      ${hbNote()}
      ${dateBar()}
      ${S.range === 'all' ? '' : (() => { const inR = S.rows.filter(inRange), o = inR.filter(r => !r.done).length;
        return `<p class="tx-sum">${esc(rangeLabel())} ${inR.length}건 · 그중 처리 전 ${o}건${S.basis === 'issue' && inR.some(r => !/^\d{4}-\d{2}-\d{2}$/.test(r.issueDate || '')) ? ' · 작성일을 읽지 못한 건은 수신일로 넣었습니다' : ''}</p>`; })()}
      <div id="txList">${rows.length ? rows.map(card).join('') : S.range !== 'all'
        ? `<div class="empty"><b>${esc(rangeLabel())} 계산서가 ${S.view === 'open' ? '처리 전으로 남은 것이 없습니다' : '없습니다'}</b>다른 날짜를 고르거나 "전체 기간으로 돌아가기"를 누르세요.</div>`
        : `<div class="empty"><b>${S.view === 'open' ? '처리할 계산서가 없습니다' : '받은 계산서가 없습니다'}</b>${S.view === 'open' ? '새 매입 계산서가 오면 여기에 나타납니다.' : ''}</div>`}</div>`;
    const inp = el.querySelector('#txq');
    inp.oninput = e => { S.q = e.target.value; render(el); };
    if (focusQ) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    const ys = el.querySelector('#txy'), ms = el.querySelector('#txm'), ds = el.querySelector('#txd');
    // 사용자가 직접 고른 경우에는 바로 다시 그리고, 고르던 칸에 초점을 되돌린다(키보드 사용 유지)
    const reFocus = id => { const n = el.querySelector('#' + id); if (n) n.focus(); };
    const setYm = e => { S.ym = `${ys.value}-${String(ms.value).padStart(2, '0')}`; const id = e.target.id; render(el, true); reFocus(id); };
    if (ys) { ys.onchange = setYm; ms.onchange = setYm; ys.onblur = ms.onblur = () => setTimeout(() => { if (dirty) render(el); }, 0); }
    if (ds) {
      ds.onchange = () => { if (/^\d{4}-\d{2}-\d{2}$/.test(ds.value) && ds.value <= today()) { S.ymd = ds.value; render(el, true); reFocus('txd'); } };
      ds.onblur = () => setTimeout(() => { if (dirty) render(el); }, 0);
    }
  }

  async function toggleDone(id) {
    const r = S.rows.find(x => x.id === id), u = me();
    if (!r || !u || S.busy.has(id)) return;
    if (r.done && u.role !== 'admin') return toast('처리 완료 해제는 점장만 할 수 있습니다.');
    S.busy.add(id); refresh();
    try {
      const next = !r.done;
      await fs.updateDoc(fs.doc(db, 'taxInvoices', id), next
        ? { done: true, doneBy: u.uid, doneByName: u.name || '', doneAt: fs.serverTimestamp() }
        : { done: false, doneBy: null, doneByName: null, doneAt: null });
      toast(next ? '처리 완료로 표시했습니다.' : '처리 완료를 해제했습니다.');
    } catch (e) {
      console.error('[taxinv] done', e);
      toast(e && e.code === 'permission-denied' ? '권한이 없어 저장하지 못했습니다.' : '저장하지 못했습니다. 잠시 뒤 다시 눌러 주세요.');
    } finally { S.busy.delete(id); refresh(); }
  }

  async function download(id, btn) {
    const r = S.rows.find(x => x.id === id); if (!r) return;
    if (btn) btn.disabled = true;
    try {
      const s = await fs.getDoc(fs.doc(db, 'taxInvoiceFiles', id));
      if (!s.exists()) return toast('원본 파일이 보관되어 있지 않습니다. 홈택스에서 승인번호로 조회해 주세요.', 6000);
      const f = s.data(), bin = atob(f.b64 || ''), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: 'text/html' }), a = document.createElement('a');
      const name = `세금계산서_${String(r.supplier || '').replace(/[\\/:*?"<>|\s]+/g, '_')}_${r.issueDate || ''}.html`;
      a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      toast('내려받았습니다. 파일을 열고 사업자등록번호를 입력하세요.', 6000);
    } catch (e) { console.error('[taxinv] file', e); toast('원본을 내려받지 못했습니다. 잠시 뒤 다시 시도해 주세요.'); }
    finally { if (btn) btn.disabled = false; }
  }

  function onClick(e) {
    const b = e.target.closest?.('[data-tx]'); if (!b || !target || !target.contains(b)) return;
    const k = b.dataset.tx;
    if (k === 'view') { S.view = b.dataset.v; render(target); }
    else if (k === 'range') {
      S.range = b.dataset.v;
      if (S.range === 'month' && !S.ym) S.ym = today().slice(0, 7);
      if (S.range === 'day' && !S.ymd) S.ymd = today();
      render(target);
    }
    else if (k === 'basis') { S.basis = b.dataset.v; render(target); }
    else if (k === 'step') {
      const n = +b.dataset.v;
      if (S.range === 'month') { const v = ymAdd(S.ym, n); if (v <= today().slice(0, 7)) S.ym = v; }
      else if (S.range === 'day') { const v = ymdAdd(S.ymd, n); if (v <= today()) S.ymd = v; }
      render(target);
    }
    else if (k === 'done') toggleDone(b.dataset.id);
    else if (k === 'file') download(b.dataset.id, b);
    else if (k === 'copy') { navigator.clipboard?.writeText(b.dataset.v).then(() => toast('비밀번호를 복사했습니다.'), () => toast('복사하지 못했습니다. 직접 선택해 복사해 주세요.')); }
  }
  document.addEventListener('click', onClick);

  /** 상단 원형 요약(히어로)용 데이터. 문자열은 index.html 이 이스케이프한다. 날짜 필터와 무관하게 전체 기준. */
  function hero() {
    if (S.error) return { tone: 'bad', n: '!', lab: '확인 필요', title: '계산서를 불러오지 못했습니다', sub: S.error === 'denied' ? '열람 권한이 아직 설정되지 않았습니다. 점장에게 알려 주세요.' : '새로고침해 주세요.', pills: [] };
    if (!S.loaded) return { tone: 'wait', n: '–', lab: '처리 전', title: '확인하는 중입니다', sub: '계산서를 불러오고 있습니다.', pills: [] };
    const open = openRows(), n = open.length, h = S.hb, now = Date.now();
    // 수집 상태 한 줄
    let col = { bad: false, text: '계산서 수집이 아직 시작되지 않았습니다' };
    if (h) {
      const ok = toMs(h.lastOkAt), h0 = kstHour(), active = h0 >= 8 && h0 < 21;
      const k = new Date(now + 9 * 3600e3); k.setUTCHours(8, 0, 0, 0);
      const since = Math.max(ok, k.getTime() - 9 * 3600e3);
      if (h.lastError && toMs(h.lastRunAt) >= ok) col = { bad: true, text: `계산서 수집 실패 · ${stamp(toMs(h.lastRunAt))}` };
      else if (active && ok && now - since > STALE_MIN * 60000) col = { bad: true, text: `계산서 수집 ${STALE_MIN}분 넘게 멈춤` };
      else if (!active) col = { bad: false, text: `야간 휴지 중 · 오전 8시 재개${ok ? ` · 마지막 ${stamp(ok)}` : ''}` };
      else col = { bad: false, text: `계산서 수집 정상${ok ? ` · ${fClock.format(new Date(ok))} 확인` : ''}` };
    }
    const pills = [];
    const td = today(), todays = S.rows.filter(r => recvDay(r) === td);
    pills.push({ t: `오늘 도착 ${todays.length}건 · 처리 ${todays.filter(r => r.done).length}건` });
    if (n) {
      const oldest = open.reduce((a, r) => { const t = toMs(r.receivedAt); return t && (!a || t < a) ? t : a; }, 0);
      if (oldest) { const dd = Math.floor((now - oldest) / 86400000); pills.push({ t: `가장 오래된 처리 전 ${dd < 1 ? '오늘 수신' : dd + '일 전 수신'}`, c: dd >= 7 ? 'warn' : '' }); }
    }
    const last = S.rows.filter(r => r.done && toMs(r.doneAt)).sort((a, b) => toMs(b.doneAt) - toMs(a.doneAt))[0];
    if (last) pills.push({ t: `마지막 처리 ${last.doneByName || ''} ${stamp(toMs(last.doneAt))}` });
    if (col.bad) return { tone: 'bad', n: String(n), lab: '처리 전', title: n ? `처리 전 ${n}건 · 수집 상태를 확인해 주세요` : '처리 전 0건 — 수집 상태를 확인해 주세요', sub: `${col.text} · 새 계산서는 공용 메일에서 직접 확인해 주세요.`, pills };
    if (n) return { tone: 'quiet', n: n >= 200 ? '200+' : String(n), lab: '처리 전', title: '확인할 계산서가 있습니다', sub: col.text, pills };
    return { tone: 'ok', n: '0', lab: '처리 전', title: '모두 처리했습니다', sub: col.text, pills };
  }

  return {
    render,
    hero,
    /** 탭 배지: 처리 전 건수 */
    badge() { return S.error ? 0 : openRows().length; },
    stop() {
      dead = true;
      unsubs.splice(0).forEach(f => { try { f(); } catch (e) { console.error(e); } });
      document.removeEventListener('click', onClick); style.remove();
      if (target) target.innerHTML = ''; target = null; S.rows = []; S.hb = null;
    }
  };
}
