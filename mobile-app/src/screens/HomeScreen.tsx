import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { RunCard } from '../components/RunCard';
import { RunDetailModal } from '../components/RunDetailModal';
import { useRunHistory } from '../hooks/useRunHistory';
import { SettingsButton } from '../components/SettingsButton';
import { restoreFromBackup } from '../components/restoreFlow';
import { useSettings } from '../hooks/useSettings';
import { Area, RunRecord } from '../types';
import { recalculateAreaColoredSegments, loadAreas } from '../services/areaStorage';

export function HomeScreen() {
  const { history, loading, refresh, removeRecord, renameRecord } = useRunHistory();
  const [detailRecord, setDetailRecord] = useState<RunRecord | null>(null);
  const [areas, setAreas] = useState<Area[]>([]);
  const [selectedAreaId, setSelectedAreaId] = useState<string | null>(null);
  const { settings } = useSettings();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();

  const areasWithRuns = areas.filter(a => history.some(r => r.areaId === a.id));
  const filteredHistory = selectedAreaId
    ? history.filter(r => r.areaId === selectedAreaId)
    : history;

  // Runs and their areas, read again (on returning to the tab, or after a restore).
  const reload = useCallback(() => {
    refresh();
    loadAreas().then(setAreas);
  }, [refresh]);
  useFocusEffect(reload);

  // The selected area can disappear (deleted, merged, or its last run removed). Fall back to
  // "All" instead of leaving a filter active that no chip shows.
  const selectedStillListed = selectedAreaId === null || areasWithRuns.some(a => a.id === selectedAreaId);
  useEffect(() => {
    if (!selectedStillListed) setSelectedAreaId(null);
  }, [selectedStillListed]);

  function handleMemoSaved(id: string, memo: string) {
    refresh();
    if (detailRecord?.id === id) setDetailRecord({ ...detailRecord, memo });
  }

  async function handleRename(id: string, name: string) {
    await renameRecord(id, name);
    refresh();
    if (detailRecord?.id === id) setDetailRecord({ ...detailRecord, name });
  }

  async function handleDelete(id: string) {
    const record = history.find(r => r.id === id);
    await removeRecord(id);
    if (record?.areaId) await recalculateAreaColoredSegments(record.areaId);
    refresh();
  }

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color="#10B981" />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={[styles.header, { paddingTop: insets.top + 24 }]}>
        <View style={styles.headerTop}>
          <Text style={styles.title}>History</Text>
          {/* Settings sit on both list tabs, where people look for them first. */}
          <SettingsButton onDataRestored={reload} testID="history-settings-button" />
        </View>
        {/* Always says what this tab is, also before the first run. */}
        <Text style={styles.subtitle} testID="discoveries-subtitle">
          {history.length > 0
            ? `${filteredHistory.length} run${filteredHistory.length !== 1 ? 's' : ''} recorded`
            : 'Your runs'}
        </Text>
      </View>

      {areasWithRuns.length > 0 && (
        <View style={styles.filterBar}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filterBarContent}
          >
            <TouchableOpacity
              style={[styles.filterChip, selectedAreaId === null && styles.filterChipActive]}
              onPress={() => setSelectedAreaId(null)}
              activeOpacity={0.7}
            >
              <Text style={[styles.filterChipText, selectedAreaId === null && styles.filterChipTextActive]}>All</Text>
            </TouchableOpacity>
            {areasWithRuns.map(area => (
              <TouchableOpacity
                key={area.id}
                style={[styles.filterChip, selectedAreaId === area.id && styles.filterChipActive]}
                onPress={() => setSelectedAreaId(area.id)}
                activeOpacity={0.7}
              >
                <Text style={[styles.filterChipText, selectedAreaId === area.id && styles.filterChipTextActive]}>{area.name}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      )}

      {filteredHistory.length === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.emptyEmoji}>🏃</Text>
          <Text style={styles.emptyTitle}>{selectedAreaId ? 'No runs in this area' : 'No runs yet'}</Text>
          <Text style={styles.emptySubtitle}>{selectedAreaId ? 'Try selecting a different area' : 'Draw an area, run its streets, and your runs will show up here.'}</Text>
          {!selectedAreaId && (
            <TouchableOpacity
              style={styles.emptyButton}
              onPress={() => navigation.navigate('Run' as never)}
              activeOpacity={0.8}
              testID="empty-start-button"
            >
              <Text style={styles.emptyButtonText}>Go to Run</Text>
            </TouchableOpacity>
          )}
          {!selectedAreaId && (
            // Someone on a new phone looks here first for their old runs.
            <TouchableOpacity onPress={async () => { if (await restoreFromBackup()) reload(); }} activeOpacity={0.6} style={styles.restoreLink} testID="empty-restore-button">
              <Text style={styles.restoreLinkText}>New phone? Restore a backup</Text>
            </TouchableOpacity>
          )}
        </View>
      ) : (
        <FlatList
          data={filteredHistory}
          keyExtractor={(item: RunRecord) => item.id}
          renderItem={({ item }) => (
            <RunCard
              record={item}
              units={settings.units}
              areaName={areas.find(a => a.id === item.areaId)?.name}
              onPress={() => setDetailRecord(item)}
            />
          )}
          contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false}
        />
      )}

      {detailRecord && (
        <RunDetailModal
          record={detailRecord}
          units={settings.units}
          area={areas.find(a => a.id === detailRecord?.areaId) ?? null}
          onClose={() => setDetailRecord(null)}
          onMemoSaved={handleMemoSaved}
          onRename={handleRename}
          onDelete={handleDelete}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F5F5F5' },
  header: {
    backgroundColor: '#fff',
    paddingBottom: 20,
    paddingHorizontal: 24,
    borderBottomWidth: 1,
    borderBottomColor: '#F0F0F0',
  },
  restoreLink: { marginTop: 14, paddingVertical: 8, paddingHorizontal: 12 },
  restoreLinkText: { fontSize: 14, fontWeight: '700', color: '#047857' },
  headerTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 28, fontWeight: '800', color: '#1A1A1A' },
  subtitle: { fontSize: 14, color: '#757575', marginTop: 4 },
  filterBar: { backgroundColor: '#fff', borderBottomWidth: 1, borderBottomColor: '#F0F0F0' },
  filterBarContent: { paddingHorizontal: 16, paddingVertical: 10, gap: 8, flexDirection: 'row', alignItems: 'center' },
  filterChip: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 20,
    backgroundColor: '#F5F5F5',
    borderWidth: 1,
    borderColor: '#E0E0E0',
  },
  filterChipActive: { backgroundColor: '#0D1B2A', borderColor: '#0D1B2A' },
  filterChipText: { fontSize: 13, fontWeight: '600', color: '#666' },
  filterChipTextActive: { color: '#fff' },
  list: { paddingTop: 16, paddingBottom: 32 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  emptyEmoji: { fontSize: 56 },
  emptyTitle: { fontSize: 20, fontWeight: '700', color: '#1A1A1A' },
  emptySubtitle: { fontSize: 14, color: '#757575', textAlign: 'center', paddingHorizontal: 40 },
  emptyButton: { marginTop: 8, backgroundColor: '#10B981', borderRadius: 24, paddingVertical: 12, paddingHorizontal: 28 },
  emptyButtonText: { color: '#fff', fontSize: 15, fontWeight: '700' },
});
