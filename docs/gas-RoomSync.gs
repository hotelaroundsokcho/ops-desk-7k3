/* ───────── 콘솔 객실번호 → 체크인 시트 X열 반영 (2026-12-06 추가) ─────────
 * 직원은 통합운영콘솔에서 체크인 접수(guestLogs)에 객실을 적는다(Firestore 규칙으로 직원만·이력 강제).
 * 이 스크립트가 1분마다 반영 대기(roomsPending == true) 문서만 읽어 체크인_V1 X열에 적는다.
 *  - 시트 줄 찾기: 접수 때 AD열(콘솔키)에 적어 둔 문서 id. 기능 도입 전 접수는 키가 없어 'nokey'.
 *  - X열에 사람이 다른 값을 적어 두었으면 덮어쓰지 않고 'conflict'(시트 값을 sheetCurrent 로 알려 줌).
 *    단, 지난번에 이 스크립트가 적은 값(sheetValue)이거나 빈 칸이면 새 값으로 바꾼다.
 *  - 실패는 'error'로 남기고 다음 실행에서 다시 시도. conflict·error 는 입력 후 3일까지만 재시도.
 *  - 문서를 고칠 때는 읽은 시점(updateTime) 조건을 건다: 그 사이 직원이 또 바꿨으면 대기 표시를 지우지 않는다.
 * Firestore 읽기: 실행마다 쿼리 1회 + 대기 문서 수(평소 0~몇 건). 무료 한도(하루 5만) 안.
 */
var ROOM_COL = 24;          // X열: 객실 (기존 열, 사람이 직접 적던 칸)
var ROOM_KEY_COL = 30;      // AD열: 콘솔키 (접수 때 GAS가 기록)
var ROOM_RETRY_DAYS = 3;

function syncRoomsToSheet() { return roomSync_(CONSOLE_LOG_COLLECTION, PROD_SS_ID); }

/** 1분마다 실행 트리거 설치(한 번만 실행). 이미 있으면 다시 만들지 않는다. */
function installRoomSyncTrigger() {
  var has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'syncRoomsToSheet'; });
  if (!has) ScriptApp.newTrigger('syncRoomsToSheet').timeBased().everyMinutes(1).create();
  return has ? '이미 있음' : '설치함';
}
function removeRoomSyncTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'syncRoomsToSheet') ScriptApp.deleteTrigger(t); });
}

function rsNum_(v) { return v ? Number(v.integerValue || v.doubleValue || 0) : 0; }
function rsStr_(v) { return v && v.stringValue != null ? String(v.stringValue) : ''; }
function rsList_(v) { return v && v.arrayValue && v.arrayValue.values ? v.arrayValue.values.map(function (x) { return String(x.stringValue || x.integerValue || ''); }).filter(String) : []; }
function rsTime_(v) { return v && v.timestampValue ? new Date(v.timestampValue).getTime() : 0; }
function rsNorm_(s) { return String(s || '').split(/[\s,，./·]+/).map(function (x) { return x.replace(/호$/, '').trim(); }).filter(String).sort().join(','); }

function rsPatch_(coll, id, out, updateTime) {
  var mask = Object.keys(out).map(function (k) { return 'updateMask.fieldPaths=' + encodeURIComponent(k); }).join('&');
  var pre = updateTime ? '&currentDocument.updateTime=' + encodeURIComponent(updateTime) : '&currentDocument.exists=true';
  var fields = {}; for (var k in out) fields[k] = clEnc_(out[k]);
  return clFetch_('patch', clBase_() + '/' + coll + '/' + encodeURIComponent(id) + '?' + mask + pre, { fields: fields });
}

