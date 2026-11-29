import { useCallback, useState } from 'react';
import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Calendar, DateData } from 'react-native-calendars';
import { useFocusEffect } from '@react-navigation/native';
import { useRunHistory } from '../hooks/useRunHistory';
import { loadAreas, recalculateAreaColoredSegments } from '../services/areaStorage';
import { BADGES, badgeDescription, getNextBadge, totalPaintedKm } from '../services/badges';
import { SettingsButton } from '../components/SettingsButton';
import { RunDetailModal } from '../components/RunDetailModal';
import { useSettings } from '../hooks/useSettings';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { distanceUnit, formatDistance, formatDuration, formatStreetLength, formatTotalTime } from '../utils/format';
import { currentStreak, localDateKey, weeklyStreak } from '../utils/stats';
import { Area, RunRecord } from '../types';

const STAMP_IMG = require('../../assets/icons/icon-stamp.png');

// The calendar hands its own press handler to a custom day cell; the cell has to call it,
// or tapping a day does nothing.
function StampDay({ date, state, marking, onPress }: {
  date?: DateData;
  state?: string;
  marking?: { marked?: boolean; selected?: boolean };
  onPress?: (date?: DateData) => void;
}) {
  const isRanDay = marking?.marked;
  const isPicked = marking?.selected;
  const isToday = state === 'today';
  const isDisabled = state === 'disabled';

  return (
    <TouchableOpacity
      style={stampStyles.cell}
      onPress={() => onPress?.(date)}
      activeOpacity={0.6}
      hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
      accessibilityLabel={date ? `${date.dateString}${isRanDay ? ', has a run' : ''}` : undefined}
      testID={date ? `calendar-day-${date.dateString}` : undefined}
    >
      {isRanDay && (
        <Image source={STAMP_IMG} style={stampStyles.stamp} />
      )}
      {isPicked && <View style={stampStyles.pickedRing} />}
      <Text style={[
        stampStyles.dayText,
        isRanDay && stampStyles.dayTextStamped,
        isToday && !isRanDay && stampStyles.dayTextToday,
        isDisabled && stampStyles.dayTextDisabled,
      ]}>
        {date?.day}
      </Text>
    </TouchableOpacity>
  );
}

const stampStyles = StyleSheet.create({
  cell: {
    width: 36,
    height: 36,
  },
  stamp: {
    position: 'absolute',
    width: 60,
    height: 60,
    top: -9,
    left: -12,
    opacity: 0.88,
  },
  pickedRing: {
    position: 'absolute',
    top: -2,
    left: -2,
    right: -2,
    bottom: -2,
    borderRadius: 20,
    borderWidth: 2,
    borderColor: '#1A1A1A',
  },
  dayText: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    textAlign: 'center',
    textAlignVertical: 'center',
    fontSize: 14,
    fontWeight: '600',
    color: '#1A1A1A',
  },
  dayTextStamped: {
    color: '#fff',
    fontWeight: '800',
  },
  dayTextToday: {
    color: '#10B981',
    fontWeight: '800',
  },
  dayTextDisabled: {
    color: '#D0D0D0',
  },
});

