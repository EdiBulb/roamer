import { useMemo, useRef, useState } from 'react';
import { Alert, Image, Linking, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { captureRef } from 'react-native-view-shot';
import * as MediaLibrary from 'expo-media-library';
import * as Sharing from 'expo-sharing';

import { MAPBOX_TOKEN, COLOR_NEW } from '../constants';
import { Area, Badge, CoverageMap } from '../types';
import { areaProgress, formatPercent } from '../utils/stats';
import { buildShareMapUrl } from '../utils/staticMap';
import { Units, distanceUnit, formatDistance, formatStreetLength } from '../utils/format';

interface Props {
  visible: boolean;
  onClose: () => void;
  area: Area;
  // Streets this run completed, and everything it covered.
  todayColoredIds: string[];
  runCoverage?: CoverageMap;
  coveredKm: number;
  units: Units;
  earnedBadge?: Badge | null;
}

const CARD_W = 300;
const CARD_H = Math.round(CARD_W * 16 / 9); // 533
const MAP_H = Math.round(CARD_H * 0.55);    // 293

export function ShareCardModal({ visible, onClose, area, todayColoredIds, runCoverage, coveredKm, units, earnedBadge }: Props) {
  const cardRef = useRef<View>(null);
  const [busy, setBusy] = useState(false);
  const insets = useSafeAreaInsets();

  const todayIdSet = useMemo(() => new Set(todayColoredIds), [todayColoredIds]);
  const existingSet = useMemo(() => new Set(area.coloredSegmentIds), [area]);

  // `area` is the area as it was before this run; what the run added comes in separately.
  const before = useMemo(() => areaProgress(area), [area]);
  const after = useMemo(() => areaProgress(area, runCoverage), [area, runCoverage]);
  const totalExplored = useMemo(
    () => new Set([...area.coloredSegmentIds, ...todayColoredIds]).size,
    [area, todayColoredIds],
  );
  const pct = Math.floor(after.fraction * 100 + 1e-9);
  const existingPct = Math.floor(before.fraction * 100 + 1e-9);
  const todayPct = Math.max(pct - existingPct, 0);
  const newM = Math.max(0, after.paintedM - before.paintedM);

  const mapUrl = useMemo(
    () => buildShareMapUrl(area.segments, existingSet, todayIdSet, { token: MAPBOX_TOKEN }),
    [area, existingSet, todayIdSet],
  );
  const dateStr = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

  async function doCapture(): Promise<string | null> {
    try {
      return await captureRef(cardRef, { format: 'png', quality: 1 });
    } catch {
      Alert.alert('Error', 'Could not capture card.');
      return null;
    }
  }

  async function handleSave() {
    setBusy(true);
    const uri = await doCapture();
    if (!uri) { setBusy(false); return; }
    try {
      // Write-only: the app only adds one image, it never reads the photo library. Asking for
      // full access made Android show "access music and audio" and "photos and videos" prompts.
      const { granted } = await MediaLibrary.requestPermissionsAsync(true);
      if (!granted) {
        Alert.alert('Permission needed', 'Allow Roamer to save images to your photos.', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Open Settings', onPress: () => Linking.openSettings() },
        ]);
        setBusy(false);
        return;
      }
      await MediaLibrary.saveToLibraryAsync(uri);
      Alert.alert('Saved! 🎉', 'Share card saved to your camera roll.');
    } catch (e) {
      console.error('[ShareCard] save failed:', e);
      Alert.alert("Couldn't save the image", 'Please try again.');
    }
    setBusy(false);
  }

  async function handleShare() {
    setBusy(true);
    const uri = await doCapture();
    if (!uri) { setBusy(false); return; }
    try {
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(uri, { mimeType: 'image/png', dialogTitle: 'Share your Roamer run!' });
      }
    } catch (e) {
      console.error('[ShareCard] share failed:', e);
      Alert.alert("Couldn't share the image", 'Please try again.');
    }
    setBusy(false);
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={styles.screen}>
        <StatusBar style="light" />

        <View style={[styles.topBar, { paddingTop: insets.top + 16 }]}>
          <Text style={styles.heading}>Share your run</Text>
          <TouchableOpacity onPress={onClose} activeOpacity={0.7} style={styles.closeBtn} testID="share-close-button">
            <Text style={styles.closeBtnText}>✕</Text>
          </TouchableOpacity>
        </View>

        {/* Card preview — only this View is captured */}
        <View style={styles.cardWrapper}>
          <View ref={cardRef} style={styles.card} collapsable={false}>

            {/* Map */}
            <View style={styles.mapWrap}>
              {mapUrl ? (
                <Image source={{ uri: mapUrl }} style={styles.mapImg} resizeMode="cover" />
              ) : (
                <View style={styles.mapImg} />
              )}
              <View style={styles.mapFade} pointerEvents="none" />
              <View style={styles.legend}>
                <View style={styles.legendItem}>
                  <View style={[styles.legendLine, { backgroundColor: '#4CAF50' }]} />
                  <Text style={styles.legendText}>EXPLORED</Text>
                </View>
                <View style={styles.legendItem}>
                  <View style={[styles.legendLine, { backgroundColor: COLOR_NEW }]} />
                  <Text style={styles.legendText}>TODAY</Text>
                </View>
              </View>
            </View>

            {/* Body */}
            <View style={styles.body}>
              <View>
                <Text style={styles.areaLabel}>{area.name.toUpperCase()}</Text>
                <Text style={styles.countText}>{formatStreetLength(after.paintedM, units)}{'\n'}of streets explored</Text>

                <View style={styles.progressRow}>
                  <Text style={styles.progressLabel}>{formatPercent(after.fraction)} of area · {totalExplored} street{totalExplored !== 1 ? 's' : ''} completed</Text>
                  {newM >= 1 && <Text style={styles.newTodayLabel}>+{formatStreetLength(newM, units)} today</Text>}
                </View>
                <View style={styles.progressBar}>
                  <View style={{ width: `${existingPct}%`, height: 3, backgroundColor: '#4CAF50' }} />
                  {todayPct > 0 && <View style={{ width: `${todayPct}%`, height: 3, backgroundColor: COLOR_NEW }} />}
                </View>
                <Text style={styles.dateText}>{formatDistance(coveredKm, units, 1)} {distanceUnit(units)} today · {dateStr}</Text>
              </View>

              <View style={styles.footer}>
                {earnedBadge && (
                  <View style={styles.badgePill}>
                    <Text style={styles.badgePillText}>{earnedBadge.emoji} {earnedBadge.name}</Text>
                    <Text style={styles.earnedLabel}> EARNED</Text>
                  </View>
                )}
                <Text style={styles.logoText}>ROAMER</Text>
              </View>
            </View>

          </View>
        </View>

        {/* Action buttons */}
        <View style={[styles.actions, { paddingBottom: insets.bottom + 16 }]}>
          <TouchableOpacity style={styles.saveBtn} onPress={handleSave} disabled={busy} activeOpacity={0.8} testID="share-save-button">
            <Text style={styles.saveBtnText}>💾  Save</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.shareBtn} onPress={handleShare} disabled={busy} activeOpacity={0.8}>
            <Text style={styles.shareBtnText}>Share  →</Text>
          </TouchableOpacity>
        </View>

      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#0a0a0b' },
  topBar: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingHorizontal: 20, paddingBottom: 16,
  },
  heading: { fontSize: 16, fontWeight: '700', color: '#fff' },
  closeBtn: { width: 32, height: 32, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center' },
  closeBtnText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  cardWrapper: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  card: {
    width: CARD_W,
    height: CARD_H,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#0a0a0b',
  },
  mapWrap: { height: MAP_H, position: 'relative' },
  mapImg: { width: '100%', height: '100%', backgroundColor: '#111' },
  mapFade: {
    position: 'absolute', bottom: 0, left: 0, right: 0, height: 64,
    backgroundColor: 'rgba(10,10,11,0.88)',
  },
  legend: { position: 'absolute', top: 12, left: 12, flexDirection: 'row', gap: 10 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  legendLine: { width: 10, height: 2, borderRadius: 1 },
  legendText: { fontSize: 8, fontWeight: '500', letterSpacing: 0.8, color: 'rgba(255,255,255,0.44)' },
  body: { flex: 1, padding: 16, paddingTop: 10, justifyContent: 'space-between' },
  areaLabel: { fontSize: 8.5, fontWeight: '500', letterSpacing: 2.5, color: 'rgba(255,255,255,0.38)', textTransform: 'uppercase' },
  countText: { fontSize: 26, fontWeight: '800', letterSpacing: -0.5, color: '#fff', lineHeight: 29, marginTop: 6 },
  progressRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 },
  progressLabel: { fontSize: 9, color: 'rgba(255,255,255,0.52)', letterSpacing: 0.2 },
  newTodayLabel: { fontSize: 9, color: '#4CAF50', fontWeight: '600' },
  progressBar: {
    flexDirection: 'row', height: 3,
    backgroundColor: 'rgba(255,255,255,0.1)', borderRadius: 2, overflow: 'hidden', marginTop: 5,
  },
  dateText: { fontSize: 9.5, color: 'rgba(255,255,255,0.46)', marginTop: 8 },
  footer: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  badgePill: {
    flexDirection: 'row', alignItems: 'center',
    borderWidth: 1, borderColor: 'rgba(255,107,107,0.42)', borderRadius: 999,
    paddingVertical: 4, paddingHorizontal: 9,
  },
  badgePillText: { fontSize: 9.5, fontWeight: '600', color: COLOR_NEW },
  earnedLabel: { fontSize: 8, color: 'rgba(255,255,255,0.34)', letterSpacing: 0.5 },
  logoText: { fontSize: 10, fontWeight: '800', letterSpacing: 3.5, color: '#fff' },
  actions: { flexDirection: 'row', paddingHorizontal: 20, paddingBottom: 16, gap: 10 },
  saveBtn: { flex: 1, backgroundColor: '#fff', borderRadius: 14, paddingVertical: 14, alignItems: 'center' },
  saveBtnText: { fontSize: 15, fontWeight: '700', color: '#0a0a0b', textAlign: 'center' },
  shareBtn: {
    flex: 1, backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: 14, paddingVertical: 14,
    alignItems: 'center', borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)',
  },
  shareBtnText: { fontSize: 15, fontWeight: '700', color: '#fff' },
});
