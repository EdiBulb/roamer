import { Alert, AppState, Animated, Image, Linking, Modal, PanResponder, PermissionsAndroid, Platform, ActivityIndicator, Pressable, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import AsyncStorageLib from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';

import { useLocation } from '../hooks/useLocation';
import { MapDisplay, FollowMode } from '../components/MapDisplay';
import { RunningScreen } from '../components/RunningScreen';
import { RunSummaryScreen } from '../components/RunSummaryScreen';
import { Area, Coordinate, CoverageMap, TracePoint } from '../types';
import { useSettings } from '../hooks/useSettings';
import { useRunHistory } from '../hooks/useRunHistory';
import { CreateAreaModal } from '../components/CreateAreaModal';
import { MyAreasSheet } from '../components/MyAreasSheet';
import { loadAreas, mergeAreas } from '../services/areaStorage';
import { isPointInPolygon } from '../utils/geo';
import { areaProgress, formatPercent, planRunPaint } from '../utils/stats';
import { formatStreetLength } from '../utils/format';
import { GpsSignal } from '../services/gpsFilter';
import {
  BgState,
  RunOptions,
  setRunOptions,
  startBackgroundTracking,
  ensureTrackingService,
  pauseBackgroundTracking,
  resumeBackgroundTracking,
  stopBackgroundTracking,
  readBgState,
  clearBgState,
  getUnfinishedRun,
  savePendingRun,
  loadPendingRun,
  clearPendingRun,
  acknowledgeInterruption,
} from '../services/bgTracking';
import { discardGpsLog } from '../services/gpsLog';
import { note, report } from '../services/diagnostics';
import { restoreFromBackup } from '../components/restoreFlow';

const COLLAPSED_VISIBLE = 90;
const CARD_COLLAPSED_VISIBLE = 80;

const BATTERY_OPT_KEY = '@roamer/battery_opt_shown';
// The map display switches (hide my location, hide labels, show area names).
const MAP_DISPLAY_KEY = '@roamer/map_display';
const COUNTDOWN_FROM = 3;

function calcBearing(a: Coordinate, b: Coordinate): number {
  const lat1 = (a.latitude * Math.PI) / 180;
  const lat2 = (b.latitude * Math.PI) / 180;
  const dLon = ((b.longitude - a.longitude) * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

// An alert that waits for the answer: resolves with the label of the button pressed,
// or '' if it was dismissed without choosing.
function ask(title: string, message: string, buttons: string[]): Promise<string> {
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      buttons.map((text) => ({ text, onPress: () => resolve(text) })),
      { cancelable: true, onDismiss: () => resolve('') },
    );
  });
}

