# Roamer — Claude Code Project Brief

## 프로젝트 개요
영역 정복형 도시 탐험 러닝 앱. 지도에 다각형 **Area**를 그리면 그 안의 도로(OpenStreetMap)가 구간별로 나뉘고, 달린 만큼 길이 색칠된다. 도로 길이의 80% 이상을 칠하면 그 Area를 **정복**한다.

**North Star**: "How many streets have you discovered?"

> 2026-07-20 피벗: 그 전에는 랜덤 루프 루트를 생성해 주는 앱(RandomRun)이었다. 루트 생성·음성 내비·목적지 모드 코드는 2026-11-28에 모두 삭제했다.

## 기술 스택
- React Native 0.81 + Expo SDK 54 (Dev Client 빌드), TypeScript
- Mapbox (`@rnmapbox/maps`) — 지도 표시, Static Images API(기록 썸네일·공유 카드)
- Overpass API (OpenStreetMap) — Area 안의 도로 구간 가져오기
- expo-file-system — 러닝 기록·Area 저장 (파일 1개당 1건)
- AsyncStorage — 설정, 온보딩 여부, 백그라운드 추적 상태 등 작은 값
- expo-location + expo-task-manager — 백그라운드 GPS 추적
- expo-sensors (Magnetometer — 나침반), expo-speech (Area 이탈/복귀 음성 알림)
- react-native-view-shot + expo-sharing + expo-media-library — 공유 카드
- react-native-webview — 정복 축하·병합 로딩 애니메이션
- Sentry — 오류 수집
- EAS Build (클라우드 빌드)

## 디렉토리 구조
```
src/
  components/    # UI (MapDisplay, CreateAreaModal, MyAreasSheet, RunningScreen, RunSummaryScreen, ShareCardModal 등)
  screens/       # 탭 스크린 (HomeScreen, RunScreen, CalendarScreen) + OnboardingScreen
  services/      # 비즈니스 로직 (아래 표 참고)
  hooks/         # useLocation, useRunHistory, useSettings (설정은 모든 화면이 공유하는 저장소 하나)
  utils/         # 화면과 분리된 순수 계산 (geo, format, stats, staticMap) — 단위 테스트 대상
  types/         # TypeScript 타입 (index.ts — Area, RoadSegment, RunRecord 등)
  constants/     # 앱 상수 (index.ts — MAPBOX_TOKEN, 지도 색상)
  navigation/    # 하단 탭 네비게이터 (Home / Run / Calendar)
__tests__/       # Jest 테스트 (unit / services / components / sim — GPS 시뮬레이션) + 실제 도로 데이터 fixture
e2e/maestro/     # UI 자동화 테스트 흐름 (Maestro)
scripts/         # 기기 점검 스크립트 (GPS 재현, 색칠 정확도, 성능)
```

| 서비스 | 역할 |
|---|---|
| `overpassApi.ts` | Area 다각형 안의 도로를 Overpass에서 받아 옴. `isRunnableWay`가 인도·횡단보도·실내·사유지 길을 빼고(길은 중심선 하나로만 나타냄), `clipSegmentsToPolygon`이 경계선에서 정확히 자름. 결과는 캐시 폴더에 저장. 공개 서버 4곳에 동시에 묻고 3번까지 시도. **앱 이름을 밝히는 User-Agent 필수** (없으면 주 서버가 406으로 거부) |
| `matching.ts` | **어떤 길의 어느 부분이 칠해지는지.** 길을 10m 간격 표본으로 나누고 지나간 표본을 기록(`coverStep`). 실시간·전체 경로(`coverTrace`) 모두 같은 함수 |
| `gpsFilter.ts` | GPS 위치를 쓸지 판정(`judgeFix`)하고 추적 기준값(`DEFAULT_RULES`)을 모아 둠 |
| `runTracker.ts` | **추적 핵심 로직** (저장소·폰 API 없이 순수 함수): 위치 하나를 받아 거리·경로·칠한 부분을 갱신. 시뮬레이션과 테스트가 이 함수를 그대로 씀 |
| `gpsLog.ts` | 달리기마다 폰이 준 모든 위치와 판정을 기록해 파일로 보관 (정확도 문제 조사용, 기록 상세에서 내보내기) |
| `areaStorage.ts` | Area 저장·수정·삭제, 색칠된 구간 갱신, 두 Area 병합(볼록 껍질로 합침) |
| `storage.ts` | 러닝 기록 저장·수정·삭제 |
| `fileStore.ts` | JSON 파일 읽기/쓰기 헬퍼 (임시 파일에 쓰고 바꿔치기 → 쓰는 도중 앱이 죽어도 기존 파일 보존) |
| `bgTracking.ts` | `runTracker`를 폰에 연결: 백그라운드 위치 수신, 상태 저장(AsyncStorage), 일시정지 시간 계산, 끊긴 달리기·저장 전 기록 복구 |
| `routeClassifier.ts` | 기록 요약 화면에서 경로를 새 길/다시 달린 길/Area 밖으로 분류 |
| `badges.ts` | 누적 색칠 구간 수 기준 뱃지 |

