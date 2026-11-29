import { useState } from 'react';
import { Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SlideToResume } from './SlideToResume';
import { Units, distanceUnit, formatDistance, formatDuration, formatPace, formatPaceOfSpeed, formatStreetLength, paceUnit } from '../utils/format';
import { GpsSignal } from '../services/gpsFilter';

interface Props {
  coveredKm: number;
  elapsedSeconds: number;
  isPaused: boolean;
  units: Units;
  // Name of the area being run in, or null for a run without an area.
  areaName?: string | null;
  // What this run has added to the area so far: metres of street painted, and streets completed.
  // Ignored when there is no area.
  paintedM?: number;
  completedCount?: number;
  // The area's progress with this run included, e.g. "5.9%".
  areaPercent?: string | null;
  // Speed over the last few seconds of movement, m/s — null when there is none to show.
  currentSpeedMps?: number | null;
  // Auto-pause has stopped the clock because the runner is standing still.
  isStill?: boolean;
  gps?: GpsSignal;
  onPause: () => void;
  onResume: () => void;
  onFinish: () => void;
}

// What the runner is told when the signal is too poor to record properly. Nothing is said
// while it is good or merely fair — the dot's colour is enough.
const GPS_LOOK: Record<GpsSignal, { color: string; label: string; warning: string | null }> = {
  good: { color: '#059669', label: 'GPS good', warning: null },
  fair: { color: '#F9A825', label: 'GPS fair', warning: null },
  weak: { color: '#EF6C00', label: 'GPS weak', warning: 'Weak GPS — this stretch may not be recorded' },
  lost: { color: '#C62828', label: 'No GPS', warning: 'No GPS signal — recording picks up again when it returns' },
};