function roomSync_(coll, ssId) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return 'busy';
  try {
    var q = { structuredQuery: { from: [{ collectionId: coll }], where: { fieldFilter: { field: { fieldPath: 'roomsPending' }, op: 'EQUAL', value: { booleanValue: true } } }, limit: 200 } };
    var res = clFetch_('post', clBase_() + ':runQuery', q);
    if (res.getResponseCode() !== 200) throw new Error('runQuery ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
    var docs = JSON.parse(res.getContentText()).filter(function (r) { return r.document; }).map(function (r) { return r.document; });
    if (!docs.length) return 'nothing';

    var sh = SpreadsheetApp.openById(ssId).getSheetByName(CHECKIN_SHEET_NAME);
    var last = sh.getLastRow(), rowOf = {};
    if (last > 1) sh.getRange(2, ROOM_KEY_COL, last - 1, 1).getValues().forEach(function (v, i) { var k = String(v[0] || '').trim(); if (k) rowOf[k] = i + 2; });

    var n = 0;
    docs.forEach(function (d) {
      var id = d.name.split('/').pop(), f = d.fields || {};
      var rev = rsNum_(f.roomsRev), want = rsList_(f.rooms).join(', '), prev = rsStr_(f.sheetValue);
      var out = { sheetRev: rev, sheetSyncAt: new Date(), sheetCurrent: '' }, wrote = false;
      try {
        if (rsStr_(f.kind) !== 'checkin') out.sheetSync = 'nokey';
        else if (!rowOf[id]) out.sheetSync = 'nokey';
        else {
          var cell = sh.getRange(rowOf[id], ROOM_COL), cur = String(cell.getDisplayValue() || '').trim();
          if (cur === '' || cur === prev || rsNorm_(cur) === rsNorm_(want)) {
            if (cur !== want) { cell.setNumberFormat('@').setValue(want); wrote = true; }
            out.sheetSync = 'ok'; out.sheetValue = want;
          } else { out.sheetSync = 'conflict'; out.sheetCurrent = cur.slice(0, 60); }
        }
      } catch (e) { out.sheetSync = 'error'; Logger.log('roomSync ' + id + ': ' + e); }

      var old = Date.now() - rsTime_(f.roomsAt) > ROOM_RETRY_DAYS * 864e5;
      out.roomsPending = (out.sheetSync === 'conflict' || out.sheetSync === 'error') && !old;
      var r = rsPatch_(coll, id, out, d.updateTime);
      if (r.getResponseCode() !== 200) {
        // 그 사이 직원이 다시 바꿨거나(조건 불일치) 문서가 정리됨: 대기 표시는 그대로 두고 시트 상태만 남긴다(다음 실행에서 새 값 반영)
        delete out.roomsPending;
        var r2 = rsPatch_(coll, id, out, null);
        Logger.log('roomSync patch ' + id + ' ' + r.getResponseCode() + ' → retry ' + r2.getResponseCode());
      }
      n++;
    });
    SpreadsheetApp.flush();
    return 'done ' + n;
  } finally { lock.releaseLock(); }
}