## 보안 규칙 (절대 어기지 말 것)
- **토큰을 코드나 git에 절대 커밋하지 않는다**
- `EXPO_PUBLIC_MAPBOX_TOKEN` (pk.) → `.env` 파일에만 보관
- `RNMAPBOX_MAPS_DOWNLOAD_TOKEN` (sk.) → `.env` 파일에만 보관
- EAS 빌드용 env variable → `npx eas-cli env:create`로만 등록 (eas.json에 값 직접 작성 금지)
- `.env`는 `.gitignore`에 있음 — 커밋 대상 아님

## 앱 실행 방법 (개발 환경)
```powershell
# 1. Metro 서버 시작 (별도 터미널)
npx expo start --dev-client

# 2. ADB 연결 (폰 USB 연결 후)
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" devices
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" reverse tcp:8081 tcp:8081

# 3. 앱 실행 (deep link)
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" -s R3CX906K9ZL shell am start -a android.intent.action.VIEW -d "exp+roamer://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8081" com.roamer.app
```
- 같은 와이파이면 USB 없이 Dev Client 첫 화면에서 PC의 Metro 서버를 고를 수 있다.
- 개발 빌드(Dev Client)는 JS를 Metro에서 받아오므로, 네이티브 패키지를 추가/삭제하지 않는 한 다시 빌드할 필요 없다.

## EAS 클라우드 빌드
```powershell
npx eas-cli build --platform android --profile development --non-interactive   # 개발용 (Dev Client)
npx eas-cli build --platform android --profile preview --non-interactive       # 독립 실행 APK (테스터 배포용)
```
- Expo 계정: gnsqud24, EAS 프로젝트: `@gnsqud24/roamer`, 패키지: `com.roamer.app`
- 환경 변수(Mapbox 토큰, Sentry DSN)는 EAS의 **preview 환경에만** 등록돼 있다. production 빌드 전에 production에도 등록해야 한다. development 빌드는 로컬 `.env`를 쓴다.
- Windows 경로 제한(260자) 문제로 로컬 빌드 불가 → EAS 빌드만 사용

## 핵심 아키텍처 결정사항
- **정복 기준**: Area 도로 길이의 80% 이상 색칠 (`utils/stats.ts`의 `isConquered`)
- **색칠 방식** (`services/matching.ts`): 길을 10m 간격 표본점으로 나누고, 러너가 지나간 표본을 기록한다(`CoverageMap`: 길 id → 표본 번호 목록). **달린 만큼만 칠해지고 달리기끼리 누적된다.** 표본의 80%가 채워지면 그 길은 완성(`coloredSegmentIds`)이 되고, 그 전까지는 `Area.coverage`에 부분으로 남는다. 표본 번호는 Area의 중심 위도 기준 투영으로 정해지므로 **반드시 `streetsOfArea(area)`로 준비한 길을 쓸 것** (다른 기준 위도를 쓰면 번호가 어긋난다)
- **표본이 칠해지는 조건**: 허용 거리 이내(기본 20m, GPS 정확도가 나쁘면 25m까지, 4차로 이상 도로는 +6m)이고, 진행 방향이 길 방향과 50° 이내. 방향은 최근 25m 이동으로 판단해서 GPS 흔들림에 덜 민감하다 → 교차로에서 가로지른 길은 안 칠해진다. 15m 미만 조각은 방향을 보지 않는다
- **진행률**은 길이 기준(`utils/stats.ts` `areaProgress`): 완성된 길은 전체 길이, 부분만 달린 길은 달린 만큼. 화면 표시는 내림(`formatPercent`), 정복은 80%
- **GPS 걸러내기** (`services/gpsFilter.ts`): 정확도 35m 초과는 버림. 이동이 `max(5m, 정확도×1.5)`보다 작으면 보류(다음 위치에서 한 번에 셈) — GPS 흔들림이 거리로 쌓이는 것을 막는 핵심 규칙. 초속 12m 초과는 튐으로 보고 버리되 3번 이어지면 그 자리에서 다시 시작. 위치는 1초·3m마다 받는다
- **경로의 끊김**: 일시정지 후 재개하거나 150m 넘게 GPS가 끊기면 다음 점에 `gap: true`가 붙는다. 그 사이는 선을 긋지 않고 칠하지도 않는다(`splitAtGaps`). 거리는 끊김이 길어도 직선거리로 더한다(터널 등)
- **기준값을 바꿀 때**: `npm run test:sim`으로 색칠률·거리 오차 표를 비교하고, 실제 폰 로그가 있으면 `npm run replay:gpslogs`로 확인. 조사 기록은 `docs/accuracy-review-2026-11-29.md`
- **거리 계산은 위치 기준**이다. 폰이 주는 속도로 계산한 값(`speedDistanceM`)도 기록만 하고 쓰지 않는다 — 시뮬레이션에서는 더 정확했지만 실제 폰에서 확인이 안 됨
- **달리기 복구**: RunScreen이 열릴 때 ① 추적이 아직 살아 있으면 달리던 화면을 그대로 복원 ② 추적도 죽었으면 마지막 위치까지의 기록으로 요약 화면 ③ 저장 전 요약에서 꺼졌으면 그 요약을 복원
- **달리기 종료 시 주의**: 종료를 시작하면 `mirrorTrackerRef`를 먼저 꺼서 2초 폴링을 멈춘다. 안 그러면 비워진 저장소를 읽어 거리가 0으로 덮어쓰인다
- **백그라운드 추적**: 백그라운드 태스크는 별도 JS 환경에서 돌기 때문에 상태를 AsyncStorage(`@roamer/bg_*` 키)로 주고받는다. RunScreen은 2초마다 그 값을 읽어 화면을 갱신한다.
- **기록 유실 방지**: 러닝 종료 시 먼저 pending run으로 저장 → 앱이 죽어도 다음 실행 때 복구
- **저장 위치**: 기록은 `<documents>/runs/<id>.json`, Area는 `<documents>/areas/<id>.json`. AsyncStorage는 안드로이드에서 항목당 2MB·전체 6MB 제한이 있어서 큰 데이터는 파일로 저장한다. 각 모듈은 메모리 캐시를 두고, 모든 쓰기는 그 모듈을 통해서만 한다.
- **Android Auto Backup** 켜져 있음 (`allowBackup: true`)
- **expo-linear-gradient 미사용**: APK 재빌드 필요 없는 rgba overlay로 대체

