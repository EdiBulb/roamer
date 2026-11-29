import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Modal, ScrollView, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import { AppSettings, Units } from '../hooks/useSettings';
import { replayIntro } from '../utils/introReplay';
import { exportBackup, lastBackupDate } from '../services/backup';
import { restoreFromBackup } from './restoreFlow';

const APP_VERSION: string = require('../../package.json').version;

interface Props {
  visible: boolean;
  settings: AppSettings;
  onUpdate: (patch: Partial<AppSettings>) => void;
  onClose: () => void;
  // Runs or areas were restored from a backup: the screen behind should load them again.
  onDataRestored?: () => void;
}


function SectionTitle({ label }: { label: string }) {
  return <Text style={styles.sectionTitle}>{label}</Text>;
}

function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  labels,
}: {
  options: T[];
  value: T;
  onChange: (v: T) => void;
  labels?: string[];
}) {
  return (
    <View style={styles.segmented}>
      {options.map((opt, i) => (
        <TouchableOpacity
          key={String(opt)}
          testID={`segment-${String(opt)}`}
          style={[styles.segmentBtn, value === opt && styles.segmentBtnActive]}
          onPress={() => onChange(opt)}
          activeOpacity={0.7}
        >
          <Text style={[styles.segmentText, value === opt && styles.segmentTextActive]}>
            {labels ? labels[i] : String(opt)}
          </Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

export function SettingsModal({ visible, settings, onUpdate, onClose, onDataRestored }: Props) {
  const [busy, setBusy] = useState<'export' | 'import' | null>(null);
  const [lastBackup, setLastBackup] = useState<Date | null>(null);
  useEffect(() => {
    if (visible) lastBackupDate().then(setLastBackup);
  }, [visible]);

  async function handleExport() {
    setBusy('export');
    try {
      const done = await exportBackup();
      if (done === false) Alert.alert("Can't share files", "This phone has no app to save or send the backup file to.");
      else setLastBackup(new Date());
    } catch {
      Alert.alert('Backup failed', "The backup file couldn't be made. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function handleImport() {
    setBusy('import');
    try {
      if (await restoreFromBackup()) onDataRestored?.();
    } finally {
      setBusy(null);
    }
  }


  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <TouchableOpacity style={styles.backdrop} activeOpacity={1} onPress={onClose} />
      <View style={styles.sheet}>
        <View style={styles.handle} />
        <Text style={styles.title}>Settings</Text>

        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>

          {/* ── Voice ── */}
          <SectionTitle label="Voice" />

          <View style={styles.row}>
            <Text style={styles.rowLabel}>Voice alerts</Text>
            <Switch
              value={settings.voiceEnabled}
              onValueChange={(v) => onUpdate({ voiceEnabled: v })}
              trackColor={{ true: '#10B981' }}
              thumbColor="#fff"
              testID="voice-alerts-switch"
            />
          </View>
          <Text style={styles.hint}>Tells you your time and pace every kilometre (or mile), and when you leave or re-enter your area.</Text>

          {/* ── Run ── */}
          <SectionTitle label="Run" />

          <View style={styles.row}>
            <Text style={styles.rowLabel}>Auto-pause</Text>
            <Switch
              value={settings.autoPause}
              onValueChange={(v) => onUpdate({ autoPause: v })}
              trackColor={{ true: '#10B981' }}
              thumbColor="#fff"
              testID="auto-pause-switch"
            />
          </View>
          <Text style={styles.hint}>Stops the clock while you stand still — waiting at traffic lights, for example — so your time and pace only count the running.</Text>

          {/* ── General ── */}
          <SectionTitle label="General" />

          <Text style={styles.rowLabel}>Units</Text>
          <SegmentedControl<Units>
            options={['km', 'miles']}
            value={settings.units}
            onChange={(v) => onUpdate({ units: v })}
            labels={['km', 'miles']}
          />

          {/* The intro is shown by App.tsx on top of everything, so this sheet closes first. */}
          <TouchableOpacity
            style={styles.linkRow}
            onPress={() => { onClose(); replayIntro(); }}
            activeOpacity={0.6}
            testID="replay-intro-button"
          >
            <Text style={styles.rowLabel}>See the intro again</Text>
            <Text style={styles.linkRowChevron}>›</Text>
          </TouchableOpacity>

          {/* ── Your data ── */}
          <SectionTitle label="Your data" />
          <Text style={styles.hint}>
            Your runs and areas are kept only on this phone. Save a backup somewhere safe — Google Drive, or an email to
            yourself — so a new phone can have them back.
          </Text>
          <TouchableOpacity style={styles.dataBtn} onPress={handleExport} disabled={busy !== null} activeOpacity={0.8} testID="backup-button">
            {busy === 'export' ? <ActivityIndicator color="#fff" /> : <Text style={styles.dataBtnText}>Back up runs and areas</Text>}
          </TouchableOpacity>
          <Text style={styles.backupNote} testID="last-backup">
            {lastBackup ? `Last backup: ${lastBackup.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` : 'No backup yet'}
          </Text>
          <TouchableOpacity style={styles.dataBtnOutline} onPress={handleImport} disabled={busy !== null} activeOpacity={0.8} testID="restore-button">
            {busy === 'import' ? <ActivityIndicator color="#0D1B2A" /> : <Text style={styles.dataBtnOutlineText}>Restore from a backup</Text>}
          </TouchableOpacity>

          <Text style={styles.version}>Roamer {APP_VERSION}</Text>

        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  dataBtn: { backgroundColor: '#0D1B2A', borderRadius: 14, paddingVertical: 14, alignItems: 'center', marginTop: 10 },
  dataBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  dataBtnOutline: { borderWidth: 1.5, borderColor: '#0D1B2A', borderRadius: 14, paddingVertical: 13, alignItems: 'center', marginTop: 10 },
  dataBtnOutlineText: { color: '#0D1B2A', fontSize: 15, fontWeight: '700' },
  backupNote: { fontSize: 12, color: '#757575', textAlign: 'center', marginTop: 6 },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.3)',
  },
  sheet: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingTop: 12,
    paddingHorizontal: 24,
    paddingBottom: 48,
    maxHeight: '75%',
  },
  handle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#E0E0E0',
    alignSelf: 'center',
    marginBottom: 16,
  },
  title: {
    fontSize: 20,
    fontWeight: '800',
    color: '#1A1A1A',
    marginBottom: 8,
  },
  content: {
    gap: 12,
    paddingBottom: 24,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#888',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
    marginTop: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  rowLabel: {
    fontSize: 15,
    color: '#1A1A1A',
    fontWeight: '500',
  },
  segmented: {
    flexDirection: 'row',
    backgroundColor: '#F0F0F0',
    borderRadius: 10,
    padding: 3,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
  },
  segmentBtnActive: {
    backgroundColor: '#fff',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 3,
    elevation: 2,
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#999',
  },
  segmentTextActive: {
    color: '#1A1A1A',
  },
  hint: {
    fontSize: 12,
    color: '#757575',
    marginTop: -4,
  },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    marginTop: 4,
  },
  linkRowChevron: {
    fontSize: 20,
    color: '#9E9E9E',
  },
  version: {
    fontSize: 12,
    color: '#9E9E9E',
    textAlign: 'center',
    marginTop: 16,
  },
});
