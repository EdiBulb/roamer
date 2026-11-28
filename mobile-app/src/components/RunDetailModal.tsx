import { useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, StyleProp, StyleSheet, Text, TextInput, TouchableOpacity, View, ViewStyle } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLOR_OVERLAP } from '../constants';
import { Area, RunRecord } from '../types';
import { updateRunMemo } from '../services/storage';
import { Units, distanceUnit, formatDistance, formatDuration, formatPace, formatStreetLength, paceUnit } from '../utils/format';
import { gpsLogFileFor } from '../services/gpsLog';
import * as Sharing from 'expo-sharing';
import { RunMap, RUN_MAP_COLORS } from './RunMap';
import { ShareCardModal } from './ShareCardModal';

interface Props {
  record: RunRecord | null;
  units: Units;
  // The area the run was in, if it still exists: its streets are drawn on the map and it is
  // what the share card shows.
  area?: Area | null;
  onClose: () => void;
  onMemoSaved: (id: string, memo: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  });
}

export function RunDetailModal({ record, units, area, onClose, onMemoSaved, onRename, onDelete }: Props) {
  const insets = useSafeAreaInsets();
  const [editName, setEditName] = useState(record?.name ?? '');
  const [memo, setMemo] = useState(record?.memo ?? '');
  const [notesEditing, setNotesEditing] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showFullMap, setShowFullMap] = useState(false);
  const [showShareCard, setShowShareCard] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const nameDirty = editName.trim() !== record?.name && editName.trim().length > 0;

  if (!record) return null;

  const areaName = area?.name;
  const hasMap = (record.routeCoordinates?.length ?? 0) >= 1;
  // The run belonged to an area that is no longer there.
  const areaGone = !!record.areaId && !area;

  const streets = record.coloredSegmentIds?.length ?? 0;
  const streetsText = streets > 0 ? `${streets} street${streets !== 1 ? 's' : ''} completed` : '';
  // Runs saved by older versions only know how many streets they completed.
  const paintedText = record.paintedM !== undefined
    ? (record.paintedM >= 1 ? `${formatStreetLength(record.paintedM, units)} of new street painted${streetsText ? ` · ${streetsText}` : ''}` : '')
    : streetsText;

  // The raw GPS log of this run, if it was recorded — for looking into a distance or a street
  // that does not look right.
  const gpsLog = gpsLogFileFor(record.id);
  async function handleExportLog() {
    if (!gpsLog) return;
    try {
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(gpsLog.uri, { mimeType: 'application/json', dialogTitle: 'Export GPS log' });
      }
    } catch (e) {
      console.error('[RunDetail] export failed:', e);
    }
  }

  function handleSaveName() {
    const trimmed = editName.trim();
    if (!trimmed || trimmed === record!.name) return;
    onRename(record!.id, trimmed);
  }

  async function handleSaveMemo() {
    await updateRunMemo(record!.id, memo);
    onMemoSaved(record!.id, memo);
    onClose();
  }

  function handleDelete() {
    setShowDeleteModal(true);
  }

  // Closing with a changed note saves it — a note typed and then closed with ✕ or the
  // back button used to be dropped without warning.
  async function handleClose() {
    if (memo !== (record!.memo ?? '')) {
      await updateRunMemo(record!.id, memo);
      onMemoSaved(record!.id, memo);
    }
    onClose();
  }

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={handleClose}>
      <SafeAreaView style={styles.container}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.keyboardView}>
        {/* Header */}
        <View style={styles.header}>
          <TouchableOpacity style={styles.closeBtn} onPress={handleClose} activeOpacity={0.7} testID="run-detail-close">
            <Text style={styles.closeBtnText}>✕</Text>
          </TouchableOpacity>
          <View style={styles.headerCenter}>
            <View style={styles.nameRow}>
              <TextInput
                style={styles.runName}
                value={editName}
                onChangeText={setEditName}
                onSubmitEditing={handleSaveName}
                onBlur={handleSaveName}
                returnKeyType="done"
                selectTextOnFocus
                numberOfLines={1}
              />
              {nameDirty && (
                <TouchableOpacity style={styles.nameSaveBtn} onPress={handleSaveName} activeOpacity={0.7}>
                  <Text style={styles.nameSaveBtnText}>Save</Text>
                </TouchableOpacity>
              )}
            </View>
            <Text style={styles.runDate}>{formatDate(record.date)}</Text>
            {areaName && <Text style={styles.runArea}>📍 {areaName}</Text>}
          </View>
        </View>

        <ScrollView
          ref={scrollRef}
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          automaticallyAdjustKeyboardInsets={true}
          keyboardShouldPersistTaps="handled"
        >
          {/* Map — a still picture here (it sits in a scrolling page); tapping it opens the
              same map full-screen, where it can be dragged and zoomed. */}
          <View style={styles.mapContainer}>
            <RunMap record={record} area={area} style={styles.map} />
            {hasMap && (
              <TouchableOpacity
                style={StyleSheet.absoluteFill}
                onPress={() => setShowFullMap(true)}
                activeOpacity={0.9}
                accessibilityLabel="Open the map full screen"
                testID="run-map-expand"
              >
                <View style={styles.mapExpandChip}>
                  <Text style={styles.mapExpandChipText}>⤢  Tap to zoom</Text>
                </View>
              </TouchableOpacity>
            )}
          </View>
          {hasMap && area && <MapLegend style={styles.legendInline} />}

          {/* Stats */}
          <View style={styles.statsCard}>
            <View style={styles.statItem}>
              <Text style={styles.statValue}>{formatDistance(record.distanceKm, units)}</Text>
              <Text style={styles.statLabel}>{distanceUnit(units)}</Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.statItem}>
              <Text style={styles.statValue}>{formatDuration(record.elapsedSeconds)}</Text>
              <Text style={styles.statLabel}>time</Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.statItem}>
              <Text style={styles.statValue}>{formatPace(record.distanceKm, record.elapsedSeconds, units)}</Text>
              <Text style={styles.statLabel}>{paceUnit(units)}</Text>
            </View>
          </View>
          {/* Saved only when auto-pause took time off for standing still. */}
          {record.totalSeconds != null && record.totalSeconds > record.elapsedSeconds && (
            <Text style={styles.stoppedNote} testID="detail-stopped-note">
              {formatDuration(record.totalSeconds - record.elapsedSeconds)} standing still not counted · {formatDuration(record.totalSeconds)} in total
            </Text>
          )}

          {/* New streets badge */}
          {paintedText && (
            <View style={styles.streetsBadge}>
              <Text style={styles.streetsBadgeText}>🗺️ {paintedText}</Text>
            </View>
          )}

          {/* Share — the card shows the run's area, so it needs the area to still exist */}
          {area && (
            <TouchableOpacity style={styles.shareBtn} onPress={() => setShowShareCard(true)} activeOpacity={0.8} testID="share-run-button">
              <Text style={styles.shareBtnText}>📷  Share this run</Text>
            </TouchableOpacity>
          )}
          {areaGone && (
            <Text style={styles.areaGoneNote} testID="area-gone-note">
              The area this run was in has been deleted, so its streets are not shown and there is no card to share.
            </Text>
          )}

          {/* Memo */}
          <View style={styles.memoCard}>
            <Text style={styles.memoTitle}>Notes</Text>
            <TextInput
              style={styles.memoInput}
              value={memo}
              onChangeText={setMemo}
              placeholder="How did this run feel? Anything memorable?"
              placeholderTextColor="#BDBDBD"
              multiline
              numberOfLines={4}
              textAlignVertical="top"
              onFocus={() => setNotesEditing(true)}
              onBlur={() => setNotesEditing(false)}
            />
            <TouchableOpacity style={styles.memoSaveBtn} onPress={handleSaveMemo} activeOpacity={0.8} testID="save-note-button">
              <Text style={styles.memoSaveBtnText}>Save Note</Text>
            </TouchableOpacity>
          </View>

          {/* GPS log */}
          {!notesEditing && gpsLog && (
            <TouchableOpacity style={styles.exportBtn} onPress={handleExportLog} activeOpacity={0.7} testID="export-gps-log-button">
              <Text style={styles.exportBtnText}>Export GPS log</Text>
            </TouchableOpacity>
          )}

          {/* Delete */}
          {!notesEditing && (
            <TouchableOpacity style={styles.deleteBtn} onPress={handleDelete} activeOpacity={0.8} testID="delete-run-button">
              <Text style={styles.deleteBtnText}>Delete Run</Text>
            </TouchableOpacity>
          )}
        </ScrollView>
        </KeyboardAvoidingView>

        {/* Full-screen map */}
        <Modal visible={showFullMap} animationType="fade" onRequestClose={() => setShowFullMap(false)}>
          <View style={styles.fullMap}>
            {showFullMap && <RunMap record={record} area={area} interactive style={StyleSheet.absoluteFill} />}
            <View style={[styles.fullMapTop, { top: insets.top + 12 }]} pointerEvents="box-none">
              <TouchableOpacity
                style={styles.fullMapClose}
                onPress={() => setShowFullMap(false)}
                activeOpacity={0.8}
                accessibilityLabel="Close the map"
                testID="run-map-close"
              >
                <Text style={styles.fullMapCloseText}>✕</Text>
              </TouchableOpacity>
              {area && <MapLegend style={styles.legendFloating} />}
            </View>
          </View>
        </Modal>

        {area && (
          <ShareCardModal
            visible={showShareCard}
            onClose={() => setShowShareCard(false)}
            area={area}
            todayColoredIds={record.coloredSegmentIds ?? []}
            coveredKm={record.distanceKm}
            units={units}
            pastRun={{ date: record.date, paintedM: record.paintedM ?? 0 }}
          />
        )}

        <Modal visible={showDeleteModal} transparent animationType="fade" onRequestClose={() => setShowDeleteModal(false)}>
          <View style={styles.deleteBackdrop}>
            <View style={styles.deleteCard}>
              <Text style={styles.deleteCardIcon}>🗑️</Text>
              <Text style={styles.deleteCardTitle}>Delete this run?</Text>
              <Text style={styles.deleteCardName}>{record.name}</Text>
              <Text style={styles.deleteCardSub}>{areaName ? `Streets painted only by this run will be un-painted in ${areaName}. ` : ''}This can't be undone.</Text>
              <TouchableOpacity
                style={styles.deleteCardConfirm}
                testID="confirm-delete-run-button"
                onPress={() => { setShowDeleteModal(false); onDelete(record.id); onClose(); }}
                activeOpacity={0.8}
              >
                <Text style={styles.deleteCardConfirmText}>Delete Run</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => setShowDeleteModal(false)} activeOpacity={0.7}>
                <Text style={styles.deleteCardCancel}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>
      </SafeAreaView>
    </Modal>
  );
}

