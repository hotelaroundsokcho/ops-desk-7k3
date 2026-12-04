/* 전자세금계산서(매입) 탭 — 2026-12-04 추가
 * 데이터: Firestore taxInvoices (수집기 rsv-console-collector 의 TaxInvoice.gs 가 서비스 계정으로만 생성)
 *        taxInvoiceFiles/{id}  홈택스 암호화 원본(필요할 때만 1건씩 읽음)
 *        config/taxHeartbeat   수집 상태
 * 직원이 바꿀 수 있는 것은 처리 완료 표시(done, doneBy, doneByName, doneAt)뿐이다(Firestore 규칙으로 강제).
 * 처리 완료 해제는 점장(admin)만 — 예약 탭 '확인 해제'와 같은 원칙.
 * 이 파일이 실패해도 예약·문의·체크인 화면에는 영향이 없어야 한다(index.html 이 따로 불러옴). */

const LIVE_MAX = 300;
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
.tx-warn{color:var(--rust-ink);font-size:13px}
@media (max-width:560px){.tx-card{grid-template-columns:1fr}.tx-amt{text-align:left}.tx-done{margin-left:0;width:100%}}
@media (prefers-reduced-motion:reduce){.tx-done,.tx-done .box{transition:none}}
`;
const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

export function start(ctx) {
  const { db, fs, toast } = ctx;
  const me = () => ctx.me();
  const S = { rows: [], loaded: false, error: '', hb: null, view: 'open', q: '', busy: new Set() };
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
    const url = safeUrl(r.viewUrl);
    if (url) acts.push(`<a class="tx-btn" href="${esc(url)}" target="_blank" rel="noopener noreferrer">원본 보기 (새 탭)</a>`);
    if (r.hasFile) acts.push(`<button class="tx-btn" data-tx="file" data-id="${esc(r.id)}">원본 내려받기</button><span class="tx-pw">열 때 비밀번호: 사업자등록번호 10자리</span>`);
    if (r.guestPw) acts.push(`<span class="tx-pw">비회원 비밀번호 ${esc(r.guestPw)}</span><button class="tx-btn" data-tx="copy" data-v="${esc(r.guestPw)}">복사</button>`);
    if (r.linkExpires) acts.push(`<span class="tx-pw">링크 유효: ${esc(r.linkExpires)}</span>`);
    if (!url && !r.hasFile && r.platform !== '홈택스') acts.push('<span class="tx-pw">원본 링크가 없습니다. 홈택스에서 승인번호·공급자로 조회해 주세요.</span>');
    const canToggle = !busy && (!r.done || admin);
    const doneBtn = `<button class="tx-done" role="checkbox" aria-checked="${!!r.done}" ${canToggle ? '' : 'aria-disabled="true"'} data-tx="done" data-id="${esc(r.id)}">
      <span class="box" aria-hidden="true">${CHECK}</span><span>${r.done ? '처리 완료' : '처리 전'}${r.done ? `<small>${esc(r.doneByName || '')} · ${esc(stamp(toMs(r.doneAt)))}</small>` : '<small>확인했으면 눌러 주세요</small>'}</span></button>`;
    return `<article class="card tx-card" aria-label="${esc(r.supplier)} 세금계산서">
      <div><div class="tx-l1">${tags.join('')}<span class="tx-sup">${esc(r.supplier)}</span></div><div class="tx-meta" style="margin-top:8px">${meta}</div></div>
      ${amt}
      <div class="tx-act">${acts.join('')}${doneBtn}</div></article>`;
  }

  function render(el) {
    target = el;
    if (!S.loaded) { el.innerHTML = '<div class="empty"><b>계산서를 불러오는 중입니다</b></div>'; return; }
    if (S.error) { el.innerHTML = `<div class="empty"><b>계산서를 불러오지 못했습니다</b>${S.error === 'denied' ? '열람 권한이 아직 설정되지 않았습니다. 점장에게 알려 주세요.' : '새로고침해 주세요. 다른 화면은 그대로 쓸 수 있습니다.'}</div>`; return; }
    const q = S.q.trim().toLowerCase();
    let rows = S.view === 'open' ? openRows() : S.rows;
    if (q) rows = rows.filter(r => [r.supplier, r.approvalNo, r.platform].some(v => String(v || '').toLowerCase().includes(q)));
    const nOpen = openRows().length;
    const focusQ = document.activeElement && document.activeElement.id === 'txq';
    el.innerHTML = `<div class="tx-head">
        <div class="seg" role="group" aria-label="보기"><button data-tx="view" data-v="open" aria-pressed="${S.view === 'open'}">처리 전${nOpen ? ` ${nOpen}` : ''}</button><button data-tx="view" data-v="all" aria-pressed="${S.view === 'all'}">전체</button></div>
        <div class="search grow"><input class="field" id="txq" type="search" placeholder="공급자 · 승인번호" value="${esc(S.q)}" aria-label="계산서 검색" style="padding-left:15px"></div></div>
      ${hbNote()}
      <div id="txList">${rows.length ? rows.map(card).join('') : `<div class="empty"><b>${S.view === 'open' ? '처리할 계산서가 없습니다' : '받은 계산서가 없습니다'}</b>${S.view === 'open' ? '새 매입 계산서가 오면 여기에 나타납니다.' : ''}</div>`}</div>`;
    const inp = el.querySelector('#txq');
    inp.oninput = e => { S.q = e.target.value; render(el); };
    if (focusQ) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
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
    else if (k === 'done') toggleDone(b.dataset.id);
    else if (k === 'file') download(b.dataset.id, b);
    else if (k === 'copy') { navigator.clipboard?.writeText(b.dataset.v).then(() => toast('비밀번호를 복사했습니다.'), () => toast('복사하지 못했습니다. 직접 선택해 복사해 주세요.')); }
  }
  document.addEventListener('click', onClick);

  return {
    render,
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
