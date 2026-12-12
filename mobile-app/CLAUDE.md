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
  constants/     # 앱 상수 (index.ts — MAPBOX_TOKEN, 브랜드 색 BRAND·BRAND_DARK·NAVY, 지도 색상)
  navigation/    # 하단 탭: History(HomeScreen) / Run(RunScreen) / Stats(CalendarScreen). 아이콘은 Ionicons
__tests__/       # Jest 테스트 (unit / services / components / sim — GPS 시뮬레이션) + 실제 도로 데이터 fixture
e2e/maestro/     # UI 자동화 테스트 흐름 (Maestro)
scripts/         # 기기 점검 스크립트 (GPS 재현, 색칠 정확도, 성능)
```

| 서비스 | 역할 |
|---|---|
| `overpassApi.ts` | Area 다각형 안의 도로를 Overpass에서 받아 옴. `isRunnableWay`가 인도·횡단보도·실내·사유지 길을 빼고(길은 중심선 하나로만 나타냄), `clipSegmentsToPolygon`이 경계선에서 정확히 자름. 결과는 캐시 폴더에 저장. 공개 서버 4곳에 동시에 묻고 3번까지 시도. **앱 이름을 밝히는 User-Agent 필수** (없으면 주 서버가 406으로 거부) |
| `matching.ts` | **어떤 길의 어느 부분이 칠해지는지.** 길을 10m 간격 표본으로 나누고 지나간 표본을 기록(`coverStep`). 실시간·전체 경로(`coverTrace`) 모두 같은 함수 |
| `gpsFilter.ts` | GPS 위치를 쓸지 판정(`judgeFix`)하고 추적 기준값(`DEFAULT_RULES`)을 모아 둠 |
| `runTracker.ts` | **추적 핵심 로직** (저장소·폰 API 없이 순수 함수): 위치 하나를 받아 거리·경로·칠한 부분을 갱신하고, 서 있는 시간(자동 일시정지)과 현재 페이스를 계산. 시뮬레이션과 테스트가 이 함수를 그대로 씀 |
| `runAnnouncer.ts` | 달리는 중 음성 안내의 문구 (1km/1마일마다, Area 이탈·복귀). 언제 말할지는 `bgTracking.ts`가 정함 |
| `placeSearch.ts` | Area를 그릴 때 장소 검색 (Mapbox Geocoding). 검색어와 지도 중심을 Mapbox로 보내고, 저장하지 않음 |
| `gpsLog.ts` | 달리기마다 폰이 준 모든 위치와 판정을 기록해 파일로 보관 (정확도 문제 조사용, 기록 상세에서 내보내기) |
| `areaStorage.ts` | Area 저장·수정·삭제, 색칠된 구간 갱신, 두 Area 병합(볼록 껍질로 합침). **`rebuildArea`가 Area의 도로나 경계를 바꾸는 유일한 방법**: 도로를 새로 받고, 저장된 달리기를 오래된 것부터 다시 맞춰 진행률을 다시 계산한다 |
| `storage.ts` | 러닝 기록 저장·수정·삭제 |
| `fileStore.ts` | JSON 파일 읽기/쓰기 헬퍼 (임시 파일에 쓰고 바꿔치기 → 쓰는 도중 앱이 죽어도 기존 파일 보존) |
| `bgTracking.ts` | `runTracker`를 폰에 연결: 위치 수신(두 경로), 상태 저장(AsyncStorage), 달리기 시계(전체 시간·달린 시간), 음성 안내 시점, 끊긴 달리기·저장 전 기록 복구 |
| `routeClassifier.ts` | 기록 요약 화면에서 경로를 새 길/다시 달린 길/Area 밖으로 분류 (격자로 근처 길만 비교 — 긴 달리기에서도 즉시) |
| `diagnostics.ts` | 오류 보고에 달리기의 진행 단계를 남기고(`note`), 조용히 잘못되는 일(달리기가 끊김)을 따로 보고(`report`). 위치·경로·이름은 절대 넣지 않는다 |
| `backup.ts` | 백업과 복원: 모든 기록·Area를 JSON 파일 하나로 만들어 공유하고(`exportBackup`), 고른 파일을 더함(`importBackup` — 같은 id는 건너뛰고 아무것도 지우지 않음, 기록이 더해진 Area는 `repaintArea`로 다시 계산). GPS 로그·도로 캐시는 넣지 않음. 백업 형식을 바꾸면 `BACKUP_VERSION`을 올리고 이전 버전도 읽을 것 |
| `badges.ts` | 뱃지: 저장된 달리기가 칠한 길이의 합(`paintedM`) 기준, 1·10·30·75·150·300km |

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
- **다운로드 사이트에 올리기**: preview 빌드가 끝나면 `npm run release:apk` (먼저 `-- --dry-run`으로 확인). EAS의 APK를 GitHub 릴리스 `roamer.apk`로 올리고 `landing-page/src/lib/release.ts`의 버전·크기·날짜를 고친다 → 그 파일을 커밋·푸시하면 Vercel이 사이트를 다시 배포한다. 사이트의 다운로드 링크(`releases/latest/download/roamer.apk`)는 항상 최신 릴리스를 가리킨다. **빌드 번호가 올라가야 한다**: 같은 번호로는 릴리스를 만들지 않는다(이미 설치한 폰이 업데이트로 보지 않음)

## 핵심 아키텍처 결정사항
- **정복 기준**: Area 도로 길이의 80% 이상 색칠 (`utils/stats.ts`의 `isConquered`)
- **색칠 방식** (`services/matching.ts`): 길을 10m 간격 표본점으로 나누고, 러너가 지나간 표본을 기록한다(`CoverageMap`: 길 id → 표본 번호 목록). **달린 만큼만 칠해지고 달리기끼리 누적된다.** 표본의 80%가 채워지면 그 길은 완성(`coloredSegmentIds`)이 되고, 그 전까지는 `Area.coverage`에 부분으로 남는다. 표본 번호는 Area의 중심 위도 기준 투영으로 정해지므로 **반드시 `streetsOfArea(area)`로 준비한 길을 쓸 것** (다른 기준 위도를 쓰면 번호가 어긋난다)
- **표본이 칠해지는 조건**: 허용 거리 이내(기본 20m, GPS 정확도가 나쁘면 25m까지, 4차로 이상 도로는 +6m)이고, 진행 방향이 길 방향과 50° 이내. 방향은 최근 25m 이동으로 판단해서 GPS 흔들림에 덜 민감하다 → 교차로에서 가로지른 길은 안 칠해진다. 15m 미만 조각은 방향을 보지 않는다
- **진행률**은 길이 기준(`utils/stats.ts` `areaProgress`): 완성된 길은 전체 길이, 부분만 달린 길은 달린 만큼. 화면 표시는 내림(`formatPercent`), 정복은 80%
- **GPS 걸러내기** (`services/gpsFilter.ts`): 정확도 35m 초과는 버림. 이동이 `max(5m, 정확도×1.5)`보다 작으면 보류(다음 위치에서 한 번에 셈) — GPS 흔들림이 거리로 쌓이는 것을 막는 핵심 규칙. 초속 12m 초과는 튐으로 보고 버리되 3번 이어지면 그 자리에서 다시 시작. 위치는 1초마다 받는다 (서 있을 때도 — 그게 "신호 대기"와 "신호 끊김"을 구분하는 증거다)
- **자동 일시정지** (`runTracker.ts`, 설정에서 끌 수 있음): 마지막으로 인정된 이동 이후 "사실상 제자리"인 위치가 일정 시간(6초 이상, 그리고 되돌아 나오는 데 걸릴 시간보다 길게) 이어지면 멈춘 것으로 보고, **멈춘 시점으로 거슬러 올라가** 그 시간을 달린 시간에서 뺀다. 다음에 이동이 인정될 때 실제로 서 있던 시간을 확정한다(이동에 필요한 시간은 평소 속도의 70%로 넉넉히 쳐 줘서, 잘못 의심한 경우에는 아무것도 빼지 않는다). 폰이 속도(도플러)를 알려 주면 보조 증거로 쓴다: 속도가 1m/s 이상이면 멈춘 게 아니고, 0에 가까우면 4초 만에 멈춤으로 보고 그동안 위치가 떠돌아도 거리에 더하지 않는다. 속도 0은 "모름"일 수도 있어서, 그 달리기에서 실제 속도가 한 번이라도 보고된 뒤에만 믿는다
- **달리기 시계**: `elapsedSeconds`는 화면에 보이는 시간(자동 일시정지가 켜져 있으면 서 있던 시간 제외), `totalSeconds`는 서 있던 시간 포함. 둘이 다를 때만 기록에 `totalSeconds`를 저장한다. 화면은 1초마다 추적기 상태를 읽어서 표시하고, 직접 세지 않는다
- **위치는 두 경로로 들어온다** (`bgTracking.ts`):
  - ① **직접 수신**(`startLiveWatch`, 1초마다) — 달리기를 실제로 따라가는 주 경로. 앱이 살아 있는 동안 화면이 꺼지고 절전에 들어가도 실시간으로 온다.
  - ② **위치 태스크**(expo-task-manager, **1분에 한 번, 그리고 100m 넘게 움직였을 때만**) — "Roamer is tracking your run" 알림을 띄우는 것이 주 목적이다. 그 알림(포그라운드 서비스)이 있어야 화면이 꺼진 뒤에도 위치를 받는다. 태스크가 받는 위치는 직접 수신이 끊겼을 때의 안전망이고, 직접 수신이 20초 넘게 조용하면 태스크가 다시 연결한다(`reviveLiveWatchIfQuiet`).
  - **태스크의 간격(`TASK_FIX_INTERVAL_MS`)을 줄이지 말 것.** 안드로이드는 태스크의 위치를 "작업(Job)" 하나에 담아 앱에 넘기는데, 작업이 미뤄지는 동안(절전, 작업 할당량 소진 — 안드로이드 16부터는 달리는 중에도 적용) 새 위치가 그 작업에 계속 덧붙는다. 1초 간격이면 20~40분 만에 약 500KB를 넘고, 그 크기의 작업은 앱에 전달할 수 없어서 안드로이드가 "응답 없음(ANR)"으로 앱을 닫는다. **2026-12 실제 사용자 충돌의 원인.** 기록: `docs/crash-report-2026-12-11.md`, 점검: `npm run check:job`
  - **거리 조건(`TASK_FIX_DISTANCE_M`, 100m)도 지우지 말 것.** 안드로이드가 달리는 도중 앱의 프로세스를 다시 시작하면 expo-location이 태스크 설정을 저장해 둔 곳에서 되읽는데, 이때 간격을 잃고(숫자가 `Integer`로 돌아오는데 `LocationOptions`는 `Long`만 받는다) 0.5초 간격으로 돌아간다 — 간격을 늘린 효과가 사라진다. 거리 조건은 이 과정을 거쳐도 남는다. 마지막으로 받은 위치에서의 직선거리라서, 사람들이 맴도는 곳의 폭보다 작아야 한다(400m 트랙의 폭이 약 175m). 200m로 했을 때 147m 길을 왕복하는 테스트에서 태스크가 한 번도 울리지 않았다 → 100~150m를 벗어나지 말 것
  - 같은 위치가 두 번 들어오므로 `processLocationUpdate`는 **위치 자체의 시각**으로 판단한다: 마지막으로 본 것보다 새롭지 않으면 버린다(저장소도 읽지 않는다). 처리 시각(`Date.now()`)으로 판단하는 코드를 넣지 말 것
- **화면이 꺼져 있는 동안 타이머는 돌지 않는다**: 안드로이드는 화면 밖에 있는 앱의 `setInterval`/`setTimeout`을 멈춘다(2026-12-11 에뮬레이터에서 확인). RunScreen의 1초 갱신은 그래서 화면이 보일 때만 돌고, 돌아오면 `AppState` 'active'에서 바로 한 번 따라잡는다. 추적은 타이머가 아니라 위치가 도착하는 것으로 움직이므로 영향이 없다. **추적 쪽(`bgTracking.ts`·`runTracker.ts`)에 타이머를 쓰지 말 것** — 화면이 꺼지면 멈춘다
- **앱 상태(`AppState`) 변화에 맞춰 위치 권한을 다시 묻지 말 것**: 권한을 묻는 호출(`requestForegroundPermissionsAsync`)은 이미 허용된 상태에서도 앱을 잠깐 뒤로 보냈다가 돌아오게 한다(background → active). 그 변화에 반응해 다시 물으면 끝없이 반복된다. 2026-12-11에 `useLocation`에서 실제로 겪었다 — 자동 테스트는 전부 통과했고, 에뮬레이터에서 앱을 새로 켜 보고서야 드러났다. 지금 `useLocation`은 처음 열 때와 "Retry"를 누를 때만 묻고, 앱으로 돌아왔을 때는 묻지 않고 확인만 한다(`lookAgain` → `getForegroundPermissionsAsync`)
- **끝낼 때 기다리게 하지 않는다**: "End Run" 뒤의 계산은 달린 거리와 상관없이 짧아야 한다(몇 초 멈추면 충돌처럼 보인다). `routeClassifier`는 격자로 근처 길만 비교한다. `__tests__/sim/longRun.test.ts`가 14km 달리기로 확인한다
- **두 시계**: 위치의 시각은 GPS 시계, 시작·일시정지·"지금"은 폰 시계다. 폰 시계가 틀어져 있으면 몇 분 차이 날 수 있어서, 둘의 차이를 재서(`lagMs`: 가장 빨리 도착한 위치의 "도착 − 측정") 비교할 때 보정한다. 시각이 터무니없이 미래인 위치 하나는 버린다
- **"항상 허용" 권한은 쓰지 않는다**: 달리기는 항상 앱 화면에서 시작하고, 그때 뜨는 추적 알림(포그라운드 서비스)이 "앱 사용 중에만" 권한으로 화면이 꺼진 뒤에도 위치를 받는다. `app.config.js`에 `ACCESS_BACKGROUND_LOCATION`을 다시 넣지 말 것 (스토어 심사가 훨씬 까다로워진다). 달리는 도중 앱이 완전히 꺼졌다 켜지면 알림 서비스가 죽어 있을 수 있어서 `ensureTrackingService()`로 다시 띄운다. 이 함수는 직접 수신도 **항상 새로** 연다: 화면 없이 다시 시작된 프로세스에서 열린 직접 수신은 있기만 하고 위치가 오지 않는다
- **음성 안내**는 위치를 처리하는 쪽(`bgTracking.ts`의 `announce`)에서 한다. 화면의 타이머는 화면이 꺼지면 멈추기 때문. 늦게 도착한 위치(20초 이상 지난 것)에 대해서는 말하지 않는다
- **중앙분리대가 있는 도로** (`matching.ts`의 "twins"): 지도에는 방향별로 일방통행 선이 두 개다. 이름이 같고 나란한(40m 이내) 일방통행 선끼리 표본을 짝지어 두고, 한쪽 표본이 칠해지면 짝도 칠한다. 그래서 `RoadSegment.oneway`가 필요하다 (예전에 받은 도로 데이터에는 없음 → "Update street data")
- **경로의 끊김**: 일시정지 후 재개하거나 150m 넘게 GPS가 끊기면 다음 점에 `gap: true`가 붙는다. 그 사이는 선을 긋지 않고 칠하지도 않는다(`splitAtGaps`). 거리는 끊김이 길어도 직선거리로 더한다(터널 등)
- **기준값을 바꿀 때**: `npm run test:sim`으로 색칠률·거리·시간 오차 표를 비교하고, 실제 폰 로그가 있으면 `npm run replay:gpslogs`로 확인. 조사 기록은 `docs/accuracy-review-2026-11-29.md`
- **거리 계산은 위치 기준**이다. 폰이 주는 속도로 계산한 값(`speedDistanceM`)도 기록만 하고 쓰지 않는다 — 시뮬레이션에서는 더 정확했지만 실제 폰에서 확인이 안 됨
- **달리기 복구**: RunScreen이 열릴 때 ① 달리기가 아직 등록돼 있으면 달리던 화면을 복원한다. 단, 방금까지 2분 넘게 위치가 하나도 기록되지 않았으면(폰이 앱을 닫았던 것) "Recording was interrupted"로 알리고 끝낼지 이어 갈지 묻는다. 이 공백은 **공백을 끝낸 위치가 처리될 때** 적어 둔다(`bgTracking.ts`의 `noteHeard` → `BgState.interruptedForS`). "지금 위치가 안 들어오고 있다"로 판단하면 안 된다: 앱을 다시 열면 위치가 곧바로 들어오기 시작해서, 화면이 확인할 때는 이미 늦다 ② 추적도 죽었으면 마지막 위치까지의 기록으로 요약 화면 ③ 저장 전 요약에서 꺼졌으면 그 요약을 복원. 두 경우 모두 Sentry에 보고한다(`services/diagnostics.ts` — 위치·경로는 보내지 않고 시간만)
- **달리기 종료 시 주의**: 종료를 시작하면 `mirrorTrackerRef`를 먼저 꺼서 화면 갱신을 멈춘다. 안 그러면 비워진 저장소를 읽어 거리가 0으로 덮어쓰인다
- **추적 상태**: 추적기의 상태는 메모리에 있고 AsyncStorage(`@roamer/bg_*` 키)에도 저장된다(앱이 꺼졌다 켜져도 이어 가기 위해). RunScreen은 화면이 보이는 동안 1초마다 `readBgState()`로 읽어 화면을 갱신한다.
- **사용자 데이터는 폰에만 있다** (서버 없음). 지키는 방법은 안드로이드 자동 백업(`allowBackup: true`, 구글 드라이브, 앱당 25MB, 보장 안 됨)과 설정의 백업/복원 파일. 로그인 + 클라우드 동기화는 베타 확대·스토어 출시 전에 검토하기로 함 (구글 로그인만으로는 데이터가 지켜지지 않고 서버 저장이 함께 필요)
- **기록 유실 방지**: 러닝 종료 시 먼저 pending run으로 저장 → 앱이 죽어도 다음 실행 때 복구
- **저장 위치**: 기록은 `<documents>/runs/<id>.json`, Area는 `<documents>/areas/<id>.json`. AsyncStorage는 안드로이드에서 항목당 2MB·전체 6MB 제한이 있어서 큰 데이터는 파일로 저장한다. 각 모듈은 메모리 캐시를 두고, 모든 쓰기는 그 모듈을 통해서만 한다.
- **Android Auto Backup** 켜져 있음 (`allowBackup: true`)
- **expo-linear-gradient 미사용**: APK 재빌드 필요 없는 rgba overlay로 대체

## 남아 있는 잔재 (정리 후보)
- `RunRecord.newStreets`, `newStreetSegments` — 피벗 전 필드. 새 기록에는 빈 값으로 저장됨
- 안 쓰는 패키지: `expo-linear-gradient`, `@react-navigation/stack`, `@expo/vector-icons` (지우면 다시 빌드해야 함)
- `app.config.js`의 `blockedPermissions`(사진·오디오 읽기 권한 제거)는 **다음 네이티브 빌드부터** 적용된다

## 테스트
- 코드를 고친 뒤 `npm run check` (타입 체크 + Jest 450개 + UI 테스트 파일 점검). 자세한 내용과 테스트 케이스 목록은 `TESTING.md`
- 누를 수 있는 요소에는 `testID`를 붙인다 (Maestro 흐름이 `testID`로 찾는다)
- 계산 로직은 `utils/`·`services/`에 순수 함수로 두고 `__tests__/unit/`에 테스트를 붙인다

## 코드 컨벤션
- 컴포넌트/스크린은 named export (`export function Foo()`)
- 스타일은 항상 `StyleSheet.create()` 사용
- 코드 주석·커밋 메시지는 영어, 사용자와의 대화는 한국어
- 새 파일 생성 시 커밋에 반드시 포함 (git add 누락 주의)
- 커밋 전 `git diff --stat HEAD`로 변경 파일 확인
- 변경 후 `npm run check`로 타입 체크와 테스트를 함께 돌린다
- 색은 온보딩·스플래시·아이콘과 같은 에메랄드(`#10B981`, 흰 배경 위 글자는 `#047857`)와 남색(`#0D1B2A`)을 쓴다 (`constants/index.ts`). 예전 초록 `#4CAF50`·검정 버튼 `#1A1A1A`를 새로 쓰지 말 것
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
- 이전에 만든 Area는 예전 지도 데이터를 갖고 있다. My Areas에서 Area를 길게 눌러 "Update street data"를 누르면 새 데이터로 바뀌고 진행률이 다시 계산된다
- 2026-11-29 (세 번째): 남은 개선점을 한꺼번에 처리 — 자동 일시정지, 현재 페이스, GPS 신호 표시, 1km 음성 안내, 카운트다운, 중앙분리대 도로, Area 도로 새로 받기·경계 수정·장소 검색, 지난 기록 공유, 확대되는 기록 지도, 달력 날짜 누르기, 뱃지(거리 기준), "항상 허용" 권한 제거. 화면을 끄고 절전에 들어가면 기록이 몇 분씩 늦게 처리되던 것도 고침. 앱은 Journey 탭으로 열림
- 온보딩은 설정의 "See the intro again"으로 다시 볼 수 있다 (`utils/introReplay.ts`, 앱 위에 겹쳐서 표시). 기록 상세 지도는 `components/RunMap.tsx` (도로·경로는 기기에 있는 데이터라 인터넷 없이도 그려짐)
- `.easignore`(저장소 루트)가 있으면 EAS는 `.gitignore`를 보지 않는다. **`.gitignore`에 무시할 것을 추가하면 `.easignore`에도 추가할 것** (특히 `.env`)
- Maestro UI 테스트는 작성만 했고 아직 실행해 보지 못함 (`TESTING.md` 참고)
- 다음 단계(베타 테스트 재개, 스토어 출시 등)는 아직 정하지 않음
- 2026-11-29 (네 번째): 탭 이름을 History · Run · Stats로, 색을 온보딩과 같은 에메랄드·남색으로 통일, Run 탭 카드에 현재 Area 진행률 표시
- 2026-12-11: 실제 사용자(갤럭시 S22+, 안드로이드 16)의 달리기 중 "응답 없음" 종료를 조사해 고침 — 위치 태스크의 간격을 1초 → 1분·100m로(원인), 요약 화면 계산 속도, 끊긴 달리기 안내, 앱으로 돌아올 때 권한을 다시 묻던 것, 복원된 달리기에서 지도가 확대되지 않던 것. 조사·재현·검증 기록은 `docs/crash-report-2026-12-11.md`. **짧은 테스트로는 안 드러나는 문제였다: 달리기 관련 변경은 에뮬레이터에서 앱을 새로 켜서 → 달리고 → 화면을 끈 채 30분 → 끝내기까지 확인할 것** (`TESTING.md`의 "긴 달리기" 절차). 자동 테스트 통과만으로는 부족하다