export function RunScreen() {
  const insets = useSafeAreaInsets();
  const { settings } = useSettings();
  const { history, refresh: refreshHistory } = useRunHistory();

  // ── Area state ──
  const [areas, setAreas] = useState<Area[]>([]);
  const [activeArea, setActiveArea] = useState<Area | null>(null);
  // The past routes drawn on the map. Kept from one render to the next: a new list every
  // render made the map rebuild every past route each time anything on the screen changed.
  const activeAreaIdForRoutes = activeArea?.id ?? null;
  const historyRoutes = useMemo(
    () => history
      .filter((r) => r.routeCoordinates?.length >= 2 && (!activeAreaIdForRoutes || r.areaId === activeAreaIdForRoutes))
      .map((r) => r.routeCoordinates),
    [history, activeAreaIdForRoutes],
  );
  const [showCreateArea, setShowCreateArea] = useState(false);
  // The area whose outline is being redrawn (the create-area modal doubles as the editor).
  const [boundaryEditArea, setBoundaryEditArea] = useState<Area | null>(null);
  const [showMyAreas, setShowMyAreas] = useState(false);
  const activeAreaIdRef = useRef<string | null>(null);

  function selectArea(area: Area) {
    setActiveArea(area);
    activeAreaIdRef.current = area.id;
  }

  useFocusEffect(useCallback(() => {
    refreshHistory();
    loadAreas().then((loaded) => {
      setAreas(loaded);
      if (loaded.length === 0) { setActiveArea(null); return; }
      const preferred = activeAreaIdRef.current
        ? loaded.find((a) => a.id === activeAreaIdRef.current) ?? loaded[0]
        : loaded[0];
      setActiveArea(preferred);
      activeAreaIdRef.current = preferred.id;
    });
  }, []));

  // How the tracker treats a run. The tracker keeps its own copy, because it may be running
  // with the screen off; that copy is brought up to date if the settings change mid-run.
  const runOptions: RunOptions = { autoPause: settings.autoPause, voice: settings.voiceEnabled, units: settings.units };

  const {
    location, accuracy: locationAccuracy, clockLagMs: locationClockLagMs, isLive: locationIsLive,
    loading: locationLoading, error: locationError, permissionDenied, approximateOnly, retry: retryLocation,
  } = useLocation();

  // ── Privacy state ──
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);
  const [privacyHideLocation, setPrivacyHideLocation] = useState(false);
  const [privacyHideLabels, setPrivacyHideLabels] = useState(false);
  const [privacyShowAreaBadges, setPrivacyShowAreaBadges] = useState(false);
  // The switches are remembered between launches.
  const privacyLoadedRef = useRef(false);
  useEffect(() => {
    AsyncStorageLib.getItem(MAP_DISPLAY_KEY)
      .then((raw) => {
        if (!raw) return;
        const saved = JSON.parse(raw);
        setPrivacyHideLocation(!!saved.hideLocation);
        setPrivacyHideLabels(!!saved.hideLabels);
        setPrivacyShowAreaBadges(!!saved.showAreaNames);
      })
      .catch(() => {})
      .finally(() => { privacyLoadedRef.current = true; });
  }, []);
  useEffect(() => {
    if (!privacyLoadedRef.current) return;
    AsyncStorageLib.setItem(MAP_DISPLAY_KEY, JSON.stringify({
      hideLocation: privacyHideLocation, hideLabels: privacyHideLabels, showAreaNames: privacyShowAreaBadges,
    })).catch(() => {});
  }, [privacyHideLocation, privacyHideLabels, privacyShowAreaBadges]);

  // ── Run state ──
  const [isRunning, setIsRunning] = useState(false);
  const [isFinished, setIsFinished] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [starting, setStarting] = useState(false);
  // 3, 2, 1 before the clock starts; null when no countdown is showing.
  const [countdown, setCountdown] = useState<number | null>(null);
  const endCountdownRef = useRef<((go: boolean) => void) | null>(null);
  // Live readings from the tracker, for the running screen.
  const [isStill, setIsStill] = useState(false);
  const [currentSpeedMps, setCurrentSpeedMps] = useState<number | null>(null);
  const [gps, setGps] = useState<GpsSignal>('good');
  const [followMode, setFollowMode] = useState<FollowMode>('follow');
  // Explains, on the summary screen, why a run is being shown that the user did not just finish.
  const [summaryNotice, setSummaryNotice] = useState<string | null>(null);

  const [coveredKm, setCoveredKm] = useState(0);
  const [gpsTrace, setGpsTrace] = useState<TracePoint[]>([]);
  // Streets the run has completed, and everything it has covered, as last read from the tracker.
  const [liveColoredIds, setLiveColoredIds] = useState<Set<string>>(new Set());
  const [liveCoverage, setLiveCoverage] = useState<CoverageMap>({});
  // The route so far, for the line on the map while running.
  const [liveTrace, setLiveTrace] = useState<TracePoint[]>([]);
  // Lets the poll skip handing the map new data when nothing has changed since the last read.
  const lastSeenRef = useRef({ points: -1, samples: -1, streets: -1 });
  const activeAreaRef = useRef<Area | null>(null);
  useEffect(() => { activeAreaRef.current = activeArea; }, [activeArea]);

  // True only while the screen should mirror the tracker's state. It is switched off the moment
  // a run starts finishing: a poll already in flight would otherwise read the cleared storage
  // and overwrite the finished run's distance with 0.
  const mirrorTrackerRef = useRef(false);

  // ── Slide-up panel animation ──
  const panelNaturalHeightRef = useRef(0);
  const slideY = useRef(new Animated.Value(0)).current;
  const slideStartRef = useRef(0);
  const cardNaturalHeightRef = useRef(0);
  const cardSlideY = useRef(new Animated.Value(0)).current;
  const cardSlideStartRef = useRef(0);

  const cardPanResponder = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, { dy }) => Math.abs(dy) > 5,
    onPanResponderGrant: () => {
      cardSlideY.stopAnimation();
      cardSlideStartRef.current = (cardSlideY as any)._value;
    },
    onPanResponderMove: (_, { dy }) => {
      const maxSlide = Math.max(0, cardNaturalHeightRef.current - CARD_COLLAPSED_VISIBLE);
      cardSlideY.setValue(Math.max(0, Math.min(maxSlide, cardSlideStartRef.current + dy)));
    },
    onPanResponderRelease: (_, { dy, vy }) => {
      const maxSlide = Math.max(0, cardNaturalHeightRef.current - CARD_COLLAPSED_VISIBLE);
      const currentVal = cardSlideStartRef.current + dy;
      const collapsed = Math.abs(vy) > 0.3 ? vy > 0 : currentVal > maxSlide / 2;
      Animated.spring(cardSlideY, {
        toValue: collapsed ? maxSlide : 0,
        useNativeDriver: false,
        bounciness: 4,
        speed: 14,
      }).start();
    },
  })).current;

  const panResponder = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, { dy }) => Math.abs(dy) > 5,
    onPanResponderGrant: () => {
      slideY.stopAnimation();
      slideStartRef.current = (slideY as any)._value;
    },
    onPanResponderMove: (_, { dy }) => {
      const maxSlide = Math.max(0, panelNaturalHeightRef.current - COLLAPSED_VISIBLE);
      slideY.setValue(Math.max(0, Math.min(maxSlide, slideStartRef.current + dy)));
    },
    onPanResponderRelease: (_, { dy, vy }) => {
      const maxSlide = Math.max(0, panelNaturalHeightRef.current - COLLAPSED_VISIBLE);
      const currentVal = slideStartRef.current + dy;
      const collapsed = Math.abs(vy) > 0.3 ? vy > 0 : currentVal > maxSlide / 2;
      Animated.spring(slideY, {
        toValue: collapsed ? maxSlide : 0,
        useNativeDriver: false,
        bounciness: 4,
        speed: 14,
      }).start();
    },
  })).current;

  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  // Still no position after a while: say what usually helps instead of spinning forever.
  const [slowGps, setSlowGps] = useState(false);
  const waitingForFirstFix = locationLoading && !location;
  useEffect(() => {
    if (!waitingForFirstFix) { setSlowGps(false); return; }
    const timer = setTimeout(() => setSlowGps(true), 15_000);
    return () => clearTimeout(timer);
  }, [waitingForFirstFix]);
  // Start to finish with standing still included (elapsedSeconds leaves that out under auto-pause).
  const [totalSeconds, setTotalSeconds] = useState(0);

  const [simulatedLocation, setSimulatedLocation] = useState<Coordinate | null>(null);
  const [bearing, setBearing] = useState(0);

  // Keep the tracker's copy of the run options in step with the settings.
  useEffect(() => {
    if (isRunning) setRunOptions({ autoPause: settings.autoPause, voice: settings.voiceEnabled, units: settings.units });
  }, [isRunning, settings.autoPause, settings.voiceEnabled, settings.units]);

  // ── Bring the screen up to date with the tracker ──
  // The tracker handles GPS fixes outside React (it has to keep going with the screen off),
  // so the screen reads its state rather than being told. The clock comes from there too: it
  // is worked out from the run's start time, not by counting ticks — a counter that falls
  // behind would show less time than the summary does at the end.
  const syncFromTracker = useCallback(async () => {
    if (!mirrorTrackerRef.current) return;
    const state = await readBgState();
    if (!mirrorTrackerRef.current) return;
    const trace = state.gpsTrace;
    if (trace.length > 0) {
      setSimulatedLocation(trace[trace.length - 1]);
    }
    if (trace.length >= 2) {
      setBearing(calcBearing(trace[trace.length - 2], trace[trace.length - 1]));
    }
    setCoveredKm(state.coveredKm);
    setElapsedSeconds(state.elapsedSeconds);
    setIsStill(state.isStill);
    setCurrentSpeedMps(state.currentSpeedMps);
    setGps(state.gps);

    let samples = 0;
    for (const id in state.coverage) samples += state.coverage[id].length;
    const seen = lastSeenRef.current;
    if (trace.length !== seen.points) setLiveTrace(trace);
    if (samples !== seen.samples) setLiveCoverage(state.coverage);
    if (state.coloredIds.size !== seen.streets) setLiveColoredIds(state.coloredIds);
    lastSeenRef.current = { points: trace.length, samples, streets: state.coloredIds.size };
  }, []);

  // Once a second while the run is on screen. (Android stops an app's timers while it is off
  // screen, so nothing is read or drawn then.) When the runner comes back the screen catches
  // up at once instead of at the next tick.
  useEffect(() => {
    if (!isRunning) return;
    const poll = setInterval(syncFromTracker, 1000);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') syncFromTracker();
    });
    return () => {
      clearInterval(poll);
      sub.remove();
    };
  }, [isRunning, syncFromTracker]);

  async function handleStartRun() {
    if (starting) return;
    if (approximateOnly) {
      const choice = await ask(
        'Turn on precise location',
        "Roamer only has your approximate location, which can be hundreds of metres off — it can't tell which streets you run. In Settings → Permissions → Location, turn on \"Use precise location\".",
        ['Not now', 'Open Settings'],
      );
      if (choice === 'Open Settings') Linking.openSettings();
      return;
    }
    // Without a first GPS fix there is nothing to anchor the run to.
    if (!location) {
      if (permissionDenied) {
        const choice = await ask(
          'Location is off for Roamer',
          'Roamer needs your location to track a run. Turn it on in Settings → Permissions → Location.',
          ['Not now', 'Open Settings'],
        );
        if (choice === 'Open Settings') Linking.openSettings();
      } else {
        Alert.alert('Still finding you', "We don't have your location yet. Wait a moment and try again.");
      }
      return;
    }
    // The map may be showing the phone's remembered last position, which can be minutes old
    // and far from here. A run has to start from where the runner actually is.
    if (!locationIsLive) {
      Alert.alert('Still finding you', 'Waiting for GPS to lock on to where you are. Try again in a few seconds.');
      return;
    }

    setStarting(true);
    try {
      // Everything that needs a decision is asked before the clock starts, not on top of a running run.

      // Android 13+: the tracking notification can only be shown with this permission.
      if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
        try {
          await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
        } catch {}
      }

      // "Allow all the time" is not asked for: a run is started from this screen, and the
      // tracking notification it starts keeps location coming with the screen off under the
      // ordinary "While using the app" permission.

      // Shown once: some phones stop background apps unless battery use is unrestricted.
      if (!(await AsyncStorageLib.getItem(BATTERY_OPT_KEY))) {
        await AsyncStorageLib.setItem(BATTERY_OPT_KEY, 'true');
        const choice = await ask(
          'For best tracking',
          "If a run ever stops recording while your screen is off, set Roamer's battery use to Unrestricted in the app's settings.",
          ['Open Settings', 'Got it'],
        );
        if (choice === 'Open Settings') {
          Linking.openSettings();
          return; // let the user come back and press Start again
        }
      }

      if (!(await runCountdown())) return;
      await startRunCore();
    } finally {
      setStarting(false);
    }
  }

  // Shows 3, 2, 1. Resolves true when it runs out (or is tapped to skip), false if cancelled.
  function runCountdown(): Promise<boolean> {
    return new Promise((resolve) => {
      let left = COUNTDOWN_FROM;
      setCountdown(left);
      const end = (go: boolean) => {
        clearInterval(timer);
        endCountdownRef.current = null;
        setCountdown(null);
        resolve(go);
      };
      const timer = setInterval(() => {
        left -= 1;
        if (left <= 0) end(true);
        else setCountdown(left);
      }, 1000);
      endCountdownRef.current = end;
    });
  }

  async function startRunCore() {
    const startCoord = location;
    const area = activeAreaRef.current;
    if (!startCoord) return;

    setCoveredKm(0);
    setElapsedSeconds(0);
    setTotalSeconds(0);
    setIsStill(false);
    setCurrentSpeedMps(null);
    setGps('good');
    setSimulatedLocation(startCoord);
    setIsPaused(false);
    slideY.setValue(0);
    setFollowMode('follow');
    cardSlideY.setValue(0);
    setGpsTrace([]);
    setLiveColoredIds(new Set());
    setLiveCoverage({});
    setLiveTrace([]);
    lastSeenRef.current = { points: -1, samples: -1, streets: -1 };

    // Tracking must start even without an Area — otherwise no GPS trace is recorded
    // and the finished run has nothing to show or save.
    // The position on screen is offered as the start of the route; the tracker only takes it
    // if the phone is confident about it, and otherwise starts at its own first good fix.
    await startBackgroundTracking(area, { coord: startCoord, accuracyM: locationAccuracy, clockLagMs: locationClockLagMs }, runOptions);

    mirrorTrackerRef.current = true;
    setIsRunning(true);
    note('run started', { withArea: !!area });
  }

  async function handlePause() {
    setIsPaused(true);
    await pauseBackgroundTracking();
  }

  async function handleResume() {
    setIsPaused(false);
    await resumeBackgroundTracking();
  }

  // Moves a run from "being tracked" to the summary screen. The finished run is written to
  // storage first, so it survives the app being closed before the user taps Save.
  async function showSummary(state: BgState, areaId: string | null, notice: string | null) {
    mirrorTrackerRef.current = false;
    // Nothing to show: no usable position at all, or the runner never got anywhere (started by
    // mistake, or GPS never settled). A summary of 0.00 km with a Save button only invites saving junk.
    const wentNowhere = state.coveredKm < 0.02;
    if (state.gpsTrace.length === 0 || wentNowhere) {
      // The phone never produced a position good enough to use.
      await clearBgState();
      await discardGpsLog();
      setIsRunning(false);
      setIsPaused(false);
      Alert.alert(
        'Nothing was recorded',
        state.gpsTrace.length === 0
          ? "GPS didn't get a usable position during this run, so there is nothing to save."
          : "You didn't move far enough for a run to be saved.",
      );
      return;
    }
    setGpsTrace(state.gpsTrace);
    setCoveredKm(state.coveredKm);
    setElapsedSeconds(state.elapsedSeconds);
    setTotalSeconds(state.totalSeconds);
    setLiveColoredIds(state.coloredIds);
    setLiveCoverage(state.coverage);
    await savePendingRun({
      gpsTrace: state.gpsTrace,
      coveredKm: state.coveredKm,
      elapsedSeconds: state.elapsedSeconds,
      totalSeconds: state.totalSeconds,
      coloredIds: [...state.coloredIds],
      coverage: state.coverage,
      areaId,
    });
    await clearBgState();
    setSummaryNotice(notice);
    setIsRunning(false);
    setIsPaused(false);
    setIsFinished(true);
  }

  async function handleFinishRun() {
    mirrorTrackerRef.current = false;
    note('run finishing');
    await stopBackgroundTracking();
    // Read final state from AsyncStorage before clearing it
    const state = await readBgState();
    await showSummary(state, activeAreaRef.current?.id ?? null, null);
  }

  // Makes the given area the active one (used when a run is brought back after a restart).
  async function restoreArea(areaId: string | null) {
    if (!areaId) return;
    const loaded = await loadAreas();
    const area = loaded.find((a) => a.id === areaId);
    if (!area) return;
    activeAreaIdRef.current = area.id;
    activeAreaRef.current = area;
    setAreas(loaded);
    setActiveArea(area);
  }

  // On opening the screen: pick up a run that was cut off when the app was closed.
  useEffect(() => {
    (async () => {
      // 1. A run that was still being tracked.
      const unfinished = await getUnfinishedRun();
      if (unfinished) {
        await restoreArea(unfinished.areaId);
        if (unfinished.trackingAlive) {
          // The run is still registered with Android. Usually the app was only out of sight
          // and nothing was missed; but if Android closed the app itself, nothing was recorded
          // from then until now. The tracker tells the two apart (see interruptedForS).
          const state = await readBgState();
          const silentMinutes = Math.round(state.interruptedForS / 60);
          if (state.interruptedForS > 0) {
            report('Run interrupted: the app was closed while recording', {
              minutesNotRecorded: silentMinutes,
              minutesRecorded: Math.round(state.totalSeconds / 60) - silentMinutes,
            });
            const choice = await ask(
              'Recording was interrupted',
              `Your phone closed Roamer about ${silentMinutes} minute${silentMinutes !== 1 ? 's' : ''} ago, so the run since then was not recorded. If this keeps happening, set Roamer's battery use to Unrestricted in the app's settings.`,
              ['Finish run', 'Keep recording'],
            );
            if (choice !== 'Keep recording') {
              await stopBackgroundTracking();
              const recorded = await readBgState({ untilLastFix: true });
              await showSummary(recorded, unfinished.areaId, 'This run was cut short when your phone closed the app. This is what was recorded up to then.');
              return;
            }
            await acknowledgeInterruption();
          }
          note('run restored: still recording', { silentSeconds: state.lastFixAgoS ?? -1 });
          ensureTrackingService();
          if (state.gpsTrace.length > 0) setSimulatedLocation(state.gpsTrace[state.gpsTrace.length - 1]);
          setCoveredKm(state.coveredKm);
          setElapsedSeconds(state.elapsedSeconds);
          setLiveColoredIds(state.coloredIds);
          setLiveCoverage(state.coverage);
          setLiveTrace(state.gpsTrace);
          setIsPaused(state.isPaused);
          setIsStill(state.isStill);
          setGps(state.gps);
          mirrorTrackerRef.current = true;
          setIsRunning(true);
        } else {
          // Tracking stopped along with the app — all that can be done is keep what was recorded.
          report('Run cut short: tracking had stopped when the app was reopened');
          await stopBackgroundTracking();
          const state = await readBgState({ untilLastFix: true });
          await showSummary(state, unfinished.areaId, 'This run was cut short when the app closed. This is what was recorded up to then.');
        }
        return;
      }

      // 2. A finished run that was never saved (app closed on the summary screen).
      const pending = await loadPendingRun();
      if (!pending || pending.gpsTrace.length === 0) return;
      await restoreArea(pending.areaId);
      setGpsTrace(pending.gpsTrace);
      setCoveredKm(pending.coveredKm);
      setElapsedSeconds(pending.elapsedSeconds);
      setTotalSeconds(pending.totalSeconds ?? pending.elapsedSeconds);
      setLiveColoredIds(new Set(pending.coloredIds));
      setLiveCoverage(pending.coverage ?? {});
      setSummaryNotice("This run wasn't saved last time. Save it or discard it.");
      setIsFinished(true);
    })();
  }, []);

  // Leaves the summary screen (after saving, or after discarding the run).
  function leaveSummary() {
    clearPendingRun();
    setIsFinished(false);
    setSummaryNotice(null);
    setSimulatedLocation(null);
    setGpsTrace([]);
    setLiveColoredIds(new Set());
    setLiveCoverage({});
    setLiveTrace([]);
    setCoveredKm(0);
    setElapsedSeconds(0);
    setTotalSeconds(0);
    setBearing(0);
    setFollowMode('follow');
    // The area's painted streets changed if the run was saved — show the fresh copy.
    loadAreas().then((loaded) => {
      setAreas(loaded);
      const current = loaded.find((a) => a.id === activeAreaIdRef.current) ?? loaded[0] ?? null;
      setActiveArea(current);
      activeAreaIdRef.current = current?.id ?? null;
    });
  }

  if (isFinished && gpsTrace.length >= 1) {
    return (
      <RunSummaryScreen
        coveredKm={coveredKm}
        elapsedSeconds={elapsedSeconds}
        totalSeconds={totalSeconds}
        units={settings.units}
        onHome={leaveSummary}
        onDiscard={() => { discardGpsLog(); leaveSummary(); }}
        activeArea={activeArea}
        gpsTrace={gpsTrace}
        runCoverage={liveCoverage}
        notice={summaryNotice}
      />
    );
  }

  const displayLocation = simulatedLocation ?? location;
  // Metres of street the run in progress has added to the area so far.
  const runPlan = isRunning && activeArea ? planRunPaint(activeArea, liveCoverage) : null;
  const runPaintedM = runPlan?.paintedM ?? 0;
  const privacyOn = privacyHideLocation || privacyHideLabels || privacyShowAreaBadges;
  const activeAreaProgress = activeArea ? areaProgress(activeArea) : null;
  // What the Start button would get right now: a fresh position, and how exact the phone says it is.
  const gpsReady = locationIsLive && (locationAccuracy == null || locationAccuracy <= 35);
  const gpsLine = !locationIsLive
    ? 'Finding GPS…'
    : gpsReady
      ? `GPS ready${locationAccuracy != null ? ` · accurate to ${Math.max(1, Math.round(locationAccuracy))} m` : ''}`
      : 'GPS is weak here — it usually settles after a few seconds under open sky';
  const outsideActiveArea =
    !!displayLocation && !!activeArea?.polygon && activeArea.polygon.length >= 3 &&
    !isPointInPolygon(displayLocation, activeArea.polygon);

  return (
    <View style={styles.container}>
      <StatusBar style="dark" />

      <View style={styles.mapArea}>
        {locationLoading && !displayLocation && (
          <View style={styles.centered}>
            <ActivityIndicator size="large" color="#10B981" />
            <Text style={styles.loadingText}>Getting your location...</Text>
            {(slowGps || approximateOnly) && (
              <Text style={styles.loadingHint} testID="slow-gps-hint">
                {approximateOnly
                  ? 'Roamer has only your approximate location. Turn on "Use precise location" in Settings.'
                  : 'This is taking a while. Check that Location is on — GPS finds you fastest outdoors, away from tall buildings.'}
              </Text>
            )}
            {approximateOnly && (
              <TouchableOpacity style={styles.errorButton} onPress={() => Linking.openSettings()} activeOpacity={0.8}>
                <Text style={styles.errorButtonText}>Open Settings</Text>
              </TouchableOpacity>
            )}
          </View>
        )}
        {locationError && !displayLocation && (
          <View style={styles.centered} testID="location-error">
            <Text style={styles.errorTitle}>{permissionDenied ? 'Location is off for Roamer' : 'No location yet'}</Text>
            <Text style={styles.errorText}>{locationError}</Text>
            {permissionDenied && (
              <TouchableOpacity style={styles.errorButton} onPress={() => Linking.openSettings()} activeOpacity={0.8} testID="open-settings-button">
                <Text style={styles.errorButtonText}>Open Settings</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity onPress={retryLocation} activeOpacity={0.6} style={styles.errorRetry} testID="retry-location-button">
              <Text style={styles.errorRetryText}>Try again</Text>
            </TouchableOpacity>
          </View>
        )}
        {displayLocation && (
          <MapDisplay
            location={displayLocation}
            isRunning={isRunning}
            bearing={bearing}
            followMode={followMode}
            onUserDrag={() => setFollowMode('free')}
            onFollowModeChange={setFollowMode}
            historyRoutes={historyRoutes}
            areas={areas}
            activeAreaId={activeArea?.id ?? null}
            liveColoredIds={liveColoredIds}
            liveCoverage={liveCoverage}
            liveTrace={liveTrace}
            hideLocation={privacyHideLocation}
            hideMapLabels={privacyHideLabels}
            showAreaNameBadges={privacyShowAreaBadges}
          />
        )}

        {/* My Areas button — only shown when not running */}
        {!isRunning && displayLocation && (
          <TouchableOpacity
            style={[styles.areaBtn, { top: insets.top + 8 }]}
            onPress={() => setShowMyAreas(true)}
            activeOpacity={0.85}
            testID="my-areas-button"
          >
            <Text style={styles.areaBtnText}>My Areas</Text>
          </TouchableOpacity>
        )}


        {/* Privacy modal */}
        <Modal visible={showPrivacyModal} transparent animationType="fade" onRequestClose={() => setShowPrivacyModal(false)}>
          <Pressable style={styles.privacyOverlay} onPress={() => setShowPrivacyModal(false)}>
            <Pressable style={styles.privacyCard} onPress={() => {}}>
              <Text style={styles.privacyTitle}>Map display</Text>
              <Text style={styles.privacyHint}>Handy before taking a screenshot to share.</Text>

              <View style={styles.privacyRow}>
                <Text style={styles.privacyLabel}>📍  Hide my location</Text>
                <Switch value={privacyHideLocation} onValueChange={setPrivacyHideLocation} trackColor={{ true: '#10B981' }} />
              </View>

              <View style={styles.privacyDivider} />

              <View style={styles.privacyRow}>
                <Text style={styles.privacyLabel}>🗺  Hide map labels</Text>
                <Switch value={privacyHideLabels} onValueChange={setPrivacyHideLabels} trackColor={{ true: '#10B981' }} />
              </View>

              <View style={styles.privacyDivider} />

              <View style={styles.privacyRow}>
                <Text style={styles.privacyLabel}>🚩  Show area names</Text>
                <Switch value={privacyShowAreaBadges} onValueChange={setPrivacyShowAreaBadges} trackColor={{ true: '#10B981' }} />
              </View>
            </Pressable>
          </Pressable>
        </Modal>

        <MyAreasSheet
          visible={showMyAreas}
          areas={areas}
          activeAreaId={activeArea?.id ?? null}
          onSelect={(area) => selectArea(area)}
          onCreateNew={() => setShowCreateArea(true)}
          onClose={() => setShowMyAreas(false)}
          onRenamed={(id, newName) => {
            setAreas((prev) => prev.map((a) => a.id === id ? { ...a, name: newName } : a));
            setActiveArea((prev) => prev?.id === id ? { ...prev, name: newName } : prev);
          }}
          onDeleted={(id) => {
            setAreas((prev) => {
              const next = prev.filter((a) => a.id !== id);
              if (activeAreaIdRef.current === id) {
                const fallback = next[0] ?? null;
                setActiveArea(fallback);
                activeAreaIdRef.current = fallback?.id ?? null;
              }
              return next;
            });
            // The area's runs may have been deleted along with it.
            refreshHistory();
          }}
          onUpdated={(area) => {
            setAreas((prev) => prev.map((a) => (a.id === area.id ? area : a)));
            setActiveArea((prev) => (prev?.id === area.id ? area : prev));
          }}
          onEditBoundary={(area) => {
            setShowMyAreas(false);
            setBoundaryEditArea(area);
          }}
          onMerge={async (areaA, areaB, newName) => {
            const merged = await mergeAreas(areaA, areaB, newName);
            const updated = await loadAreas();
            setAreas(updated);
            if (activeArea?.id === areaA.id || activeArea?.id === areaB.id) {
              setActiveArea(merged);
              activeAreaIdRef.current = merged.id;
            }
          }}
        />

        <CreateAreaModal
          visible={showCreateArea || !!boundaryEditArea}
          location={displayLocation ?? { latitude: 0, longitude: 0 }}
          existingAreas={areas}
          editArea={boundaryEditArea}
          onClose={() => { setShowCreateArea(false); setBoundaryEditArea(null); }}
          onCreated={(area) => {
            setAreas((prev) => [area, ...prev.filter((a) => a.id !== area.id)]);
            selectArea(area);
            setShowCreateArea(false);
          }}
          onUpdated={(area) => {
            setAreas((prev) => prev.map((a) => (a.id === area.id ? area : a)));
            setActiveArea((prev) => (prev?.id === area.id ? area : prev));
            setBoundaryEditArea(null);
          }}
        />

      </View>

      {/* Running panel — slides up from bottom during run */}
      {isRunning && (
        <Animated.View
          style={[styles.runningPanel, { transform: [{ translateY: slideY }] }]}
          onLayout={(e) => { panelNaturalHeightRef.current = e.nativeEvent.layout.height; }}
          {...panResponder.panHandlers}
        >
          <RunningScreen
            coveredKm={coveredKm}
            elapsedSeconds={elapsedSeconds}
            isPaused={isPaused}
            units={settings.units}
            areaName={activeArea?.name ?? null}
            paintedM={runPaintedM}
            areaPercent={runPlan ? formatPercent(runPlan.after.fraction) : null}
            completedCount={liveColoredIds.size}
            currentSpeedMps={currentSpeedMps}
            isStill={isStill}
            gps={gps}
            onPause={handlePause}
            onResume={handleResume}
            onFinish={handleFinishRun}
          />
        </Animated.View>
      )}

      {/* Bottom card — shown when not running */}
      {!isRunning && (
        <Animated.View
          style={[styles.card, { transform: [{ translateY: cardSlideY }] }]}
          onLayout={(e) => { cardNaturalHeightRef.current = e.nativeEvent.layout.height; }}
          {...cardPanResponder.panHandlers}
        >
          <View style={styles.cardHandle} />
          <View style={styles.cardHeader}>
            {/* The area this run will paint, and how far along it is. Tapping it changes area. */}
            {activeArea ? (
              <TouchableOpacity
                style={styles.activeArea}
                onPress={() => setShowMyAreas(true)}
                activeOpacity={0.7}
                // Also what the UI tests look for: "<name> · <percent> explored".
                accessibilityLabel={`${activeArea.name} · ${formatPercent(activeAreaProgress!.fraction)} explored — tap to change area`}
                testID="active-area-card"
              >
                <View style={styles.activeAreaTop}>
                  <Text style={styles.activeAreaName} numberOfLines={1}>{activeArea.conquered ? '🚩 ' : ''}{activeArea.name}</Text>
                  <Text style={styles.activeAreaChange}>Change ›</Text>
                </View>
                <Text style={styles.activeAreaMeta} numberOfLines={1}>
                  {formatPercent(activeAreaProgress!.fraction)} explored · {formatStreetLength(activeAreaProgress!.paintedM, settings.units)} of {formatStreetLength(activeAreaProgress!.totalM, settings.units)}
                </Text>
                <View style={styles.activeAreaBar}>
                  <View style={[styles.activeAreaFill, { width: `${Math.min(100, activeAreaProgress!.fraction * 100)}%` }]} />
                  {/* 80% conquers the area */}
                  <View style={styles.activeAreaGoal} />
                </View>
              </TouchableOpacity>
            ) : (
              <Text style={styles.noAreaTitle}>{areas.length === 0 ? 'No area yet' : 'Pick an area'}</Text>
            )}
            {displayLocation ? (
              <TouchableOpacity
                style={[styles.privacyBtn, privacyOn && styles.privacyBtnActive]}
                onPress={() => setShowPrivacyModal(true)}
                activeOpacity={0.85}
                accessibilityLabel="Map display options"
                testID="privacy-button"
              >
                <Image
                  source={privacyOn
                    ? require('../../assets/icons/privacy-mode-white.png')
                    : require('../../assets/icons/privacy-mode-dark.png')}
                  style={styles.privacyBtnIcon}
                />
              </TouchableOpacity>
            ) : (
              <View style={styles.cardHeaderSpacer} />
            )}
          </View>

          {/* What will happen if they press Start right now */}
          {displayLocation && areas.length === 0 && (
            <View style={styles.hintBox} testID="no-area-hint">
              <Text style={styles.hintText}>Draw an area first — the streets you run inside it get painted on your map.</Text>
              <TouchableOpacity
                style={styles.hintButton}
                onPress={() => setShowCreateArea(true)}
                activeOpacity={0.8}
                testID="create-first-area-button"
              >
                <Text style={styles.hintButtonText}>＋  Create your first area</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={async () => {
                  if (!(await restoreFromBackup())) return;
                  const loaded = await loadAreas();
                  setAreas(loaded);
                  if (loaded[0]) selectArea(loaded[0]);
                  refreshHistory();
                }}
                activeOpacity={0.6}
                style={styles.restoreLink}
                testID="restore-backup-link"
              >
                <Text style={styles.restoreLinkText}>New phone? Restore a backup</Text>
              </TouchableOpacity>
            </View>
          )}
          {displayLocation && activeArea && outsideActiveArea && (
            <Text style={styles.hintInline} testID="outside-area-hint">
              You're outside {activeArea.name}. Streets are only painted inside it.
            </Text>
          )}

          {displayLocation && approximateOnly && (
            <TouchableOpacity style={styles.preciseBox} onPress={() => Linking.openSettings()} activeOpacity={0.8} testID="precise-location-hint">
              <Text style={styles.preciseText}>
                Precise location is off, so Roamer can't tell which streets you run. <Text style={styles.preciseLink}>Turn it on in Settings</Text>
              </Text>
            </TouchableOpacity>
          )}
          {displayLocation && !approximateOnly && (
            <View style={styles.gpsLine} testID="gps-status">
              <View style={[styles.gpsLineDot, { backgroundColor: gpsReady ? '#059669' : '#F9A825' }]} />
              <Text style={styles.gpsLineText}>{gpsLine}</Text>
            </View>
          )}

          <TouchableOpacity
            style={[styles.startRunButton, (!displayLocation || starting) && styles.startRunButtonDim]}
            onPress={handleStartRun}
            activeOpacity={0.8}
            testID="start-run-button"
          >
            <Text style={styles.startRunButtonText}>▶  Start Run</Text>
          </TouchableOpacity>
        </Animated.View>
      )}

      {/* 3, 2, 1 — tap anywhere to start straight away */}
      {countdown !== null && (
        <Pressable style={styles.countdownOverlay} onPress={() => endCountdownRef.current?.(true)} testID="countdown">
          <Text style={styles.countdownNumber}>{countdown}</Text>
          <Text style={styles.countdownHint}>Tap to start now</Text>
          <TouchableOpacity
            style={styles.countdownCancel}
            onPress={() => endCountdownRef.current?.(false)}
            activeOpacity={0.7}
            testID="countdown-cancel"
          >
            <Text style={styles.countdownCancelText}>Cancel</Text>
          </TouchableOpacity>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F5F5F5' },
  mapArea: { flex: 1 },
  runningPanel: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
  },
  areaBtn: {
    position: 'absolute',
    top: 16,
    right: 16,
    maxWidth: '70%',
    backgroundColor: '#fff',
    borderRadius: 14,
    paddingVertical: 8,
    paddingHorizontal: 14,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 4,
    elevation: 4,
  },
  areaBtnText: { fontSize: 14, fontWeight: '700', color: '#1A1A1A' },
  areaBtnSub: { fontSize: 11, color: '#047857', fontWeight: '600', marginTop: 2 },
  privacyBtn: {
    backgroundColor: '#F5F5F5',
    borderRadius: 12,
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  privacyBtnActive: {
    backgroundColor: '#7C3AED',
  },
  privacyBtnIcon: { width: 24, height: 24 },
  privacyOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.25)', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  privacyCard: {
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 16,
    width: '100%',
    maxWidth: 340,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 8,
  },
  privacyTitle: { fontSize: 13, fontWeight: '700', color: '#666', letterSpacing: 1, textTransform: 'uppercase' },
  privacyHint: { fontSize: 12, color: '#757575', marginTop: 2, marginBottom: 10 },
  privacyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 4 },
  privacyLabel: { fontSize: 14, fontWeight: '600', color: '#1A1A1A' },
  privacyDivider: { height: 1, backgroundColor: '#F0F0F0', marginVertical: 6 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 32 },
  loadingText: { fontSize: 14, color: '#666' },
  loadingHint: { fontSize: 13, color: '#757575', textAlign: 'center', lineHeight: 19 },
  preciseBox: { width: '100%', backgroundColor: '#FFF3E0', borderRadius: 12, padding: 12 },
  preciseText: { fontSize: 13, color: '#8D4A00', lineHeight: 19, textAlign: 'center' },
  preciseLink: { fontWeight: '700', textDecorationLine: 'underline' },
  errorTitle: { fontSize: 18, fontWeight: '700', color: '#1A1A1A', textAlign: 'center' },
  errorText: { fontSize: 14, color: '#666', textAlign: 'center', lineHeight: 20 },
  errorButton: { marginTop: 4, backgroundColor: '#10B981', borderRadius: 24, paddingVertical: 12, paddingHorizontal: 28 },
  errorButtonText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  errorRetry: { paddingVertical: 8, paddingHorizontal: 16 },
  errorRetryText: { color: '#047857', fontSize: 14, fontWeight: '600' },
  card: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: '#fff',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingTop: 12,
    paddingBottom: 24,
    paddingHorizontal: 24,
    gap: 14,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -2 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 8,
    alignItems: 'center',
  },
  cardHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#E0E0E0',
    alignSelf: 'center',
    marginBottom: 4,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
    marginBottom: 2,
  },
  cardHeaderSpacer: { width: 40 },
  activeArea: { flex: 1, marginRight: 12, gap: 4 },
  activeAreaTop: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
  activeAreaName: { flexShrink: 1, fontSize: 20, fontWeight: '800', color: '#1A1A1A' },
  activeAreaChange: { fontSize: 13, fontWeight: '700', color: '#047857' },
  activeAreaMeta: { fontSize: 12, color: '#616161' },
  activeAreaBar: { height: 6, borderRadius: 3, backgroundColor: '#E5E7EB', overflow: 'hidden', marginTop: 2 },
  activeAreaFill: { height: 6, backgroundColor: '#10B981' },
  activeAreaGoal: { position: 'absolute', left: '80%', top: 0, bottom: 0, width: 2, backgroundColor: '#0D1B2A55' },
  noAreaTitle: { flex: 1, fontSize: 18, fontWeight: '800', color: '#1A1A1A' },
  hintBox: { width: '100%', backgroundColor: '#ECFDF5', borderRadius: 14, padding: 14, gap: 10 },
  hintText: { fontSize: 14, color: '#065F46', lineHeight: 20, textAlign: 'center' },
  hintButton: { backgroundColor: '#0D1B2A', borderRadius: 12, paddingVertical: 12, alignItems: 'center' },
  restoreLink: { alignSelf: 'center', paddingVertical: 4, paddingHorizontal: 8 },
  restoreLinkText: { fontSize: 13, fontWeight: '700', color: '#047857' },
  hintButtonText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  hintInline: { fontSize: 13, color: '#8D6E00', textAlign: 'center', lineHeight: 18 },
  gpsLine: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: -4 },
  gpsLineDot: { width: 8, height: 8, borderRadius: 4 },
  gpsLineText: { fontSize: 12, color: '#616161', fontWeight: '600' },
  countdownOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(13,27,42,0.88)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  countdownNumber: { fontSize: 140, fontWeight: '800', color: '#fff', lineHeight: 160 },
  countdownHint: { fontSize: 15, color: 'rgba(255,255,255,0.75)', fontWeight: '600' },
  countdownCancel: { marginTop: 28, paddingVertical: 12, paddingHorizontal: 28, borderRadius: 24, borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.5)' },
  countdownCancelText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  startRunButton: {
    backgroundColor: '#10B981',
    paddingVertical: 16,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    minHeight: 54,
  },
  startRunButtonDim: { opacity: 0.55 },
  startRunButtonText: { color: '#fff', fontSize: 18, fontWeight: '800', letterSpacing: 0.5 },
});
