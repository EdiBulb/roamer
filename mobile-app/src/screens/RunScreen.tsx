import { Alert, AppState, Animated, Image, KeyboardAvoidingView, Linking, Modal, Platform, PanResponder, ActivityIndicator, Pressable, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';

const COLLAPSED_VISIBLE = 90;
const CARD_COLLAPSED_VISIBLE = 80;

import { useLocation } from '../hooks/useLocation';
import { MapDisplay } from '../components/MapDisplay';
import { RunningScreen } from '../components/RunningScreen';
import { RunSummaryScreen } from '../components/RunSummaryScreen';
import { Area, Coordinate } from '../types';
import { useSettings } from '../hooks/useSettings';
import { useTutorial } from '../contexts/TutorialContext';
import { useRunHistory } from '../hooks/useRunHistory';
import { CreateAreaModal } from '../components/CreateAreaModal';
import { MyAreasSheet } from '../components/MyAreasSheet';
import { FollowMode } from '../components/MapDisplay';
import { loadAreas, mergeAreas } from '../services/areaStorage';
import { isPointInPolygon } from '../services/overpassApi';
import * as Speech from 'expo-speech';
import { useFocusEffect } from '@react-navigation/native';
import { useCallback } from 'react';
import AsyncStorageLib from '@react-native-async-storage/async-storage';

const BATTERY_OPT_KEY = '@roamer/battery_opt_shown';
import * as Location from 'expo-location';
import {
  startBackgroundTracking,
  pauseBackgroundTracking,
  resumeBackgroundTracking,
  stopBackgroundTracking,
  readBgState,
  clearBgState,
  processLocationUpdate,
  savePendingRun,
  loadPendingRun,
  clearPendingRun,
} from '../services/bgTracking';

function calcBearing(a: Coordinate, b: Coordinate): number {
  const lat1 = (a.latitude * Math.PI) / 180;
  const lat2 = (b.latitude * Math.PI) / 180;
  const dLon = ((b.longitude - a.longitude) * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export function RunScreen() {
  const insets = useSafeAreaInsets();
  const { advance, isActive } = useTutorial();
  const { settings } = useSettings();
  const { history, refresh: refreshHistory } = useRunHistory();

  // ── Area state ──
  const [areas, setAreas] = useState<Area[]>([]);
  const [activeArea, setActiveArea] = useState<Area | null>(null);
  const historyRoutes = history
    .filter((r) => r.routeCoordinates?.length >= 2 && (!activeArea || r.areaId === activeArea.id))
    .map((r) => r.routeCoordinates);
  const [showCreateArea, setShowCreateArea] = useState(false);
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

  const settingsRef = useRef(settings);
  useEffect(() => { settingsRef.current = settings; }, [settings]);

  const { location, loading: locationLoading, error: locationError } = useLocation();

  // ── Privacy state ──
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);
  const [privacyHideLocation, setPrivacyHideLocation] = useState(false);
  const [privacyHideLabels, setPrivacyHideLabels] = useState(false);
  const [privacyShowAreaBadges, setPrivacyShowAreaBadges] = useState(false);

  // ── Run state ──
  const [isRunning, setIsRunning] = useState(false);
  const [isFinished, setIsFinished] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const isPausedRef = useRef(false);
  const [followMode, setFollowMode] = useState<FollowMode>('follow');

  const [coveredKm, setCoveredKm] = useState(0);
  const [gpsTrace, setGpsTrace] = useState<Coordinate[]>([]);
  const gpsTraceRef = useRef<Coordinate[]>([]);
  const [liveColoredIds, setLiveColoredIds] = useState<Set<string>>(new Set());
  const activeAreaRef = useRef<Area | null>(null);
  useEffect(() => { activeAreaRef.current = activeArea; }, [activeArea]);

  // Fallback subscription when background task is unavailable (e.g. strict permission model).
  // watchPositionAsync drives processLocationUpdate directly into AsyncStorage so the poll loop
  // can pick it up exactly the same way as the background task.
  const fallbackSubRef = useRef<Location.LocationSubscription | null>(null);

  // Area boundary tracking — alert user when they step outside the active area polygon.
  const wasInsideAreaRef = useRef<boolean | null>(null);
  const lastBoundaryAlertRef = useRef<number>(0);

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
  const elapsedSecondsRef = useRef(0);
  useEffect(() => { elapsedSecondsRef.current = elapsedSeconds; }, [elapsedSeconds]);

  const [simulatedLocation, setSimulatedLocation] = useState<Coordinate | null>(null);
  const [bearing, setBearing] = useState(0);

  useEffect(() => {
    isPausedRef.current = isPaused;
  }, [isPaused]);

  // ── Timer: counts up while running and not paused ──
  useEffect(() => {
    if (!isRunning || isPaused) return;
    const timer = setInterval(() => setElapsedSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [isRunning, isPaused]);

  // ── Poll AsyncStorage every 2 s to sync UI with background task state ──
  // The background task runs in a separate JS context and cannot update React state
  // directly, so it writes to AsyncStorage. We read it here on a 2-second interval.
  useEffect(() => {
    if (!isRunning) return;
    const poll = setInterval(async () => {
      const state = await readBgState();
      const trace = state.gpsTrace;
      if (trace.length > 0) {
        setSimulatedLocation(trace[trace.length - 1]);
        gpsTraceRef.current = trace;
      }
      if (trace.length >= 2) {
        setBearing(calcBearing(trace[trace.length - 2], trace[trace.length - 1]));
      }
      setLiveColoredIds(state.coloredIds);
      setCoveredKm(state.coveredKm);

      // ── Area boundary check ──
      const area = activeAreaRef.current;
      const lastPos = trace.length > 0 ? trace[trace.length - 1] : null;
      if (area?.polygon && area.polygon.length >= 3 && lastPos) {
        const inside = isPointInPolygon(lastPos, area.polygon);
        const prev = wasInsideAreaRef.current;
        wasInsideAreaRef.current = inside;

        const now = Date.now();
        const ALERT_COOLDOWN_MS = 30_000;
        if (prev !== null && prev !== inside && now - lastBoundaryAlertRef.current > ALERT_COOLDOWN_MS) {
          lastBoundaryAlertRef.current = now;
          if (!inside) {
            Speech.speak("You've left your area", { language: 'en', rate: 0.9 });
          } else {
            Speech.speak("Back in your area", { language: 'en', rate: 0.9 });
          }
        }
      }
    }, 2000);
    return () => clearInterval(poll);
  }, [isRunning]);

  // ── Sync elapsed time when app returns to foreground ──
  // The setInterval timer stops ticking while the screen is off.
  // When the user comes back we recalculate from the stored start timestamp.
  useEffect(() => {
    if (!isRunning) return;
    const sub = AppState.addEventListener('change', async (state) => {
      if (state === 'active') {
        const bgState = await readBgState();
        setElapsedSeconds(bgState.elapsedSeconds);
      }
    });
    return () => sub.remove();
  }, [isRunning]);

  async function handleStartRun() {
    // Without a first GPS fix there is nothing to anchor the run to.
    if (!location) {
      Alert.alert('Still finding you', "We don't have your location yet. Wait a moment and try again.");
      return;
    }
    let granted = false;
    try {
      const result = await Location.getBackgroundPermissionsAsync();
      granted = result.granted;
    } catch {
      // Permission not declared in manifest — treat as not granted
      granted = false;
    }
    if (!granted) {
      Alert.alert(
        'Background location needed',
        'To track your run when the screen is off, set location permission to "Allow all the time".\n\nSettings → Apps → Roamer → Permissions → Location → Allow all the time',
        [
          {
            text: 'Open Settings',
            onPress: () => Linking.openSettings(),
          },
          {
            text: 'Start anyway',
            style: 'cancel',
            onPress: () => startRunCore(),
          },
        ],
      );
      return;
    }
    await startRunCore();
  }

  async function startRunCore() {
    // Show battery optimization tip once — Samsung kills background services unless
    // the user sets the app to "Unrestricted" battery usage.
    const batteryShown = await AsyncStorageLib.getItem(BATTERY_OPT_KEY);
    if (!batteryShown) {
      await AsyncStorageLib.setItem(BATTERY_OPT_KEY, 'true');
      Alert.alert(
        'For best tracking',
        'To prevent Roamer from being stopped when your screen is off, go to:\n\nSettings → Battery → Background usage limits → Roamer → Unrestricted',
        [{ text: 'Got it' }],
      );
    }

    const startCoord = location;
    const area = activeAreaRef.current;

    setCoveredKm(0);
    setElapsedSeconds(0);
    setSimulatedLocation(startCoord);
    setIsPaused(false);
    slideY.setValue(0);
    setFollowMode('follow');
    cardSlideY.setValue(0);
    gpsTraceRef.current = startCoord ? [startCoord] : [];
    setGpsTrace([]);
    setLiveColoredIds(new Set());

    // Tracking must start even without an Area — otherwise no GPS trace is recorded
    // and the finished run has nothing to show or save.
    if (startCoord) {
      const bgStarted = await startBackgroundTracking(area, startCoord);
      if (!bgStarted) {
        // Background task unavailable — fall back to watchPositionAsync.
        // Each update writes to AsyncStorage via processLocationUpdate so the poll
        // loop below picks it up identically to the background task path.
        fallbackSubRef.current = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.BestForNavigation, timeInterval: 2000, distanceInterval: 10 },
          (pos) => {
            processLocationUpdate({ latitude: pos.coords.latitude, longitude: pos.coords.longitude });
          },
        );
      }
    }

    setIsRunning(true);
  }

  async function handlePause() {
    setIsPaused(true);
    await pauseBackgroundTracking();
  }

  async function handleResume() {
    setIsPaused(false);
    await resumeBackgroundTracking();
  }

  async function handleFinishRun() {
    fallbackSubRef.current?.remove();
    fallbackSubRef.current = null;
    wasInsideAreaRef.current = null;
    lastBoundaryAlertRef.current = 0;
    await stopBackgroundTracking();
    // Read final state from AsyncStorage before clearing it
    const state = await readBgState();
    setGpsTrace(state.gpsTrace);
    setCoveredKm(state.coveredKm);
    setElapsedSeconds(state.elapsedSeconds);
    setLiveColoredIds(state.coloredIds);
    // Persist the finished run before wiping the live tracking state, so it survives
    // the app being closed on the summary screen before the user taps Save.
    await savePendingRun({
      gpsTrace: state.gpsTrace,
      coveredKm: state.coveredKm,
      elapsedSeconds: state.elapsedSeconds,
      coloredIds: [...state.coloredIds],
      areaId: activeAreaRef.current?.id ?? null,
    });
    await clearBgState();
    setIsRunning(false);
    setIsPaused(false);
    setIsFinished(true);
  }

  // Restore a finished run that was never saved (app closed on the summary screen).
  useEffect(() => {
    (async () => {
      const pending = await loadPendingRun();
      if (!pending || pending.gpsTrace.length === 0) return;
      if (pending.areaId) {
        const loaded = await loadAreas();
        const area = loaded.find((a) => a.id === pending.areaId);
        if (area) {
          activeAreaIdRef.current = area.id;
          setAreas(loaded);
          setActiveArea(area);
        }
      }
      setGpsTrace(pending.gpsTrace);
      setCoveredKm(pending.coveredKm);
      setElapsedSeconds(pending.elapsedSeconds);
      setLiveColoredIds(new Set(pending.coloredIds));
      setIsFinished(true);
    })();
  }, []);

  function handleHome() {
    clearPendingRun();
    setIsFinished(false);
    setSimulatedLocation(null);
    setCoveredKm(0);
    setElapsedSeconds(0);
    setBearing(0);
    setFollowMode('follow');
  }

  if (isFinished && gpsTrace.length >= 1) {
    const runRoute = {
      coordinates: gpsTrace,
      distanceKm: coveredKm,
      steps: [],
      streetNames: [],
      waypoints: [],
    };
    return (
      <RunSummaryScreen
        coveredKm={coveredKm}
        elapsedSeconds={elapsedSeconds}
        route={runRoute}
        onHome={handleHome}
        activeArea={activeArea}
        gpsTrace={gpsTrace}
        liveColoredIds={liveColoredIds}
      />
    );
  }

  const displayLocation = simulatedLocation ?? location;

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <StatusBar style="dark" />

      <View style={styles.mapArea}>
        {locationLoading && (
          <View style={styles.centered}>
            <ActivityIndicator size="large" color="#4CAF50" />
            <Text style={styles.loadingText}>Getting your location...</Text>
          </View>
        )}
        {locationError && (
          <View style={styles.centered}>
            <Text style={styles.errorText}>{locationError}</Text>
          </View>
        )}
        {displayLocation && (
          <MapDisplay
            location={displayLocation}
            route={null}
            isRunning={isRunning}
            bearing={bearing}
            destinationPickerActive={false}
            destination={null}
            onMapPress={() => {}}
            followMode={followMode}
            onUserDrag={() => setFollowMode('free')}
            onFollowModeChange={setFollowMode}
            nextWaypointIndex={0}
            isMyWayMode={false}
            historyRoutes={historyRoutes}
            areas={areas}
            activeAreaId={activeArea?.id ?? null}
            liveColoredIds={liveColoredIds}
            routeClassification={undefined}
            legendBottom={CARD_COLLAPSED_VISIBLE + 16}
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
          >
            <Text style={styles.areaBtnText}>My Areas</Text>
            {activeArea && (
              <Text style={styles.areaBtnSub}>
                {activeArea.name} · {Math.round((activeArea.coloredSegmentIds.length / Math.max(activeArea.segments.length, 1)) * 100)}% explored
              </Text>
            )}
          </TouchableOpacity>
        )}


        {/* Privacy modal */}
        <Modal visible={showPrivacyModal} transparent animationType="fade" onRequestClose={() => setShowPrivacyModal(false)}>
          <Pressable style={{ flex: 1 }} onPress={() => setShowPrivacyModal(false)}>
            <Pressable style={[styles.privacyCard, { top: insets.top + 60, left: 16 }]} onPress={() => {}}>
              <Text style={styles.privacyTitle}>Privacy Mode</Text>

              <View style={styles.privacyRow}>
                <Text style={styles.privacyLabel}>📍  Hide my location</Text>
                <Switch value={privacyHideLocation} onValueChange={setPrivacyHideLocation} trackColor={{ true: '#4CAF50' }} />
              </View>

              <View style={styles.privacyDivider} />

              <View style={styles.privacyRow}>
                <Text style={styles.privacyLabel}>🗺  Hide map labels</Text>
                <Switch value={privacyHideLabels} onValueChange={setPrivacyHideLabels} trackColor={{ true: '#4CAF50' }} />
              </View>

              <View style={styles.privacyDivider} />

              <View style={styles.privacyRow}>
                <Text style={styles.privacyLabel}>🚩  Show area names</Text>
                <Switch value={privacyShowAreaBadges} onValueChange={setPrivacyShowAreaBadges} trackColor={{ true: '#4CAF50' }} />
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
          visible={showCreateArea}
          location={displayLocation ?? { latitude: 0, longitude: 0 }}
          existingAreas={areas}
          onClose={() => setShowCreateArea(false)}
          onCreated={(area) => {
            setAreas((prev) => [area, ...prev.filter((a) => a.id !== area.id)]);
            selectArea(area);
            setShowCreateArea(false);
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
            totalKm={0}
            isPaused={isPaused}
            units={settings.units}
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
            <View style={styles.cardHeaderSpacer} />
            <Text style={styles.appTitle}>Roamer</Text>
            {displayLocation ? (
              <TouchableOpacity
                style={[styles.privacyBtn, (privacyHideLocation || privacyHideLabels || privacyShowAreaBadges) && styles.privacyBtnActive]}
                onPress={() => setShowPrivacyModal(true)}
                activeOpacity={0.85}
              >
                <Image
                  source={(privacyHideLocation || privacyHideLabels || privacyShowAreaBadges)
                    ? require('../../assets/icons/privacy-mode-white.png')
                    : require('../../assets/icons/privacy-mode-dark.png')}
                  style={styles.privacyBtnIcon}
                />
              </TouchableOpacity>
            ) : (
              <View style={styles.cardHeaderSpacer} />
            )}
          </View>
          <TouchableOpacity
            style={styles.startRunButton}
            onPress={() => { handleStartRun(); if (isActive) advance(3); }}
            activeOpacity={0.8}
          >
            <Text style={styles.startRunButtonText}>▶  Start Run</Text>
          </TouchableOpacity>
        </Animated.View>
      )}
    </KeyboardAvoidingView>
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
  areaBtnSub: { fontSize: 11, color: '#4CAF50', fontWeight: '600', marginTop: 2 },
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
  privacyOverlay: { flex: 1 },
  privacyCard: {
    position: 'absolute',
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 16,
    minWidth: 240,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 8,
  },
  privacyTitle: { fontSize: 13, fontWeight: '700', color: '#888', letterSpacing: 1, textTransform: 'uppercase', marginBottom: 12 },
  privacyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 4 },
  privacyLabel: { fontSize: 14, fontWeight: '600', color: '#1A1A1A' },
  privacyDivider: { height: 1, backgroundColor: '#F0F0F0', marginVertical: 6 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  loadingText: { fontSize: 14, color: '#666' },
  errorText: { fontSize: 14, color: '#E53935', textAlign: 'center', paddingHorizontal: 24 },
  card: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: '#fff',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingTop: 12,
    paddingBottom: 60,
    paddingHorizontal: 24,
    gap: 16,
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
    marginBottom: 4,
  },
  cardHeaderSpacer: { width: 40 },
  appTitle: { flex: 1, fontSize: 22, fontWeight: 'bold', color: '#1A1A1A', textAlign: 'center' },
  startRunButton: {
    backgroundColor: '#4CAF50',
    paddingVertical: 16,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    minHeight: 54,
  },
  startRunButtonText: { color: '#fff', fontSize: 18, fontWeight: '800', letterSpacing: 0.5 },
});