export function CalendarScreen() {
  const { settings } = useSettings();
  const { history, refresh, removeRecord, renameRecord } = useRunHistory();
  const [badgeModalVisible, setBadgeModalVisible] = useState(false);
  const [areas, setAreas] = useState<Area[]>([]);
  // The day tapped on the calendar ("2026-11-29"), whose runs are listed under it.
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const [detailRecord, setDetailRecord] = useState<RunRecord | null>(null);
  const insets = useSafeAreaInsets();
  const units = settings.units;

  useFocusEffect(useCallback(() => {
    refresh();
    loadAreas().then(setAreas);
  }, [refresh]));

  // Badges go by the total length of street painted by the saved runs.
  const paintedKm = totalPaintedKm(history);
  const nextBadge = getNextBadge(paintedKm);
  const earnedCount = BADGES.filter((b) => paintedKm >= b.requiredKm).length;

  const markedDates = history.reduce<Record<string, { marked?: boolean; selected?: boolean }>>((acc, record) => {
    acc[localDateKey(new Date(record.date))] = { marked: true };
    return acc;
  }, {});
  if (pickedDay) markedDates[pickedDay] = { ...markedDates[pickedDay], selected: true };

  const pickedRuns = pickedDay
    ? history
        .filter((r) => localDateKey(new Date(r.date)) === pickedDay)
        .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
    : [];
  const pickedDayLabel = pickedDay
    ? (() => {
        const [y, m, d] = pickedDay.split('-').map(Number);
        return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
      })()
    : '';

  function handleMemoSaved(id: string, memo: string) {
    refresh();
    if (detailRecord?.id === id) setDetailRecord({ ...detailRecord, memo });
  }

  async function handleRename(id: string, name: string) {
    await renameRecord(id, name);
    refresh();
    if (detailRecord?.id === id) setDetailRecord({ ...detailRecord, name });
  }

  // Same as deleting from History: the area is worked out again from the runs that are left.
  async function handleDelete(id: string) {
    const record = history.find((r) => r.id === id);
    await removeRecord(id);
    if (record?.areaId) await recalculateAreaColoredSegments(record.areaId);
    refresh();
    loadAreas().then(setAreas);
  }

  // This month stats
  const now = new Date();
  const thisMonthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const monthHistory = history.filter((r) => {
    const d = new Date(r.date);
    const localMonthStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    return localMonthStr === thisMonthStr;
  });
  const monthRuns = monthHistory.length;
  const monthKm = monthHistory.reduce((sum, r) => sum + r.distanceKm, 0);
  const monthSeconds = monthHistory.reduce((sum, r) => sum + r.elapsedSeconds, 0);

  // All time stats
  const totalRuns = history.length;
  const totalKm = history.reduce((sum, r) => sum + r.distanceKm, 0);
  const totalSeconds = history.reduce((sum, r) => sum + r.elapsedSeconds, 0);
  const activeDays = new Set(history.map((r) => {
    const d = new Date(r.date);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })).size;

  const runDates = history.map((r) => new Date(r.date));
  const currentStreakDays = currentStreak(runDates);
  // Most runners do not run every day; weeks in a row is the streak that survives a rest day.
  const currentStreakWeeks = weeklyStreak(runDates);

  const monthName = now.toLocaleDateString('en-US', { month: 'long' });

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={[styles.header, { paddingTop: insets.top + 24 }]}>
        <View style={styles.headerTop}>
          <Text style={styles.title}>Stats</Text>
          <SettingsButton onDataRestored={refresh} testID="settings-button" />
        </View>
        <Text style={styles.subtitle}>Streaks, totals and badges</Text>
      </View>

      {/* This month stats */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>{monthName}</Text>
        <View style={styles.statsRow}>
          <View style={styles.stat}>
            <Text style={styles.statValue}>{monthRuns}</Text>
            <Text style={styles.statLabel}>Runs</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.stat}>
            <Text style={styles.statValue} testID="month-distance">{formatDistance(monthKm, units, 1)}</Text>
            <Text style={styles.statLabel}>{distanceUnit(units)}</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.stat}>
            <Text style={styles.statValue}>{formatTotalTime(monthSeconds)}</Text>
            <Text style={styles.statLabel}>Time</Text>
          </View>
        </View>
      </View>

      {/* Current streaks: days in a row, and weeks in a row */}
      {(currentStreakDays > 0 || currentStreakWeeks > 0) && (
        <View style={styles.streakRow}>
          {currentStreakDays > 0 && (
            <View style={styles.streakBadge} testID="streak-days">
              <Text style={styles.streakLabel}>CURRENT STREAK</Text>
              <Text style={styles.streakText}>🔥 {currentStreakDays} day{currentStreakDays !== 1 ? 's' : ''}</Text>
            </View>
          )}
          {currentStreakWeeks > 0 && (
            <View style={styles.streakBadge} testID="streak-weeks">
              <Text style={styles.streakLabel}>WEEKS IN A ROW</Text>
              <Text style={styles.streakText}>📅 {currentStreakWeeks} week{currentStreakWeeks !== 1 ? 's' : ''}</Text>
            </View>
          )}
        </View>
      )}

      {/* Calendar */}
      <Calendar
        markedDates={markedDates}
        dayComponent={StampDay}
        onDayPress={(day) => setPickedDay((current) => (current === day.dateString ? null : day.dateString))}
        firstDay={1}
        theme={{
          arrowColor: '#10B981',
          textMonthFontWeight: '800',
          textMonthFontSize: 16,
          calendarBackground: '#fff',
          textSectionTitleColor: '#757575',
        }}
        style={styles.calendar}
      />
      {!pickedDay && history.length > 0 && (
        <Text style={styles.calendarHint}>Tap a day to see its runs</Text>
      )}

      {/* The runs of the day that was tapped */}
      {pickedDay && (
        <View style={styles.section} testID="day-runs">
          <Text style={styles.sectionTitle}>{pickedDayLabel}</Text>
          {pickedRuns.length === 0 ? (
            <Text style={styles.dayEmpty}>No runs on this day.</Text>
          ) : (
            pickedRuns.map((run) => (
              <TouchableOpacity
                key={run.id}
                style={styles.dayRun}
                onPress={() => setDetailRecord(run)}
                activeOpacity={0.7}
                testID="day-run-row"
              >
                <View style={styles.dayRunText}>
                  <Text style={styles.dayRunName} numberOfLines={1}>{run.name}</Text>
                  <Text style={styles.dayRunMeta}>
                    {new Date(run.date).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                    {' · '}{formatDistance(run.distanceKm, units)} {distanceUnit(units)}
                    {' · '}{formatDuration(run.elapsedSeconds)}
                  </Text>
                </View>
                <Text style={styles.dayRunChevron}>›</Text>
              </TouchableOpacity>
            ))
          )}
        </View>
      )}

      {/* All time stats */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>All Time</Text>
        <View style={styles.statsRow}>
          <View style={styles.stat}>
            <Text style={styles.statValue}>{totalRuns}</Text>
            <Text style={styles.statLabel}>Runs</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.stat}>
            <Text style={styles.statValue}>{formatDistance(totalKm, units, 1)}</Text>
            <Text style={styles.statLabel}>{distanceUnit(units)}</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.stat}>
            <Text style={styles.statValue}>{formatTotalTime(totalSeconds)}</Text>
            <Text style={styles.statLabel}>Time</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.stat}>
            <Text style={styles.statValue}>{activeDays}</Text>
            <Text style={styles.statLabel}>Days</Text>
          </View>
        </View>

        <TouchableOpacity style={styles.badgeButton} onPress={() => setBadgeModalVisible(true)} activeOpacity={0.8} testID="badges-button">
          <Text style={styles.badgeButtonText}>🏅 View My Badges · {earnedCount} of {BADGES.length}</Text>
        </TouchableOpacity>
      </View>



      {detailRecord && (
        <RunDetailModal
          record={detailRecord}
          units={units}
          area={areas.find((a) => a.id === detailRecord.areaId) ?? null}
          onClose={() => setDetailRecord(null)}
          onMemoSaved={handleMemoSaved}
          onRename={handleRename}
          onDelete={handleDelete}
        />
      )}

      {/* Badge window. The dimmed background closes it; touches on the card itself (a badge, the
          list) do not - they used to fall through to the background and close it. */}
      <Modal visible={badgeModalVisible} transparent animationType="fade" onRequestClose={() => setBadgeModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setBadgeModalVisible(false)} accessibilityLabel="Close badges" />
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>My Badges</Text>
            <Text style={styles.modalSub}>{earnedCount} of {BADGES.length} earned</Text>
            <Text style={styles.modalStreets} testID="badges-total">
              {formatStreetLength(paintedKm * 1000, units)} of street painted
              {nextBadge ? ` · ${formatStreetLength((nextBadge.requiredKm - paintedKm) * 1000, units)} to go for ${nextBadge.name}` : ''}
            </Text>
            <ScrollView style={styles.badgeList} contentContainerStyle={styles.badgeListContent} showsVerticalScrollIndicator={false}>
              {BADGES.map((badge, index) => {
                const earned = paintedKm >= badge.requiredKm;
                const isNext = nextBadge?.id === badge.id;
                // How far along the next badge is, counted from the one before it.
                const from = index === 0 ? 0 : BADGES[index - 1].requiredKm;
                const share = Math.max(0, Math.min(1, (paintedKm - from) / (badge.requiredKm - from)));
                return (
                  <View
                    key={badge.id}
                    style={[styles.badgeRow, earned && styles.badgeRowEarned, isNext && styles.badgeRowNext]}
                    testID={earned ? 'badge-earned' : isNext ? 'badge-next' : 'badge-locked'}
                  >
                    <View style={[styles.badgeIcon, !earned && styles.badgeIconLocked]}>
                      <Text style={[styles.badgeEmoji, !earned && !isNext && styles.badgeEmojiLocked]}>{badge.emoji}</Text>
                    </View>
                    <View style={styles.badgeInfo}>
                      <Text style={[styles.badgeName, !earned && !isNext && styles.badgeNameLocked]}>{badge.name}</Text>
                      <Text style={styles.badgeDesc}>{badgeDescription(badge, units)}</Text>
                      {isNext && (
                        <View style={styles.badgeBar}>
                          <View style={[styles.badgeBarFill, { width: `${share * 100}%` }]} />
                        </View>
                      )}
                    </View>
                    {earned ? (
                      <Ionicons name="checkmark-circle" size={22} color="#10B981" />
                    ) : isNext ? (
                      <Text style={styles.badgePct}>{Math.floor(share * 100)}%</Text>
                    ) : (
                      <Ionicons name="lock-closed" size={16} color="#BDBDBD" />
                    )}
                  </View>
                );
              })}
            </ScrollView>
            <TouchableOpacity style={styles.modalClose} onPress={() => setBadgeModalVisible(false)} testID="badges-close-button">
              <Text style={styles.modalCloseText}>Close</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F5F5F5' },
  content: { paddingBottom: 40 },
  header: {
    backgroundColor: '#fff',
    paddingBottom: 20,
    paddingHorizontal: 24,
    borderBottomWidth: 1,
    borderBottomColor: '#F0F0F0',
  },
  headerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: { fontSize: 28, fontWeight: '800', color: '#1A1A1A' },
  subtitle: { fontSize: 14, color: '#757575', marginTop: 4 },
  section: {
    backgroundColor: '#fff',
    margin: 16,
    marginBottom: 0,
    borderRadius: 16,
    padding: 20,
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#757575',
    letterSpacing: 1,
    marginBottom: 16,
    textTransform: 'uppercase',
  },
  calendar: {
    margin: 16,
    marginBottom: 0,
    borderRadius: 16,
    overflow: 'hidden',
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
  },
  statsRow: { flexDirection: 'row', alignItems: 'center' },
  stat: { flex: 1, alignItems: 'center', gap: 4 },
  statDivider: { width: 1, height: 40, backgroundColor: '#E0E0E0' },
  statValue: { fontSize: 24, fontWeight: '700', color: '#1A1A1A' },
  statLabel: { fontSize: 12, color: '#888', letterSpacing: 0.5 },
  streakRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 12,
    marginTop: 12,
    marginBottom: 4,
    paddingHorizontal: 16,
  },
  streakBadge: {
    alignItems: 'center',
    backgroundColor: '#FFF3E0',
    borderRadius: 20,
    paddingVertical: 12,
    paddingHorizontal: 22,
    borderWidth: 1,
    borderColor: '#FFB74D',
    gap: 4,
  },
  calendarHint: { fontSize: 12, color: '#757575', textAlign: 'center', marginTop: 8 },
  dayEmpty: { fontSize: 14, color: '#757575' },
  dayRun: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: '#F0F0F0',
  },
  dayRunText: { flex: 1, gap: 2 },
  dayRunName: { fontSize: 15, fontWeight: '700', color: '#1A1A1A' },
  dayRunMeta: { fontSize: 13, color: '#757575' },
  dayRunChevron: { fontSize: 22, color: '#9E9E9E', paddingLeft: 12 },
  streakText: { fontSize: 22, fontWeight: '800', color: '#E65100' },
  streakLabel: { fontSize: 11, fontWeight: '700', color: '#BF360C', letterSpacing: 1 },
  badgeButton: {
    marginTop: 20,
    backgroundColor: '#ECFDF5',
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  badgeButtonText: { fontSize: 15, fontWeight: '700', color: '#059669' },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
  },
  modalCard: {
    backgroundColor: '#fff',
    borderRadius: 24,
    padding: 24,
    width: '100%',
    gap: 12,
  },
  modalTitle: { fontSize: 20, fontWeight: '800', color: '#1A1A1A', textAlign: 'center' },
  modalSub: { fontSize: 14, fontWeight: '700', color: '#047857', textAlign: 'center', marginTop: -6 },
  modalStreets: { fontSize: 13, color: '#616161', textAlign: 'center', marginTop: -4, marginBottom: 4 },
  badgeList: { maxHeight: 420 },
  badgeListContent: { gap: 6 },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 14,
  },
  badgeRowEarned: { backgroundColor: '#ECFDF5' },
  badgeRowNext: { borderWidth: 1.5, borderColor: '#A7F3D0' },
  badgeIcon: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  badgeIconLocked: { backgroundColor: '#F3F4F6' },
  badgeEmoji: { fontSize: 26 },
  // Locked badges are dimmed, but their text stays readable.
  badgeEmojiLocked: { opacity: 0.35 },
  badgeInfo: { flex: 1, gap: 2 },
  badgeName: { fontSize: 15, fontWeight: '700', color: '#1A1A1A' },
  badgeNameLocked: { color: '#9E9E9E' },
  badgeDesc: { fontSize: 12, color: '#757575' },
  badgeBar: { height: 5, borderRadius: 3, backgroundColor: '#E5E7EB', overflow: 'hidden', marginTop: 4 },
  badgeBarFill: { height: 5, backgroundColor: '#10B981' },
  badgePct: { fontSize: 13, fontWeight: '800', color: '#047857' },
  modalClose: {
    backgroundColor: '#10B981',
    borderRadius: 20,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 4,
  },
  modalCloseText: { color: '#fff', fontSize: 15, fontWeight: '700' },
});
