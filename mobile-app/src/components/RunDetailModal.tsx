import { useRef, useState } from 'react';
import { Image, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MAPBOX_TOKEN, COLOR_OVERLAP } from '../constants';
import { Coordinate, RunRecord } from '../types';
import { updateRunMemo } from '../services/storage';
import { Units, distanceUnit, formatDistance, formatDuration, formatPace, formatStreetLength, paceUnit } from '../utils/format';
import { splitAtGaps } from '../utils/geo';
import { gpsLogFileFor } from '../services/gpsLog';
import * as Sharing from 'expo-sharing';

interface Props {
  record: RunRecord | null;
  units: Units;
  areaName?: string;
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

function coordsToStr(coords: Coordinate[]): string {
  return coords.map(c => `[${c.longitude},${c.latitude}]`).join(',');
}

function sampleCoords(coords: Coordinate[], maxPoints: number): Coordinate[] {
  if (!coords || coords.length === 0) return [];
  if (coords.length <= maxPoints) return coords;
  const step = Math.floor(coords.length / maxPoints);
  const sampled = coords.filter((_, i) => i % step === 0);
  if (sampled[sampled.length - 1] !== coords[coords.length - 1]) sampled.push(coords[coords.length - 1]);
  return sampled;
}

function buildMapUrl(record: RunRecord): string | null {
  if (!record.routeCoordinates || record.routeCoordinates.length < 2) return null;
  const stretches = splitAtGaps(record.routeCoordinates).filter((s) => s.length >= 2);
  if (stretches.length === 0) return null;
  const total = stretches.reduce((n, s) => n + s.length, 0);
  const lines = stretches.map((s) => `[${coordsToStr(sampleCoords(s, Math.max(2, Math.round((100 * s.length) / total))))}]`);
  const geoJSON = `{"type":"Feature","properties":{"stroke":"#4CAF50","stroke-width":4},"geometry":{"type":"MultiLineString","coordinates":[${lines.join(',')}]}}`;
  return `https://api.mapbox.com/styles/v1/mapbox/streets-v12/static/geojson(${encodeURIComponent(geoJSON)})/auto/700x420@2x?padding=60&access_token=${MAPBOX_TOKEN}`;
}

export function RunDetailModal({ record, units, areaName, onClose, onMemoSaved, onRename, onDelete }: Props) {
  const [editName, setEditName] = useState(record?.name ?? '');
  const [memo, setMemo] = useState(record?.memo ?? '');
  const [notesEditing, setNotesEditing] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const nameDirty = editName.trim() !== record?.name && editName.trim().length > 0;

  if (!record) return null;

  const mapUrl = buildMapUrl(record);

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
          {/* Map */}
          <View style={styles.mapContainer}>
            {mapUrl ? (
              <Image source={{ uri: mapUrl }} style={styles.map} resizeMode="cover" />
            ) : (
              <View style={[styles.map, styles.mapPlaceholder]}>
                <Text style={styles.mapPlaceholderText}>No route data</Text>
              </View>
            )}
          </View>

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

          {/* New streets badge */}
          {paintedText && (
            <View style={styles.streetsBadge}>
              <Text style={styles.streetsBadgeText}>🗺️ {paintedText}</Text>
            </View>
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
  mapPlaceholder: { backgroundColor: '#E0E0E0', alignItems: 'center', justifyContent: 'center' },
  mapPlaceholderText: { color: '#9E9E9E', fontSize: 14 },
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
