/* 직원 포털 연동 — 조작 기록(ha_activity)과 포털 로그아웃 신호(ha_logout) 수신
   - 직원 세션이 열려 있는 탭에서만 조작을 기록한다(isActive가 참일 때). 메이드 계정·메이드 출근 화면은 기록하지 않는다.
   - 기록은 5초에 한 번만 쓴다. 포털 탭이 이 값을 보고 '무조작 30분' 시계를 늦춘다.
   - ha_logout 은 포털이 로그아웃할 때 쓴다. storage 이벤트는 값이 바뀔 때 '다른 탭'에만 오므로, 이미 남아 있는 값에는 반응하지 않는다.
   - 이 파일은 화면 편의 기능이다. 서버 세션 폐기는 각 앱의 기존 로그아웃 경로가 담당한다. */
(function () {
  'use strict';
  var AK = 'ha_activity', LK = 'ha_logout', EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'];
  var cfg = null, last = 0;

  function lsSet(k, v) { try { localStorage.setItem(k, String(v)); } catch (e) { /* 저장소 차단 시 생략 */ } }
  function active() { try { return !!(cfg && cfg.isActive()); } catch (e) { return false; } }

  function onAct() {
    if (!cfg) return;
    var t = Date.now();
    if (t - last < 5000) return;
    if (!active()) return;
    last = t;
    lsSet(AK, t);
  }
  EVENTS.forEach(function (n) { window.addEventListener(n, onAct, { capture: true, passive: true }); });

  window.addEventListener('storage', function (ev) {
    if (ev.key !== LK || !ev.newValue || !cfg) return;
    var v = Number(ev.newValue) || 0;
    if (Math.abs(Date.now() - v) > 60000) return;     // 오래된 값은 무시
    if (!active()) return;
    try { cfg.onPortalLogout(); } catch (e) { /* 로그아웃 처리 실패가 앱을 멈추지 않게 */ }
  });

  /* cfg: { isActive(): boolean, onPortalLogout(): void } */
  window.HaBridge = { init: function (c) { cfg = c; } };
})();
