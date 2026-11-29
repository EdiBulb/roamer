import { useMemo, useRef, useState, useEffect } from 'react';
import { Alert, Modal, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import MapboxGL from '@rnmapbox/maps';
import { MAPBOX_TOKEN, COLOR_NEW, COLOR_OVERLAP, COLOR_OUTSIDE } from '../constants';
import { Area, Badge, Coordinate, CoverageMap, RunRecord, TracePoint } from '../types';
import { loadRunHistory, saveRunRecord } from '../services/storage';
import { clearPendingRun } from '../services/bgTracking';
import { archiveGpsLog } from '../services/gpsLog';
import { badgeDescription, getNewlyEarnedBadges, totalPaintedKm } from '../services/badges';
import { coverTrace, streetsOfArea } from '../services/matching';
import { applyRunPaint } from '../services/areaStorage';
import { classifyRouteCoordinates } from '../services/routeClassifier';
import { Units, distanceUnitLong, formatDistance, formatDuration, formatPace, formatStreetLength, paceUnit, defaultRunName } from '../utils/format';
import { formatPercent, planRunPaint } from '../utils/stats';
import { splitAtGaps } from '../utils/geo';
import { ShareCardModal } from './ShareCardModal';
import { AreaConquestWebView } from './AreaConquestWebView';

MapboxGL.setAccessToken(MAPBOX_TOKEN);

interface Props {
  coveredKm: number;
  // The run's time (with auto-pause on: without the time spent standing still).
  elapsedSeconds: number;
  // Start to finish, standing still included. Shown as well when it differs.
  totalSeconds?: number;
  units: Units;
  // Called after the run was saved and the user tapped Done.
  onHome: () => void;
  // Called when the user chooses to throw the run away instead of saving it.
  onDiscard: () => void;
  activeArea?: Area | null;
  gpsTrace: TracePoint[];
  // Everything the run covered, as recorded by the tracker while running.
  runCoverage?: CoverageMap;
  // Shown under the title when the run was brought back after the app was closed mid-run.
  notice?: string | null;
}

function getBoundingBox(coordinates: Coordinate[]) {
  if (coordinates.length === 0) {
    return { ne: [0, 0] as [number, number], sw: [0, 0] as [number, number] };
  }
  const lats = coordinates.map((c) => c.latitude);
  const lngs = coordinates.map((c) => c.longitude);
  const ne: [number, number] = [Math.max(...lngs) + 0.001, Math.max(...lats) + 0.001];
  const sw: [number, number] = [Math.min(...lngs) - 0.001, Math.min(...lats) - 0.001];
  return { ne, sw };
}

function toLineFeature(coords: Coordinate[]): GeoJSON.Feature<GeoJSON.LineString> | null {
  if (coords.length < 2) return null;
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'LineString', coordinates: coords.map(c => [c.longitude, c.latitude]) },
  };
}

function toCollection(lines: Coordinate[][]): GeoJSON.FeatureCollection<GeoJSON.LineString> | null {
  const features = lines.map(toLineFeature).filter((f): f is GeoJSON.Feature<GeoJSON.LineString> => f !== null);
  return features.length > 0 ? { type: 'FeatureCollection', features } : null;
}

// A few seconds of difference between the two times is not worth a line on the screen.
const MIN_STOPPED_TO_SHOW_S = 5;

