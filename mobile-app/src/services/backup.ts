import AsyncStorage from '@react-native-async-storage/async-storage';
import { File } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Area, RunRecord } from '../types';
import { loadRunHistory, saveRunRecord } from './storage';
import { loadAreas, repaintArea, saveArea } from './areaStorage';
import { dataDir, writeJsonFile } from './fileStore';

// ── Backup and restore ────────────────────────────────────────────────────────
// Runs and areas live only on the phone. A backup is all of them in one JSON file that the
// user keeps wherever they like (Google Drive, an email to themselves) and opens again on a
// new phone. Restoring only ever adds: nothing already on the phone is changed or removed.
//
// Left out on purpose: GPS logs (only for checking tracking) and cached street data (fetched
// again when needed).

export const BACKUP_VERSION = 1;
const LAST_BACKUP_KEY = '@roamer/last_backup';

export interface RoamerBackup {
  app: 'roamer';
  version: number;
  exportedAt: string;
  runs: RunRecord[];
  areas: Area[];
}

// Says, in words the user can act on, why a file cannot be restored.
export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupError';
  }
}

export async function buildBackup(now: Date = new Date()): Promise<RoamerBackup> {
  const [runs, areas] = await Promise.all([loadRunHistory(), loadAreas()]);
  return { app: 'roamer', version: BACKUP_VERSION, exportedAt: now.toISOString(), runs, areas };
}

// "roamer-backup-2026-11-29.json"
export function backupFileName(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `roamer-backup-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

function isRun(value: unknown): value is RunRecord {
  return isObject(value) && typeof value.id === 'string' && typeof value.date === 'string'
    && typeof value.distanceKm === 'number' && typeof value.elapsedSeconds === 'number'
    && Array.isArray(value.routeCoordinates);
}

function isArea(value: unknown): value is Area {
  return isObject(value) && typeof value.id === 'string' && typeof value.name === 'string'
    && isObject(value.center) && Array.isArray(value.segments) && Array.isArray(value.coloredSegmentIds);
}

// Reads a backup file. Throws BackupError for anything that is not a Roamer backup; skips
// single entries that are damaged rather than refusing the whole file.
export function parseBackup(text: string): RoamerBackup {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new BackupError("This file isn't a Roamer backup (it can't be read).");
  }
  if (!isObject(data) || data.app !== 'roamer' || !Array.isArray(data.runs) || !Array.isArray(data.areas)) {
    throw new BackupError("This file isn't a Roamer backup.");
  }
  if (typeof data.version !== 'number' || data.version > BACKUP_VERSION) {
    throw new BackupError('This backup was made by a newer version of Roamer. Update the app, then try again.');
  }
  return {
    app: 'roamer',
    version: data.version,
    exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : '',
    runs: data.runs.filter(isRun),
    areas: data.areas.filter(isArea),
  };
}

export interface ImportResult {
  runsAdded: number;
  runsAlreadyHere: number;
  areasAdded: number;
  areasAlreadyHere: number;
}

// Adds what the phone does not have yet. A run or area counts as "already here" when one with
// the same id exists — restoring the same backup twice changes nothing. Every area that gains
// runs has its painted streets worked out again from all of its runs, so the result is the
// same as if the runs had been recorded on this phone.
export async function importBackup(backup: RoamerBackup): Promise<ImportResult> {
  const [runs, areas] = await Promise.all([loadRunHistory(), loadAreas()]);
  const haveRun = new Set(runs.map((r) => r.id));
  const haveArea = new Set(areas.map((a) => a.id));
  const result: ImportResult = { runsAdded: 0, runsAlreadyHere: 0, areasAdded: 0, areasAlreadyHere: 0 };

  for (const area of backup.areas) {
    if (haveArea.has(area.id)) { result.areasAlreadyHere++; continue; }
    await saveArea(area);
    haveArea.add(area.id);
    result.areasAdded++;
  }

  const touched = new Set<string>();
  for (const run of backup.runs) {
    if (haveRun.has(run.id)) { result.runsAlreadyHere++; continue; }
    await saveRunRecord(run);
    haveRun.add(run.id);
    result.runsAdded++;
    if (run.areaId && haveArea.has(run.areaId)) touched.add(run.areaId);
  }
  for (const areaId of touched) await repaintArea(areaId);
  return result;
}

// Writes the backup file and opens the share sheet, so the user can put it in Drive, mail it
// to themselves, and so on. Returns false when the phone has no way to share files.
export async function exportBackup(): Promise<{ runs: number; areas: number } | false> {
  const backup = await buildBackup();
  const dir = dataDir('exports', 'cache');
  const name = backupFileName();
  writeJsonFile(dir, name, backup);
  if (!(await Sharing.isAvailableAsync())) return false;
  await Sharing.shareAsync(new File(dir, name).uri, {
    mimeType: 'application/json',
    dialogTitle: 'Save your Roamer backup',
  });
  await AsyncStorage.setItem(LAST_BACKUP_KEY, new Date().toISOString()).catch(() => {});
  return { runs: backup.runs.length, areas: backup.areas.length };
}

// When the user last made a backup (null if never).
export async function lastBackupDate(): Promise<Date | null> {
  const raw = await AsyncStorage.getItem(LAST_BACKUP_KEY).catch(() => null);
  return raw ? new Date(raw) : null;
}

// Lets the user choose a backup file. null when they back out without choosing.
export async function pickBackupFile(): Promise<RoamerBackup | null> {
  // Only what is used here: the picker's File type differs from the one this module imports.
  let file: { text(): Promise<string> } | undefined;
  try {
    // Any type: a file that went through a chat app or Drive often loses its JSON type.
    const picked = await File.pickFileAsync();
    file = Array.isArray(picked) ? picked[0] : picked;
  } catch {
    return null;
  }
  if (!file) return null;
  let text: string;
  try {
    text = await file.text();
  } catch {
    throw new BackupError("That file couldn't be opened.");
  }
  return parseBackup(text);
}
