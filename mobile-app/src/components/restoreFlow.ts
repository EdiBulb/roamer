import { Alert } from 'react-native';
import { BackupError, importBackup, pickBackupFile } from '../services/backup';

const plural = (n: number, word: string) => `${n} ${word}${n !== 1 ? 's' : ''}`;

// The whole "restore from a backup" conversation: choose the file, say what is in it, confirm,
// restore, say what happened. Used from Settings and from the empty screens a new phone shows.
// Resolves true when something was restored.
export async function restoreFromBackup(): Promise<boolean> {
  try {
    const backup = await pickBackupFile();
    if (!backup) return false;
    const made = backup.exportedAt
      ? ` from ${new Date(backup.exportedAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}`
      : '';
    const go = await new Promise<boolean>((resolve) => Alert.alert(
      'Restore this backup?',
      `It has ${plural(backup.runs.length, 'run')} and ${plural(backup.areas.length, 'area')}${made}. They are added to what is on this phone — nothing here is changed or deleted.`,
      [{ text: 'Cancel', style: 'cancel', onPress: () => resolve(false) }, { text: 'Restore', onPress: () => resolve(true) }],
      { cancelable: true, onDismiss: () => resolve(false) },
    ));
    if (!go) return false;
    const result = await importBackup(backup);
    const already = result.runsAlreadyHere > 0
      ? ` ${plural(result.runsAlreadyHere, 'run')} ${result.runsAlreadyHere === 1 ? 'was' : 'were'} already on this phone.`
      : '';
    Alert.alert('Backup restored', `Added ${plural(result.runsAdded, 'run')} and ${plural(result.areasAdded, 'area')}.${already}`);
    return result.runsAdded + result.areasAdded > 0;
  } catch (e) {
    Alert.alert("Couldn't restore", e instanceof BackupError ? e.message : 'Something went wrong while reading the backup. Try again.');
    return false;
  }
}