export function RunSummaryScreen({ coveredKm, elapsedSeconds, totalSeconds, units, onHome, onDiscard, activeArea, gpsTrace, runCoverage, notice }: Props) {
  const stoppedSeconds = Math.max(0, (totalSeconds ?? elapsedSeconds) - elapsedSeconds);
  const showStopped = stoppedSeconds >= MIN_STOPPED_TO_SHOW_S;
  const runNameRef = useRef(defaultRunName());
  const nameInputRef = useRef<TextInput>(null);
  // Bumped to show a better default name once the day's earlier runs have been looked at.
  const [nameKey, setNameKey] = useState(0);
  const nameEditedRef = useRef(false);
  useEffect(() => {
    let cancelled = false;
    loadRunHistory().then((runs) => {
      if (cancelled || nameEditedRef.current) return;
      const today = new Date().toDateString();
      const taken = runs.filter((r) => new Date(r.date).toDateString() === today).map((r) => r.name);
      const name = defaultRunName(new Date(), taken);
      if (name !== runNameRef.current) {
        runNameRef.current = name;
        setNameKey((k) => k + 1);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [newBadges, setNewBadges] = useState<Badge[]>([]);
  const [badgeModalVisible, setBadgeModalVisible] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showConquest, setShowConquest] = useState(false);
  const [conquestPct, setConquestPct] = useState(0);
  const [showShareCard, setShowShareCard] = useState(false);

  const bounds = getBoundingBox(gpsTrace);

  // What this run adds to the area. The tracker recorded it while running; a run restored from
  // an older version has no record, so it is worked out from the route instead.
  const plan = useMemo(() => {
    if (!activeArea || activeArea.segments.length === 0) return null;
    const covered = runCoverage && Object.keys(runCoverage).length > 0
      ? runCoverage
      : coverTrace(streetsOfArea(activeArea), gpsTrace);
    return { covered, ...planRunPaint(activeArea, covered) };
  }, []);

  const routeClassification = useMemo(() => {
    if (!activeArea) return null;
    const preRunExplored = activeArea.segments.filter(s => activeArea.coloredSegmentIds.includes(s.id));
    return classifyRouteCoordinates(gpsTrace, preRunExplored, activeArea.center, activeArea.radiusKm, activeArea.polygon);
  }, []);

  const overlapGeoJSON = routeClassification ? toCollection(routeClassification.overlapLines) : null;
  const newTerritoryGeoJSON = routeClassification ? toCollection(routeClassification.newLines) : null;
  const outsideGeoJSON = routeClassification ? toCollection(routeClassification.outsideLines) : null;
  const plainRouteGeoJSON = !routeClassification ? toCollection(splitAtGaps(gpsTrace)) : null;

  async function handleSave() {
    if (saving || saved) return; // a second tap while the first save is still writing would save the run twice
    setSaving(true);
    try {
      await saveRun();
    } catch (e) {
      console.error('[RunSummary] save failed:', e);
      Alert.alert("Couldn't save your run", 'Nothing was lost — please try again.');
    } finally {
      setSaving(false);
    }
  }

  async function saveRun() {
    const record: RunRecord = {
      id: String(Date.now()),
      name: runNameRef.current.trim() || defaultRunName(),
      date: new Date().toISOString(),
      distanceKm: coveredKm,
      elapsedSeconds,
      ...(showStopped ? { totalSeconds } : {}),
      routeCoordinates: gpsTrace,
      newStreets: [],
      areaId: activeArea?.id,
      coloredSegmentIds: plan?.newlyCompleted ?? [],
      coverage: plan?.covered,
      paintedM: plan ? Math.round(plan.paintedM) : undefined,
    };

    // Badges go by the total length of street painted by the saved runs.
    const prevPaintedKm = totalPaintedKm(await loadRunHistory());
    const conqueredNow = activeArea && plan ? await applyRunPaint(activeArea.id, plan) : false;

    await saveRunRecord(record);
    // The run is now in history — drop the unsaved copy so it isn't restored on next launch.
    await clearPendingRun();
    await archiveGpsLog(record.id);

    const earned = getNewlyEarnedBadges(prevPaintedKm, prevPaintedKm + (record.paintedM ?? 0) / 1000);

    setSaved(true);
    if (conqueredNow && plan) {
      setConquestPct(Math.floor(plan.after.fraction * 100 + 1e-9));
      setShowConquest(true);
    }
    if (earned.length > 0) {
      setNewBadges(earned);
      setBadgeModalVisible(true);
    }
  }

  function handleDiscard() {
    Alert.alert(
      'Discard this run?',
      'The run will not be saved and no streets will be painted.',
      [
        { text: 'Keep', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: onDiscard },
      ],
    );
  }

  function handleDone() {
    onHome();
    navigation.navigate('Home' as never);
  }

  return (
    <>
    <ScrollView style={styles.container} contentContainerStyle={styles.content} bounces={false} keyboardShouldPersistTaps="handled">
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 24 }]}>
        <Text style={styles.headerLabel}>Run Complete 🎉</Text>
        {/* The name is a text field, but nothing about plain text says so — the pencil and the
            box around it do. */}
        <TouchableOpacity
          style={[styles.nameBox, saved && styles.nameBoxSaved]}
          onPress={() => nameInputRef.current?.focus()}
          activeOpacity={0.8}
          disabled={saved}
          accessibilityLabel="Rename this run"
          testID="rename-run-button"
        >
          <TextInput
            ref={nameInputRef}
            key={nameKey}
            style={styles.nameInput}
            defaultValue={runNameRef.current}
            onChangeText={(t) => { runNameRef.current = t; nameEditedRef.current = true; }}
            returnKeyType="done"
            selectTextOnFocus
            placeholder="Run name"
            editable={!saved}
            maxLength={40}
            testID="run-name-input"
          />
          {!saved && <Ionicons name="pencil" size={18} color="#047857" />}
        </TouchableOpacity>
        {!saved && <Text style={styles.renameHint}>Tap to rename</Text>}
        <Text style={styles.dateLabel}>
          {new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
        </Text>
        {notice ? <Text style={styles.notice}>{notice}</Text> : null}
      </View>

      {/* Hero distance */}
      <View style={styles.heroSection}>
        <Text style={styles.heroValue} testID="summary-distance">{formatDistance(coveredKm, units)}</Text>
        <Text style={styles.heroUnit}>{distanceUnitLong(units)}</Text>
      </View>

      {/* Secondary stats */}
      <View style={styles.statsRow}>
        <View style={styles.stat}>
          <Text style={styles.statValue}>{formatPace(coveredKm, elapsedSeconds, units)}</Text>
          <Text style={styles.statLabel}>Avg. pace ({paceUnit(units)})</Text>
        </View>
        <View style={styles.statDivider} />
        <View style={styles.stat}>
          <Text style={styles.statValue}>{formatDuration(elapsedSeconds)}</Text>
          <Text style={styles.statLabel}>Time</Text>
        </View>
      </View>
      {showStopped && (
        <Text style={styles.stoppedNote} testID="stopped-note">
          {formatDuration(stoppedSeconds)} standing still not counted · {formatDuration(totalSeconds!)} in total
        </Text>
      )}

      {/* Area progress — the point of the run, so it is shown before saving too */}
      {activeArea && plan && (
        <View style={styles.progressCard} testID="area-progress">
          <View style={styles.progressTop}>
            <Text style={styles.progressArea} numberOfLines={1}>{activeArea.name}</Text>
            <Text style={styles.progressPct}>
              {plan.paintedM < 1
                ? formatPercent(plan.after.fraction)
                : `${formatPercent(plan.before.fraction)} → ${formatPercent(plan.after.fraction)}`}
            </Text>
          </View>
          <View style={styles.progressTrack}>
            <View style={[styles.progressBefore, { width: `${plan.before.fraction * 100}%` }]} />
            <View style={[styles.progressGain, { width: `${Math.max(plan.after.fraction - plan.before.fraction, 0) * 100}%` }]} />
          </View>
          <Text style={styles.progressText}>
            {plan.paintedM >= 1
              ? `🗺️ ${formatStreetLength(plan.paintedM, units)} of new street painted` +
                (plan.newlyCompleted.length > 0 ? ` · ${plan.newlyCompleted.length} street${plan.newlyCompleted.length !== 1 ? 's' : ''} completed` : '')
              : '📍 No new streets this time'}
          </Text>
        </View>
      )}
      {!activeArea && (
        <View style={styles.progressCard}>
          <Text style={styles.progressText}>This run was not in an area, so no streets were painted.</Text>
        </View>
      )}

      {/* Route map */}
      <View style={styles.mapContainer}>
        <MapboxGL.MapView
          style={styles.map}
          styleURL={MapboxGL.StyleURL.Street}
          scrollEnabled={false}
          zoomEnabled={false}
          rotateEnabled={false}
          pitchEnabled={false}
          scaleBarEnabled={false}
        >
          <MapboxGL.Camera
            bounds={{ ...bounds, paddingTop: 40, paddingBottom: 40, paddingLeft: 24, paddingRight: 24 }}
            animationDuration={0}
          />
          {plainRouteGeoJSON && (
            <MapboxGL.ShapeSource id="summary-route" shape={plainRouteGeoJSON}>
              <MapboxGL.LineLayer id="summary-line" style={{ lineColor: '#10B981', lineWidth: 4, lineJoin: 'round', lineCap: 'round' }} />
            </MapboxGL.ShapeSource>
          )}
          {outsideGeoJSON && (
            <MapboxGL.ShapeSource id="summary-outside" shape={outsideGeoJSON}>
              <MapboxGL.LineLayer id="summary-outside-line" style={{ lineColor: COLOR_OUTSIDE, lineWidth: 4, lineJoin: 'round', lineCap: 'round' }} />
            </MapboxGL.ShapeSource>
          )}
          {overlapGeoJSON && (
            <MapboxGL.ShapeSource id="summary-overlap" shape={overlapGeoJSON}>
              <MapboxGL.LineLayer id="summary-overlap-line" style={{ lineColor: COLOR_OVERLAP, lineWidth: 4, lineJoin: 'round', lineCap: 'round' }} />
            </MapboxGL.ShapeSource>
          )}
          {newTerritoryGeoJSON && (
            <MapboxGL.ShapeSource id="summary-new" shape={newTerritoryGeoJSON}>
              <MapboxGL.LineLayer id="summary-new-line" style={{ lineColor: COLOR_NEW, lineWidth: 4, lineJoin: 'round', lineCap: 'round' }} />
            </MapboxGL.ShapeSource>
          )}
        </MapboxGL.MapView>

        {routeClassification && (
          <View style={styles.legend}>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: COLOR_NEW }]} />
              <Text style={styles.legendText}>New</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: COLOR_OVERLAP }]} />
              <Text style={styles.legendText}>Revisited</Text>
            </View>
            {routeClassification.outsideLines.length > 0 && (
              <View style={styles.legendItem}>
                <View style={[styles.legendDot, { backgroundColor: COLOR_OUTSIDE }]} />
                <Text style={styles.legendText}>Outside area</Text>
              </View>
            )}
          </View>
        )}
      </View>



      {/* Badge achievement modal */}
      <Modal visible={badgeModalVisible} transparent animationType="fade" onRequestClose={() => setBadgeModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>New Badge{newBadges.length > 1 ? 's' : ''} Unlocked! 🎉</Text>
            {newBadges.map((badge) => (
              <View key={badge.id} style={styles.badgeRow}>
                <Text style={styles.badgeEmoji}>{badge.emoji}</Text>
                <View style={styles.badgeTextCol}>
                  <Text style={styles.badgeName}>{badge.name}</Text>
                  <Text style={styles.badgeDesc}>{badgeDescription(badge, units)}</Text>
                </View>
              </View>
            ))}
            <TouchableOpacity style={styles.modalButton} onPress={() => { setBadgeModalVisible(false); }} testID="badge-continue-button">
              <Text style={styles.modalButtonText}>Continue</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </ScrollView>

    {/* Save / Discard (or Done / Share) stay on screen however long the summary is */}
    <View style={styles.footer}>
      {!saved ? (
        <View style={styles.unsavedActions}>
          <TouchableOpacity
            style={[styles.saveButton, saving && styles.saveButtonBusy]}
            onPress={handleSave}
            disabled={saving}
            activeOpacity={0.8}
            testID="save-run-button"
          >
            <Text style={styles.saveButtonText}>{saving ? 'Saving…' : 'Save Run'}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={handleDiscard} disabled={saving} activeOpacity={0.6} style={styles.discardButton} testID="discard-run-button">
            <Text style={styles.discardText}>Discard run</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={styles.buttonRow}>
          <TouchableOpacity style={styles.doneButton} onPress={handleDone} activeOpacity={0.8} testID="summary-done-button">
            <Text style={styles.doneButtonText}>Done</Text>
          </TouchableOpacity>
          {activeArea && (
            <TouchableOpacity style={styles.shareButton} onPress={() => setShowShareCard(true)} activeOpacity={0.8} testID="summary-share-button">
              <Text style={styles.shareButtonText}>📷  Share</Text>
            </TouchableOpacity>
          )}
        </View>
      )}
    </View>

    {activeArea && (
      <ShareCardModal
        visible={showShareCard}
        onClose={() => setShowShareCard(false)}
        area={activeArea}
        todayColoredIds={plan?.newlyCompleted ?? []}
        runCoverage={plan?.covered}
        coveredKm={coveredKm}
        units={units}
        earnedBadge={newBadges[newBadges.length - 1] ?? null}
      />
    )}

    {showConquest && activeArea && (
      <AreaConquestWebView
        areaName={activeArea.name}
        pct={conquestPct}
        onClose={() => setShowConquest(false)}
      />
    )}
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F5F5F5' },
  content: { paddingBottom: 24 },
  footer: { backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: '#EEEEEE', paddingTop: 12, paddingBottom: 6 },
  header: {
    backgroundColor: '#fff',
    paddingBottom: 20,
    paddingHorizontal: 24,
    alignItems: 'center',
    gap: 8,
  },
  headerLabel: { fontSize: 14, color: '#757575', fontWeight: '600', letterSpacing: 0.5 },
  nameBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1.5,
    borderColor: '#A7F3D0',
    backgroundColor: '#ECFDF5',
    borderRadius: 14,
    paddingHorizontal: 14,
    maxWidth: '90%',
  },
  nameBoxSaved: { borderColor: 'transparent', backgroundColor: 'transparent' },
  nameInput: {
    fontSize: 20,
    fontWeight: '700',
    color: '#1A1A1A',
    paddingVertical: 8,
    minWidth: 160,
    flexShrink: 1,
    textAlign: 'center',
  },
  renameHint: { fontSize: 12, color: '#047857', fontWeight: '600', marginTop: -2 },
  dateLabel: { fontSize: 13, color: '#757575' },
  notice: { fontSize: 12, color: '#8D6E00', backgroundColor: '#FFF8E1', borderRadius: 8, paddingVertical: 6, paddingHorizontal: 10, textAlign: 'center', overflow: 'hidden' },
  heroSection: {
    backgroundColor: '#fff',
    alignItems: 'center',
    paddingVertical: 28,
    marginTop: 1,
  },
  heroValue: { fontSize: 72, fontWeight: '800', color: '#1A1A1A', letterSpacing: -2 },
  heroUnit: { fontSize: 16, color: '#757575', fontWeight: '600', marginTop: -4 },
  statsRow: {
    flexDirection: 'row',
    backgroundColor: '#fff',
    paddingVertical: 20,
    paddingHorizontal: 24,
    marginTop: 1,
  },
  stat: { flex: 1, alignItems: 'center', gap: 4 },
  statDivider: { width: 1, backgroundColor: '#E0E0E0', marginVertical: 4 },
  statValue: { fontSize: 24, fontWeight: '700', color: '#1A1A1A' },
  statLabel: { fontSize: 12, color: '#757575', letterSpacing: 0.5 },
  stoppedNote: { fontSize: 12, color: '#757575', textAlign: 'center', marginTop: 6 },
  progressCard: {
    backgroundColor: '#ECFDF5',
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    gap: 8,
  },
  progressTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  progressArea: { flex: 1, fontSize: 15, fontWeight: '700', color: '#065F46' },
  progressPct: { fontSize: 15, fontWeight: '800', color: '#065F46' },
  progressTrack: { flexDirection: 'row', height: 6, borderRadius: 3, backgroundColor: '#A7F3D0', overflow: 'hidden' },
  progressBefore: { height: 6, backgroundColor: '#10B981' },
  progressGain: { height: 6, backgroundColor: COLOR_NEW },
  progressText: { fontSize: 14, fontWeight: '600', color: COLOR_OVERLAP },
  mapContainer: { height: 240, marginTop: 12, marginHorizontal: 16, borderRadius: 16, overflow: 'hidden' },
  map: { flex: 1 },
  legend: {
    position: 'absolute',
    bottom: 8,
    right: 8,
    backgroundColor: 'rgba(255,255,255,0.92)',
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 10,
    gap: 4,
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendDot: { width: 10, height: 10, borderRadius: 5 },
  legendText: { fontSize: 11, fontWeight: '600', color: '#1A1A1A' },
  unsavedActions: { marginHorizontal: 24 },
  saveButton: {
    backgroundColor: '#10B981',
    paddingVertical: 16,
    borderRadius: 28,
    alignItems: 'center',
  },
  saveButtonBusy: { backgroundColor: '#6EE7B7' },
  saveButtonText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  discardButton: { alignItems: 'center', paddingVertical: 12 },
  discardText: { fontSize: 14, fontWeight: '600', color: '#C62828' },
  buttonRow: {
    flexDirection: 'row',
    marginHorizontal: 24,
    marginBottom: 8,
    gap: 12,
  },
  doneButton: {
    flex: 1,
    backgroundColor: '#10B981',
    paddingVertical: 16,
    borderRadius: 28,
    alignItems: 'center',
  },
  doneButtonText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  shareButton: {
    flex: 1,
    paddingVertical: 16,
    borderRadius: 28,
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#E0E0E0',
  },
  shareButtonText: { color: '#555', fontSize: 15, fontWeight: '600' },
  // Badge modal
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 32,
  },
  modalCard: {
    backgroundColor: '#fff',
    borderRadius: 24,
    padding: 28,
    width: '100%',
    gap: 16,
    alignItems: 'center',
  },
  modalTitle: { fontSize: 20, fontWeight: '800', color: '#1A1A1A', textAlign: 'center' },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: 16, width: '100%' },
  badgeTextCol: { flex: 1 },
  badgeEmoji: { fontSize: 48 },
  badgeName: { fontSize: 17, fontWeight: '700', color: '#1A1A1A' },
  badgeDesc: { fontSize: 13, color: '#757575', marginTop: 2 },
  modalButton: {
    backgroundColor: '#10B981',
    borderRadius: 20,
    paddingVertical: 14,
    paddingHorizontal: 48,
    marginTop: 4,
  },
  modalButtonText: { color: '#fff', fontSize: 16, fontWeight: '700' },
});