/* ───── 개발 검증 (운영 데이터 건드리지 않음): 별도 컬렉션 guestLogs_devtest + 테스트 시트(TEST_SS_ID) ───── */
function devRoomSyncTest() {
  var coll = 'guestLogs_devtest', ss = SpreadsheetApp.openById(TEST_SS_ID), sh = ss.getSheetByName(CHECKIN_SHEET_NAME);
  var tag = 'ROOMSYNC-TEST-' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'HHmmss');
  var idA = 'devtest_' + Utilities.getUuid().slice(0, 8), idB = 'devtest_' + Utilities.getUuid().slice(0, 8);
  var log = [], ok = true;
  function check(name, cond) { log.push((cond ? 'PASS ' : 'FAIL ') + name); if (!cond) ok = false; }
  function put(id, fields) { var f = {}; for (var k in fields) f[k] = Array.isArray(fields[k]) ? { arrayValue: { values: fields[k].map(function (v) { return { stringValue: v }; }) } } : clEnc_(fields[k]); return clFetch_('patch', clBase_() + '/' + coll + '/' + id, { fields: f }).getResponseCode(); }
  function get(id) { return (JSON.parse(clFetch_('get', clBase_() + '/' + coll + '/' + id).getContentText()).fields) || {}; }
  function setRooms(id, rooms, rev) { var f = {}; f.rooms = { arrayValue: { values: rooms.map(function (v) { return { stringValue: v }; }) } }; f.roomsRev = clEnc_(rev); f.roomsPending = clEnc_(true); f.roomsAt = clEnc_(new Date());
    return clFetch_('patch', clBase_() + '/' + coll + '/' + id + '?updateMask.fieldPaths=rooms&updateMask.fieldPaths=roomsRev&updateMask.fieldPaths=roomsPending&updateMask.fieldPaths=roomsAt', { fields: f }).getResponseCode(); }
  var row = null;
  try {
    var r = new Array(ROOM_KEY_COL).join('.').split('.'); r[3] = tag; r[ROOM_KEY_COL - 1] = idA;
    sh.appendRow(r); row = sh.getLastRow();
    check('테스트 문서 만들기', put(idA, { kind: 'checkin', guestName: tag, rooms: ['1306'], roomsRev: 1, roomsPending: true, roomsAt: new Date() }) === 200
      && put(idB, { kind: 'checkin', guestName: tag + '-nokey', rooms: ['1927'], roomsRev: 1, roomsPending: true, roomsAt: new Date() }) === 200);

    roomSync_(coll, TEST_SS_ID);
    var a = get(idA), b = get(idB);
    check('1) 빈 칸이면 X열에 적는다', sh.getRange(row, ROOM_COL).getDisplayValue() === '1306' && rsStr_(a.sheetSync) === 'ok' && a.roomsPending.booleanValue === false && rsNum_(a.sheetRev) === 1);
    check('2) 시트 줄이 없으면 nokey', rsStr_(b.sheetSync) === 'nokey' && b.roomsPending.booleanValue === false);

    setRooms(idA, ['1306', '1927'], 2); roomSync_(coll, TEST_SS_ID); a = get(idA);
    check('3) 지난번에 적은 값이면 여러 객실로 바꾼다', sh.getRange(row, ROOM_COL).getDisplayValue() === '1306, 1927' && rsStr_(a.sheetSync) === 'ok' && rsNum_(a.sheetRev) === 2);

    sh.getRange(row, ROOM_COL).setValue('514'); setRooms(idA, ['505'], 3); roomSync_(coll, TEST_SS_ID); a = get(idA);
    check('4) 사람이 적은 다른 값은 덮어쓰지 않는다', sh.getRange(row, ROOM_COL).getDisplayValue() === '514' && rsStr_(a.sheetSync) === 'conflict' && rsStr_(a.sheetCurrent) === '514' && a.roomsPending.booleanValue === true);

    sh.getRange(row, ROOM_COL).clearContent(); roomSync_(coll, TEST_SS_ID); a = get(idA);
    check('5) 시트 칸을 비우면 다음 실행에서 반영', sh.getRange(row, ROOM_COL).getDisplayValue() === '505' && rsStr_(a.sheetSync) === 'ok' && a.roomsPending.booleanValue === false);

    setRooms(idA, [], 4); roomSync_(coll, TEST_SS_ID); a = get(idA);
    check('6) 객실을 비우면 X열도 비운다', sh.getRange(row, ROOM_COL).getDisplayValue() === '' && rsStr_(a.sheetSync) === 'ok');

    check('7) 대기 문서가 없으면 아무것도 안 한다', roomSync_(coll, TEST_SS_ID) === 'nothing');
  } catch (e) { check('예외 없음: ' + e, false); }
  finally {
    [idA, idB].forEach(function (id) { try { clFetch_('delete', clBase_() + '/' + coll + '/' + id); } catch (e) { } });
    if (row) try { sh.deleteRow(row); } catch (e) { }
  }
  Logger.log((ok ? '전체 통과' : '실패 있음') + '\n' + log.join('\n'));
  return ok;
}
