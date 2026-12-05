/* 직원 포털 연동 — 포털 로그아웃 신호(ha_logout) 수신, 매일 20:30 만료 규칙
   - 무조작 자동 로그아웃은 두지 않는다(콘솔에 새 예약이 오래 안 들어와도 로그아웃되면 알림을 놓치기 때문).
   - 직원 세션이 열려 있는 탭에서만 로그아웃 신호에 반응한다(isActive가 참일 때). 메이드 계정·메이드 출근 화면은 제외.
   - ha_logout 은 포털이 로그아웃할 때 쓴다. storage 이벤트는 값이 바뀔 때 '다른 탭'에만 오므로, 이미 남아 있는 값에는 반응하지 않는다.
   - 이 파일은 화면 편의 기능이다. 서버 세션 폐기는 각 앱의 기존 로그아웃 경로가 담당한다. */
(function () {
  'use strict';
  var LK = 'ha_logout';
  var cfg = null;

  function active() { try { return !!(cfg && cfg.isActive()); } catch (e) { return false; } }

  window.addEventListener('storage', function (ev) {
    if (ev.key !== LK || !ev.newValue || !cfg) return;
    var v = Number(ev.newValue) || 0;
    if (Math.abs(Date.now() - v) > 60000) return;     // 오래된 값은 무시
    if (!active()) return;
    try { cfg.onPortalLogout(); } catch (e) { /* 로그아웃 처리 실패가 앱을 멈추지 않게 */ }
  });


  /* ── 매일 저녁 8시 30분(한국시간) 자동 만료 ──
     로그인한 시각 이후 처음 오는 20:30 이 지나면 그 로그인은 무효다. 20:30 이후의 새 로그인은 다음 20:30 까지 유효하다.
     PC를 끄고 다음 날 켜도, 로그인 시각이 지난 20:30 보다 앞서면 켜는 순간 무효가 된다. 한국은 일광절약시간이 없어 +9시간 고정. */
  var KST = 9 * 3600000, CUT = 20.5 * 3600000, DAY = 86400000;
  function nextCutoff(loginMs) {
    var k = loginMs + KST, day = Math.floor(k / DAY) * DAY, c = day + CUT;
    if (k >= c) c += DAY;
    return c - KST;
  }
  function expired(loginMs, nowMs) { return !(loginMs > 0) || nowMs >= nextCutoff(loginMs); }
  /* Firebase ID 토큰 claims 로 판정한다. auth_time(로그인 시각)과 iat(방금 강제 갱신한 토큰의 발급 시각 = 서버 시각)는 서버가 정한 값이다.
     기기 시계가 뒤로 돌려져 있어도 서버 시각이 더 늦으면 서버 시각을 쓴다(앞으로 돌려진 경우는 일찍 로그아웃될 뿐 안전한 쪽). */
  function claimsExpired(claims, deviceNow) {
    var login = claims && Number(claims.auth_time) * 1000, srv = claims && Number(claims.iat) * 1000 || 0;
    return expired(login, Math.max(deviceNow, srv));
  }
  var CUT_MSG = '저녁 8시 30분이 지나 로그아웃했어요. 다시 들어와 주세요.';

  /* ── 로그아웃·만료 시 직원 포털로 보내기 ──
     비상 접속: 주소에 ?direct=1 을 붙여 연 탭은 그 탭이 닫힐 때까지 포털로 보내지 않고 각 앱의 자체 로그인 화면을 쓴다.
     루프 방지: 15초 안에 이미 한 번 보냈다면 다시 보내지 않는다(포털→앱→포털 반복 차단). 메이드 화면은 이 함수를 부르지 않는다. */
  var PORTAL_URL = 'https://hotelaroundsokcho.github.io/hotel-portal/';
  function ssGet(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
  function ssSet(k, v) { try { sessionStorage.setItem(k, v); } catch (e) { /* 저장소 차단 시 이 페이지 안에서만 */ } }
  var directNow = false;
  try { directNow = new URLSearchParams(location.search).get('direct') === '1'; } catch (e) { directNow = false; }
  if (directNow) ssSet('ha_direct', '1');
  function isDirect() { return directNow || ssGet('ha_direct') === '1'; }
  function toPortal(reason) {
    if (isDirect()) return false;
    var t = Date.now(), prev = Number(ssGet('ha_redir')) || 0;
    if (t - prev < 15000) return false;
    ssSet('ha_redir', String(t));
    location.replace(PORTAL_URL + (reason === 'cut' ? '?m=cut' : ''));
    return true;
  }

  /* cfg: { isActive(): boolean, onPortalLogout(): void } */
  window.HaBridge = { init: function (c) { cfg = c; }, toPortal: toPortal, isDirect: isDirect, cutoff: { next: nextCutoff, expired: expired, claimsExpired: claimsExpired, MSG: CUT_MSG } };
})();
