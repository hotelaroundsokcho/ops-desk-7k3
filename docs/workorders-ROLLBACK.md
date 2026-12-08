# 업무지시 탭 — 운영 반영 순서와 되돌리기

작성 2026-12-08. 운영 반영은 보스 승인 뒤에만 한다.

## 바뀌는 곳 3군데

| 곳 | 무엇 | 되돌리기 |
|---|---|---|
| Firestore 규칙 (hotel-around-rsv) | `workOrders` 블록 추가 (`firestore-workorders-rules.txt`) | 규칙 기록에서 게시 직전 본으로 복원하거나, 블록만 지우고 게시 |
| 호텔체크인API GAS | `WorkOrderRelease.gs` 추가 + 1분 트리거 `releaseWorkOrders` | `removeWorkOrderTrigger()` 실행 후 파일 삭제 |
| 콘솔 (ops-desk-7k3) | `workorder.js` 추가, `index.html` 메뉴·배지·경고 연결 | PR 되돌리기(revert) 병합. GitHub Pages 반영까지 약 10분 |

## 반영 순서 (승인 후)

1. **규칙 먼저.** 운영 규칙의 맨 끝 `match /{document=**}` 바로 앞에 블록을 넣고 게시. 게시 전 규칙 기록의 현재 본 시각을 메모해 둔다(되돌릴 지점).
2. **GAS.** 호텔체크인API 편집기에 `WorkOrderRelease.gs` 추가 → `devWorkOrderReleaseTest` 실행(별도 컬렉션 `workOrders_devtest`만 씀, 끝나면 지움) → 6개 통과 확인 → `installWorkOrderTrigger` 실행. 트리거는 HEAD 코드로 돌기 때문에 웹앱 새 버전 배포는 필요 없다.
3. **콘솔 PR 병합.** `index.html` 의 `WO_VER` 값으로 캐시가 갱신된다.
4. **실제 확인.** 점장 계정으로 시험 지시를 '예약'(다음 10분 단위 시각)으로 보내고, 받는 직원 계정에서 그 시각 전에는 안 보이고 1~2분 안에 보이는지 확인. 확인 후 시험 지시는 '예약 취소'.
5. 받는 직원 화면에 "업무지시를 불러오지 못했습니다"가 뜨고 브라우저 콘솔에 색인(index) 생성 링크가 나오면, 그 링크로 복합 색인(toUids · released · status)을 만든다. 만들어지는 데 몇 분 걸린다. 되돌리기 = Firestore 색인 화면에서 삭제.

## 되돌리기 순서

1. 콘솔 PR revert 병합 → 메뉴가 사라진다(10분 캐시).
2. GAS `removeWorkOrderTrigger()` 실행, `WorkOrderRelease.gs` 삭제.
3. 규칙에서 `workOrders` 블록 삭제 후 게시(또는 규칙 기록 복원). 블록이 없으면 맨 끝 '전부 차단' 규칙에 걸려 아무도 읽고 쓰지 못한다.
4. 이미 쓴 `workOrders` 문서는 남는다(삭제 기능 없음). 지워야 하면 Firestore 콘솔에서 직접 지운다.

## 알아 둘 점

- 예약 건은 `released == true` 가 되기 전에는 받는 사람이 서버에서 읽을 수 없다. 공개는 GAS(1분마다)와 점장 콘솔(열려 있을 때 1분마다)이 하며, 규칙이 서버 시각으로 예약 시각이 지났는지 다시 확인한다.
- GAS가 멈추고 점장 콘솔도 닫혀 있으면 예약 건이 공개되지 않는다. 점장 콘솔을 열면 "예약 시각이 3분 넘게 지났는데 공개되지 않은 업무지시" 경고가 뜨고, 그 콘솔이 바로 공개한다.
- 점장(admin)은 예약 건을 공개 전에도 모두 읽을 수 있다(다른 점장이 받는 사람이어도).
- 시험 기록: 규칙 에뮬레이터 56/56 통과(`rules-test.mjs`), 화면 에뮬레이터 종단 시험(점장 '지금 보내기' → 받는 사람에게만 보임, 예약 건이 70초 뒤 공개 예정 → 105초에 받는 사람 화면에 자동 표시·안내, 확인 → 완료 보고).