// What the colours on the run map mean.
function MapLegend({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.legend, style]}>
      <View style={styles.legendItem}>
        <View style={[styles.legendLine, styles.legendLinePainted]} />
        <Text style={styles.legendText}>Covered on this run</Text>
      </View>
      <View style={styles.legendItem}>
        <View style={[styles.legendLine, styles.legendLineRoute]} />
        <Text style={styles.legendText}>Your route</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F5F5F5' },
  keyboardView: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fff',
    paddingTop: 16,
    paddingBottom: 14,
    paddingHorizontal: 20,
    borderBottomWidth: 1,
    borderBottomColor: '#F0F0F0',
    gap: 12,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#F0F0F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtnText: { fontSize: 14, fontWeight: '700', color: '#555' },
  headerCenter: { flex: 1, gap: 2 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  runName: {
    flex: 1,
    fontSize: 18,
    fontWeight: '800',
    color: '#1A1A1A',
    padding: 0,
  },
  nameSaveBtn: {
    backgroundColor: '#4CAF50',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  nameSaveBtnText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  runDate: { fontSize: 12, color: '#757575' },
  runArea: { fontSize: 12, color: '#888', marginTop: 2 },
  scroll: { flex: 1 },
  scrollContent: { paddingBottom: 40 },
  mapContainer: {
    height: 280,
    margin: 16,
    borderRadius: 18,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 10,
    elevation: 4,
  },
  map: { width: '100%', height: '100%' },
  mapExpandChip: {
    position: 'absolute',
    top: 10,
    right: 10,
    backgroundColor: 'rgba(26,26,26,0.72)',
    borderRadius: 12,
    paddingVertical: 5,
    paddingHorizontal: 10,
  },
  mapExpandChipText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  legend: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  legendInline: { marginHorizontal: 20, marginTop: -6, marginBottom: 10 },
  legendFloating: {
    backgroundColor: 'rgba(255,255,255,0.94)',
    borderRadius: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    elevation: 3,
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendLine: { width: 18, height: 2, borderRadius: 2 },
  legendLinePainted: { height: 4, backgroundColor: RUN_MAP_COLORS.painted },
  legendLineRoute: { backgroundColor: RUN_MAP_COLORS.route },
  legendText: { fontSize: 12, color: '#555', fontWeight: '600' },
  fullMap: { flex: 1, backgroundColor: '#EEF1F4' },
  fullMapTop: { position: 'absolute', left: 12, right: 12, flexDirection: 'row', alignItems: 'center', gap: 10 },
  fullMapClose: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
  },
  fullMapCloseText: { fontSize: 15, fontWeight: '700', color: '#333' },
  shareBtn: {
    backgroundColor: '#fff',
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#1A1A1A',
  },
  shareBtnText: { color: '#1A1A1A', fontSize: 15, fontWeight: '700' },
  areaGoneNote: { marginHorizontal: 20, marginTop: 12, fontSize: 13, color: '#757575', lineHeight: 18, textAlign: 'center' },
  statsCard: {
    flexDirection: 'row',
    backgroundColor: '#fff',
    marginHorizontal: 16,
    borderRadius: 16,
    paddingVertical: 20,
    paddingHorizontal: 12,
  },
  statItem: { flex: 1, alignItems: 'center', gap: 4 },
  statDivider: { width: 1, backgroundColor: '#F0F0F0', marginVertical: 4 },
  statValue: { fontSize: 22, fontWeight: '800', color: '#1A1A1A' },
  statLabel: { fontSize: 11, color: '#757575', letterSpacing: 0.5, fontWeight: '500' },
  stoppedNote: { fontSize: 12, color: '#757575', textAlign: 'center', marginTop: -6 },
  streetsBadge: {
    backgroundColor: '#E8F5E9',
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  streetsBadgeText: { fontSize: 14, fontWeight: '600', color: COLOR_OVERLAP },
  memoCard: {
    backgroundColor: '#fff',
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 16,
    padding: 16,
    gap: 10,
  },
  memoTitle: { fontSize: 14, fontWeight: '700', color: '#888', letterSpacing: 0.3 },
  memoInput: {
    borderWidth: 1.5,
    borderColor: '#E8E8E8',
    borderRadius: 12,
    padding: 12,
    fontSize: 15,
    color: '#1A1A1A',
    minHeight: 100,
    lineHeight: 22,
  },
  memoSaveBtn: {
    backgroundColor: '#1A1A1A',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  memoSaveBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  exportBtn: { marginTop: 12, alignItems: 'center', paddingVertical: 8 },
  exportBtnText: { color: '#555', fontSize: 13, fontWeight: '600', textDecorationLine: 'underline' },
  deleteBtn: {
    marginTop: 8,
    marginBottom: 8,
    alignItems: 'center',
    paddingVertical: 10,
  },
  deleteBtnText: { color: '#C62828', fontSize: 14, fontWeight: '600' },
  deleteBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  deleteCard: {
    backgroundColor: '#fff',
    borderRadius: 24,
    paddingVertical: 32,
    paddingHorizontal: 28,
    width: '100%',
    alignItems: 'center',
    gap: 6,
  },
  deleteCardIcon: { fontSize: 32, marginBottom: 4 },
  deleteCardTitle: { fontSize: 20, fontWeight: '700', color: '#1A1A1A' },
  deleteCardName: { fontSize: 14, color: '#888', marginBottom: 2 },
  deleteCardSub: { fontSize: 13, color: '#757575', marginBottom: 8, textAlign: 'center' },
  deleteCardConfirm: {
    backgroundColor: '#E53935',
    paddingVertical: 14,
    borderRadius: 28,
    alignItems: 'center',
    width: '100%',
    marginTop: 4,
  },
  deleteCardConfirmText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  deleteCardCancel: { fontSize: 14, color: '#888', marginTop: 8 },
});