export function RunningScreen({
  coveredKm, elapsedSeconds, isPaused, units, areaName, paintedM = 0, completedCount = 0, areaPercent = null,
  currentSpeedMps = null, isStill = false, gps = 'good', onPause, onResume, onFinish,
}: Props) {
  const [showFinishModal, setShowFinishModal] = useState(false);
  const gpsLook = GPS_LOOK[gps];

  return (
    <View style={styles.card}>
      {/* Always visible when collapsed */}
      <View style={styles.sheetHeader}>
        <View style={styles.dragHandle} />
        <View style={styles.areaRow}>
          <Text style={styles.areaName} numberOfLines={1}>{areaName ?? 'Free run'}</Text>
          {areaName && areaPercent ? <Text style={styles.areaPercent} testID="area-percent">{areaPercent}</Text> : null}
        </View>
        {areaName && paintedM >= 1 ? (
          <Text style={styles.painted} testID="painted-count">
            {formatStreetLength(paintedM, units)} of new street painted
            {completedCount > 0 ? ` · ${completedCount} street${completedCount !== 1 ? 's' : ''} completed` : ''}
          </Text>
        ) : areaName ? (
          // Nothing new yet: at the start, or on streets already painted. Say what to do rather than "0 m".
          <Text style={styles.paintedMuted} testID="painted-count">Grey streets are new — run one to paint it</Text>
        ) : (
          <Text style={styles.paintedMuted}>No area selected — streets are not painted</Text>
        )}
        {!isPaused && (
          <View style={styles.gpsRow} testID="gps-signal">
            <View style={[styles.gpsDot, { backgroundColor: gpsLook.color }]} />
            <Text style={styles.gpsLabel}>{gpsLook.label}</Text>
          </View>
        )}
      </View>

      {isPaused && (
        <View style={styles.pausedBanner}>
          <Text style={styles.pausedText}>⏸  Paused</Text>
        </View>
      )}
      {!isPaused && isStill && (
        <View style={styles.pausedBanner} testID="auto-paused-banner">
          <Text style={styles.pausedText}>{coveredKm < 0.01 ? '⏱  The clock starts when you start moving' : '⏸  Auto-paused — standing still'}</Text>
        </View>
      )}
      {!isPaused && gpsLook.warning && (
        <View style={styles.gpsWarning} testID="gps-warning">
          <Text style={styles.gpsWarningText}>{gpsLook.warning}</Text>
        </View>
      )}

      <View style={styles.statsRow}>
        <View style={styles.statThird}>
          <Text style={styles.statValue} testID="stat-distance">{formatDistance(coveredKm, units)}</Text>
          <Text style={styles.statLabel}>{distanceUnit(units)} covered</Text>
        </View>
        <View style={styles.statDividerV} />
        <View style={styles.statThird}>
          <Text style={styles.statValue} testID="stat-time">{formatDuration(elapsedSeconds)}</Text>
          <Text style={styles.statLabel}>time</Text>
        </View>
        <View style={styles.statDividerV} />
        <View style={styles.statThird}>
          <Text style={styles.statValue} testID="stat-current-pace">{formatPaceOfSpeed(isStill ? null : currentSpeedMps, units)}</Text>
          <Text style={styles.statLabel}>pace now</Text>
        </View>
      </View>
      <Text style={styles.avgPace}>
        Average pace <Text style={styles.avgPaceValue} testID="stat-pace">{formatPace(coveredKm, elapsedSeconds, units)}</Text>{' '}<Text>{paceUnit(units)}</Text>
      </Text>

      {isPaused ? (
        <View style={styles.pausedActions}>
          <SlideToResume onResume={onResume} />
          <TouchableOpacity
            style={styles.finishButton}
            onPress={() => setShowFinishModal(true)}
            activeOpacity={0.8}
            testID="finish-run-button"
          >
            <Text style={styles.finishButtonText}>■  Finish Run</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <TouchableOpacity style={styles.pauseButton} onPress={onPause} activeOpacity={0.8} testID="pause-button">
          <Text style={styles.pauseButtonText}>⏸  Pause</Text>
        </TouchableOpacity>
      )}
      <Modal
        visible={showFinishModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowFinishModal(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>End your run?</Text>
            <Text style={styles.modalSubtitle}>You can review it before saving.</Text>
            <TouchableOpacity
              style={styles.modalKeepButton}
              onPress={() => setShowFinishModal(false)}
              activeOpacity={0.8}
              testID="keep-running-button"
            >
              <Text style={styles.modalKeepText}>Not yet</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.modalEndButton}
              onPress={() => { setShowFinishModal(false); onFinish(); }}
              activeOpacity={0.8}
              testID="confirm-end-run-button"
            >
              <Text style={styles.modalEndText}>End Run</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingTop: 12,
    paddingBottom: 32,
    paddingHorizontal: 24,
    gap: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -2 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 8,
    alignItems: 'center',
  },
  sheetHeader: {
    alignItems: 'center',
    width: '100%',
    gap: 4,
    paddingBottom: 4,
  },
  dragHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#D0D0D0',
    marginBottom: 4,
  },
  areaName: {
    fontSize: 16,
    fontWeight: '700',
    color: '#1A1A1A',
    letterSpacing: 0.3,
  },
  areaRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8, maxWidth: '100%' },
  areaPercent: { fontSize: 14, fontWeight: '700', color: '#047857' },
  painted: { fontSize: 13, fontWeight: '600', color: '#047857' },
  paintedMuted: { fontSize: 12, color: '#757575' },
  gpsRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  gpsDot: { width: 8, height: 8, borderRadius: 4 },
  gpsLabel: { fontSize: 11, color: '#757575', fontWeight: '600', letterSpacing: 0.3 },
  gpsWarning: { backgroundColor: '#FFF3E0', borderRadius: 12, paddingVertical: 8, paddingHorizontal: 14, width: '100%' },
  gpsWarningText: { color: '#BF360C', fontSize: 13, fontWeight: '600', textAlign: 'center' },
  avgPace: { fontSize: 13, color: '#757575', marginTop: -8 },
  avgPaceValue: { color: '#1A1A1A', fontWeight: '700' },
  pausedBanner: {
    backgroundColor: '#F5F5F5',
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 16,
    alignItems: 'center',
    width: '100%',
  },
  pausedText: {
    color: '#666',
    fontSize: 15,
    fontWeight: '600',
  },
  statsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
  },
  statThird: {
    width: '33.33%',
    alignItems: 'center',
    paddingVertical: 12,
    gap: 4,
  },
  statDividerV: {
    width: 1,
    height: 40,
    backgroundColor: '#E0E0E0',
    alignSelf: 'center',
  },
  statValue: {
    fontSize: 28,
    fontWeight: '700',
    color: '#1A1A1A',
  },
  statLabel: {
    fontSize: 12,
    color: '#757575',
    letterSpacing: 0.5,
  },
  pauseButton: {
    backgroundColor: '#0D1B2A',
    paddingVertical: 14,
    borderRadius: 28,
    alignItems: 'center',
    width: '100%',
  },
  pauseButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  pausedActions: {
    alignItems: 'center',
    gap: 12,
    width: '100%',
  },
  finishButton: {
    width: '100%',
    paddingVertical: 14,
    borderRadius: 28,
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#E53935',
  },
  finishButtonText: {
    fontSize: 16,
    fontWeight: '700',
    color: '#E53935',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  modalCard: {
    backgroundColor: '#fff',
    borderRadius: 24,
    paddingVertical: 32,
    paddingHorizontal: 28,
    width: '100%',
    alignItems: 'center',
    gap: 12,
  },
  modalTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: '#1A1A1A',
  },
  modalSubtitle: {
    fontSize: 14,
    color: '#757575',
    marginBottom: 8,
  },
  modalKeepButton: {
    backgroundColor: '#10B981',
    paddingVertical: 14,
    borderRadius: 28,
    alignItems: 'center',
    width: '100%',
  },
  modalKeepText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  modalEndButton: {
    paddingVertical: 14,
    borderRadius: 28,
    alignItems: 'center',
    width: '100%',
    borderWidth: 1.5,
    borderColor: '#E53935',
  },
  modalEndText: {
    color: '#E53935',
    fontSize: 16,
    fontWeight: '600',
  },
});
