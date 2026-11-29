import { useState } from 'react';
import { StyleSheet, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSettings } from '../hooks/useSettings';
import { SettingsModal } from './SettingsModal';
import { NAVY } from '../constants';

interface Props {
  // Runs or areas were restored from a backup: the screen should load them again.
  onDataRestored?: () => void;
  testID?: string;
}

// The settings button in the top-right corner of the History and Stats headers, with the
// settings sheet it opens. A line icon from the same set as the tab bar (an emoji gear looked
// different on every phone and clashed with the rest), on a round 44 pt target.
export function SettingsButton({ onDataRestored, testID = 'settings-button' }: Props) {
  const { settings, update } = useSettings();
  const [open, setOpen] = useState(false);
  return (
    <>
      <TouchableOpacity
        style={styles.button}
        onPress={() => setOpen(true)}
        activeOpacity={0.7}
        accessibilityRole="button"
        accessibilityLabel="Settings"
        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        testID={testID}
      >
        <Ionicons name="settings-outline" size={22} color={NAVY} />
      </TouchableOpacity>
      <SettingsModal
        visible={open}
        settings={settings}
        onUpdate={update}
        onClose={() => setOpen(false)}
        onDataRestored={onDataRestored}
      />
    </>
  );
}

const styles = StyleSheet.create({
  button: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
