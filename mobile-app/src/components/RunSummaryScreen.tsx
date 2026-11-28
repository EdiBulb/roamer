import { useMemo, useRef, useState } from 'react';
import { Alert, Modal, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import MapboxGL from '@rnmapbox/maps';
import { MAPBOX_TOKEN, COLOR_NEW, COLOR_OVERLAP, COLOR_OUTSIDE } from '../constants';
import { Area, Badge, Coordinate, RunRecord } from '../types';
import { saveRunRecord } from '../services/storage';
import { clearPendingRun } from '../services/bgTracking';
import { getNewlyEarnedBadges } from '../services/badges';
import { matchTraceToSegments } from '../services/matching';
import { getTotalColoredSegmentCount, setAreaConquered, updateAreaColoredSegments } from '../services/areaStorage';
import { classifyRouteCoordinates } from '../services/routeClassifier';
import { Units, distanceUnitLong, formatDistance, formatDuration, formatPace, paceUnit } from '../utils/format';
import { areaPercent, isConquered } from '../utils/stats';
import { ShareCardModal } from './ShareCardModal';
import { AreaConquestWebView } from './AreaConquestWebView';

MapboxGL.setAccessToken(MAPBOX_TOKEN);

interface Props {
  coveredKm: number;
  elapsedSeconds: number;
  units: Units;
  // Called after the run was saved and the user tapped Done.
  onHome: () => void;
  // Called when the user chooses to throw the run away instead of saving it.
  onDiscard: () => void;
  activeArea?: Area | null;
  gpsTrace: Coordinate[];
  liveColoredIds?: Set<string>;
  // Shown under the title when the run was brought back after the app was closed mid-run.
  notice?: string | null;
}

function defaultRunName(): string {
  const now = new Date();
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const day = days[now.getDay()];
  const hour = now.getHours();
  const period = hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : 'Evening';
  return `${day} ${period} Run`;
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

export function RunSummaryScreen({ coveredKm, elapsedSeconds, units, onHome, onDiscard, activeArea, gpsTrace, liveColoredIds, notice }: Props) {
  const runNameRef = useRef(defaultRunName());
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

  // Streets this run painted: what was painted live, plus anything the whole-trace check
  // catches that the live check missed. Worked out once, shown before saving and stored on save.
  const paintedIds = useMemo(() => {
    if (!activeArea || activeArea.segments.length === 0) return [];
    const matched = gpsTrace.length >= 2 ? matchTraceToSegments(gpsTrace, activeArea.segments) : [];
    return Array.from(new Set([...matched, ...(liveColoredIds ?? [])]));
  }, []);

  const progress = useMemo(() => {
    if (!activeArea || activeArea.segments.length === 0) return null;
    const already = new Set(activeArea.coloredSegmentIds);
    return {
      before: areaPercent(activeArea),
      after: areaPercent(activeArea, paintedIds),
      newStreets: paintedIds.filter((id) => !already.has(id)).length,
    };
  }, []);

  const routeClassification = useMemo(() => {
    if (!activeArea) return null;
    const preRunExplored = activeArea.segments.filter(s => activeArea.coloredSegmentIds.includes(s.id));
    return classifyRouteCoordinates(gpsTrace, preRunExplored, activeArea.center, activeArea.radiusKm, activeArea.polygon);
  }, []);

  const overlapGeoJSON = routeClassification ? toCollection(routeClassification.overlapLines) : null;
  const newTerritoryGeoJSON = routeClassification ? toCollection(routeClassification.newLines) : null;
  const outsideGeoJSON = routeClassification ? toCollection(routeClassification.outsideLines) : null;
  const plainRouteGeoJSON = !routeClassification ? toLineFeature(gpsTrace) : null;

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
      routeCoordinates: gpsTrace,
      newStreets: [],
      areaId: activeArea?.id,
      coloredSegmentIds: paintedIds,
    };

    const prevTotal = await getTotalColoredSegmentCount();

    let conqueredNow = false;
    if (activeArea && activeArea.segments.length > 0) {
      if (paintedIds.length > 0) await updateAreaColoredSegments(activeArea.id, paintedIds);
      if (!activeArea.conquered && isConquered(activeArea, paintedIds)) {
        await setAreaConquered(activeArea.id);
        conqueredNow = true;
      }
    }

    await saveRunRecord(record);
    // The run is now in history — drop the unsaved copy so it isn't restored on next launch.
    await clearPendingRun();

    const newTotal = await getTotalColoredSegmentCount();
    const earned = getNewlyEarnedBadges(prevTotal, newTotal);

    setSaved(true);
    if (conqueredNow && activeArea) {
      setConquestPct(areaPercent(activeArea, paintedIds));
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
        <TextInput
          style={styles.nameInput}
          defaultValue={runNameRef.current}
          onChangeText={(t) => { runNameRef.current = t; }}
          returnKeyType="done"
          selectTextOnFocus
          placeholder="Run name"
          editable={!saved}
          maxLength={40}
          testID="run-name-input"
        />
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

      {/* Area progress — the point of the run, so it is shown before saving too */}
      {activeArea && progress && (
        <View style={styles.progressCard} testID="area-progress">
          <View style={styles.progressTop}>
            <Text style={styles.progressArea} numberOfLines={1}>{activeArea.name}</Text>
            <Text style={styles.progressPct}>
              {progress.before === progress.after ? `${progress.after}%` : `${progress.before}% → ${progress.after}%`}
            </Text>
          </View>
          <View style={styles.progressTrack}>
            <View style={[styles.progressBefore, { width: `${progress.before}%` }]} />
            <View style={[styles.progressGain, { width: `${Math.max(progress.after - progress.before, 0)}%` }]} />
          </View>
          <Text style={styles.progressText}>
            {progress.newStreets > 0
              ? `🗺️ ${progress.newStreets} new street${progress.newStreets !== 1 ? 's' : ''} painted`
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
              <MapboxGL.LineLayer id="summary-line" style={{ lineColor: '#4CAF50', lineWidth: 4, lineJoin: 'round', lineCap: 'round' }} />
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
                  <Text style={styles.badgeDesc}>{badge.description}</Text>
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

    {activeArea && (
      <ShareCardModal
        visible={showShareCard}
        onClose={() => setShowShareCard(false)}
        area={activeArea}
        todayColoredIds={paintedIds}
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
  content: { paddingBottom: 40 },
  header: {
    backgroundColor: '#fff',
    paddingBottom: 20,
    paddingHorizontal: 24,
    alignItems: 'center',
    gap: 8,
  },
  headerLabel: { fontSize: 14, color: '#757575', fontWeight: '600', letterSpacing: 0.5 },
  nameInput: {
    fontSize: 20,
    fontWeight: '700',
    color: '#1A1A1A',
    borderBottomWidth: 2,
    borderBottomColor: '#4CAF50',
    paddingVertical: 4,
    minWidth: 200,
    textAlign: 'center',
  },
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
  progressCard: {
    backgroundColor: '#E8F5E9',
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    gap: 8,
  },
  progressTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  progressArea: { flex: 1, fontSize: 15, fontWeight: '700', color: '#1B5E20' },
  progressPct: { fontSize: 15, fontWeight: '800', color: '#1B5E20' },
  progressTrack: { flexDirection: 'row', height: 6, borderRadius: 3, backgroundColor: '#C8E6C9', overflow: 'hidden' },
  progressBefore: { height: 6, backgroundColor: '#4CAF50' },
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
  unsavedActions: { marginHorizontal: 24, marginTop: 24, marginBottom: 24, gap: 6 },
  saveButton: {
    backgroundColor: '#4CAF50',
    paddingVertical: 16,
    borderRadius: 28,
    alignItems: 'center',
  },
  saveButtonBusy: { backgroundColor: '#A5D6A7' },
  saveButtonText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  discardButton: { alignItems: 'center', paddingVertical: 12 },
  discardText: { fontSize: 14, fontWeight: '600', color: '#C62828' },
  buttonRow: {
    flexDirection: 'row',
    marginHorizontal: 24,
    marginTop: 24,
    marginBottom: 24,
    gap: 12,
  },
  doneButton: {
    flex: 1,
    backgroundColor: '#4CAF50',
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
    backgroundColor: '#4CAF50',
    borderRadius: 20,
    paddingVertical: 14,
    paddingHorizontal: 48,
    marginTop: 4,
  },
  modalButtonText: { color: '#fff', fontSize: 16, fontWeight: '700' },
});