## 남아 있는 잔재 (정리 후보)
- `RunRecord.newStreets`, `newStreetSegments` — 피벗 전 필드. 새 기록에는 빈 값으로 저장됨
- 안 쓰는 패키지: `expo-linear-gradient`, `@react-navigation/stack`, `@expo/vector-icons` (지우면 다시 빌드해야 함)
- `app.config.js`의 `blockedPermissions`(사진·오디오 읽기 권한 제거)는 **다음 네이티브 빌드부터** 적용된다

## 테스트
- 코드를 고친 뒤 `npm run check` (타입 체크 + Jest 250여 개 + UI 테스트 파일 점검). 자세한 내용과 테스트 케이스 목록은 `TESTING.md`
- 누를 수 있는 요소에는 `testID`를 붙인다 (Maestro 흐름이 `testID`로 찾는다)
- 계산 로직은 `utils/`·`services/`에 순수 함수로 두고 `__tests__/unit/`에 테스트를 붙인다

## 코드 컨벤션
- 컴포넌트/스크린은 named export (`export function Foo()`)
- 스타일은 항상 `StyleSheet.create()` 사용
- 코드 주석·커밋 메시지는 영어, 사용자와의 대화는 한국어
- 새 파일 생성 시 커밋에 반드시 포함 (git add 누락 주의)
- 커밋 전 `git diff --stat HEAD`로 변경 파일 확인
- 변경 후 `npm run check`로 타입 체크와 테스트를 함께 돌린다
- 거리·시간·페이스 표시는 `utils/format.ts`만 쓴다 (화면마다 따로 만들면 단위 설정이 어긋난다)

## 하지 말 것
- `eas.json`에 토큰 값 직접 작성
- `expo-linear-gradient` 추가 (native rebuild 필요)
- 소셜 기능(피드, 팔로우, 채팅, 리더보드) 구현 — 현재 단계에서 의도적으로 제외
- 커밋 시 `git add -A` 또는 `git add .` 사용 (민감 파일 포함 위험)

## 현재 상태 (2026-11-29)
- 이름을 RandomRun → Roamer로 변경 완료 (패키지가 바뀌어 기존 베타 테스터는 새로 설치해야 하고, 기존 기록은 옮기지 않음)
- 파일 저장 방식은 에뮬레이터에서 확인함 (재시작·콜드 부팅 후에도 기록 유지). 실제 폰 테스트는 아직
- 2026-11-29: 사용자 관점 점검 후 색칠 규칙·GPS 걸러내기·달리기 복구·권한 흐름·단위 설정 등을 고치고 테스트를 추가함. 점검 결과와 남은 개선점은 저장소 루트의 `docs/ux-review-2026-11-29.md`
- 2026-11-29 (이어서): 거리·시간·색칠 정확도를 조사해 지도 데이터(인도 등 제외), 색칠 방식(달린 만큼 + 누적), 거리 계산을 고침. 조사 기록과 남은 한계는 `docs/accuracy-review-2026-11-29.md`. **실제 폰 검증은 아직** — GPS 로그를 받아 재생해 보는 것이 다음 단계
- 이전에 만든 Area는 예전 지도 데이터(인도 포함)를 갖고 있어서 다시 만들어야 새 데이터가 적용됨
- Maestro UI 테스트는 작성만 했고 아직 실행해 보지 못함 (`TESTING.md` 참고)
- 다음 단계(베타 테스트 재개, 스토어 출시 등)는 아직 정하지 않음
