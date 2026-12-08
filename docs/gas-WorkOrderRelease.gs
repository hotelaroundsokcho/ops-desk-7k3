/* ───────── 업무지시 예약 공개 (2026-12-08 추가) ─────────
 * 넣는 곳: 호텔체크인API GAS 프로젝트(RoomSync.gs 와 같은 프로젝트). clFetch_ / clBase_ / clEnc_ 를 그대로 쓴다.
 * 하는 일: 1분마다 workOrders 중 released == false 인 문서만 읽어,
 *          status == 'open' 이고 releaseAt 이 지난 것만 released = true, releasedAt = 지금 으로 바꾼다.
 *  - 문서를 읽은 시점(updateTime) 조건을 건다: 그 사이 점장이 수정·취소했으면 이번에는 건드리지 않는다(다음 실행에서 다시 판단).
 *  - 예약 시각을 바꾸거나 내용을 고치는 일은 하지 않는다. 공개 표시 두 칸만 바꾼다.
 *  - 점장 콘솔도 같은 일을 한다(보조 경로). 둘이 동시에 해도 한쪽은 조건 불일치로 실패할 뿐 중복 공개는 없다.
 * Firestore 읽기: 실행마다 쿼리 1회 + 미공개 문서 수(평소 0~몇 건) → 하루 약 1,500회. 무료 한도(하루 5만) 안.
 */
var WO_COLLECTION = 'workOrders';

function releaseWorkOrders() { return woRelease_(WO_COLLECTION); }

/** 1분마다 실행 트리거 설치(한 번만 실행). 이미 있으면 다시 만들지 않는다. */
function installWorkOrderTrigger() {
  var has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'releaseWorkOrders'; });
  if (!has) ScriptApp.newTrigger('releaseWorkOrders').timeBased().everyMinutes(1).create();
  return has ? '이미 있음' : '설치함';
}
function removeWorkOrderTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'releaseWorkOrders') ScriptApp.deleteTrigger(t); });
}

function woTime_(v) { return v && v.timestampValue ? new Date(v.timestampValue).getTime() : 0; }
function woStr_(v) { return v && v.stringValue != null ? String(v.stringValue) : ''; }

function woRelease_(coll) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return 'busy';
  try {
    var q = { structuredQuery: { from: [{ collectionId: coll }], where: { fieldFilter: { field: { fieldPath: 'released' }, op: 'EQUAL', value: { booleanValue: false } } }, limit: 200 } };
    var res = clFetch_('post', clBase_() + ':runQuery', q);
    if (res.getResponseCode() !== 200) throw new Error('runQuery ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
    var docs = JSON.parse(res.getContentText()).filter(function (r) { return r.document; }).map(function (r) { return r.document; });
    var now = Date.now(), n = 0, skipped = 0;
    docs.forEach(function (d) {
      var f = d.fields || {}, id = d.name.split('/').pop();
      if (woStr_(f.status) !== 'open') return;               // 취소된 예약 건은 공개하지 않는다
      var at = woTime_(f.releaseAt);
      if (!at || at > now) return;                            // 아직 시각 전(또는 값 이상) → 그대로
      var url = clBase_() + '/' + coll + '/' + encodeURIComponent(id)
        + '?updateMask.fieldPaths=released&updateMask.fieldPaths=releasedAt'
        + '&currentDocument.updateTime=' + encodeURIComponent(d.updateTime);
      var r = clFetch_('patch', url, { fields: { released: { booleanValue: true }, releasedAt: clEnc_(new Date()) } });
      if (r.getResponseCode() === 200) n++;
      else { skipped++; Logger.log('woRelease ' + id + ' ' + r.getResponseCode() + ' ' + r.getContentText().slice(0, 160)); }
    });
    return 'released ' + n + (skipped ? ', skipped ' + skipped : '');
  } finally { lock.releaseLock(); }
}

/* ───── 개발 검증 (운영 데이터 건드리지 않음): 별도 컬렉션 workOrders_devtest ───── */
function devWorkOrderReleaseTest() {
  var coll = 'workOrders_devtest', log = [], ok = true;
  function check(name, cond) { log.push((cond ? 'PASS ' : 'FAIL ') + name); if (!cond) ok = false; }
  function put(id, fields) { var f = {}; for (var k in fields) f[k] = clEnc_(fields[k]); return clFetch_('patch', clBase_() + '/' + coll + '/' + id, { fields: f }).getResponseCode(); }
  function get(id) { return (JSON.parse(clFetch_('get', clBase_() + '/' + coll + '/' + id).getContentText()).fields) || {}; }
  var tag = 'WO-TEST-' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'HHmmss');
  var past = new Date(Date.now() - 60000), future = new Date(Date.now() + 3600000);
  var ids = [tag + '-due', tag + '-future', tag + '-cancelled', tag + '-done'];
  try {
    put(ids[0], { title: '시험 지난 예약', status: 'open', released: false, releaseAt: past });
    put(ids[1], { title: '시험 1시간 뒤', status: 'open', released: false, releaseAt: future });
    put(ids[2], { title: '시험 취소 건', status: 'cancelled', released: false, releaseAt: past });
    put(ids[3], { title: '시험 이미 공개', status: 'open', released: true, releaseAt: past });
    var out = woRelease_(coll);
    log.push('실행 결과: ' + out);
    check('지난 예약 → 공개', get(ids[0]).released && get(ids[0]).released.booleanValue === true);
    check('지난 예약 → 공개 시각 기록', !!(get(ids[0]).releasedAt && get(ids[0]).releasedAt.timestampValue));
    check('1시간 뒤 예약 → 그대로 미공개', get(ids[1]).released.booleanValue === false);
    check('취소 건 → 공개 안 함', get(ids[2]).released.booleanValue === false);
    check('이미 공개 건 → 그대로', get(ids[3]).released.booleanValue === true && !get(ids[3]).releasedAt);
    var again = woRelease_(coll);
    check('두 번째 실행에서 추가 공개 없음', again.indexOf('released 0') === 0);
  } finally {
    ids.forEach(function (id) { try { clFetch_('delete', clBase_() + '/' + coll + '/' + id); } catch (e) { } });
  }
  log.push(ok ? '모두 통과' : '실패 있음');
  Logger.log(log.join('\n'));
  return log.join('\n');
}
