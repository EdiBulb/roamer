import { RunRecord } from '../types';
import { deleteGpsLog } from './gpsLog';
import { dataDir, deleteJsonFile, readAllJsonFiles, writeJsonFile } from './fileStore';

// One JSON file per run: <documents>/runs/<id>.json
const runsDir = () => dataDir('runs');
const fileName = (id: string) => `${id}.json`;

// In-memory copy, newest first. Every write goes through this module, so the cache
// stays in sync and screens don't re-read every file each time they gain focus.
let cache: RunRecord[] | null = null;

export async function loadRunHistory(): Promise<RunRecord[]> {
  if (!cache) {
    const records = await readAllJsonFiles<RunRecord>(runsDir());
    records.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    cache = records;
  }
  return [...cache];
}

export async function saveRunRecord(record: RunRecord): Promise<void> {
  const existing = await loadRunHistory();
  writeJsonFile(runsDir(), fileName(record.id), record);
  cache = [record, ...existing.filter((r) => r.id !== record.id)];
}

export async function deleteRunRecord(id: string): Promise<void> {
  const existing = await loadRunHistory();
  deleteJsonFile(runsDir(), fileName(id));
  deleteGpsLog(id);
  cache = existing.filter((r) => r.id !== id);
}

export async function patchRunRecord(id: string, patch: Partial<RunRecord>): Promise<void> {
  const existing = await loadRunHistory();
  const current = existing.find((r) => r.id === id);
  if (!current) return;
  const updated = { ...current, ...patch };
  writeJsonFile(runsDir(), fileName(id), updated);
  cache = existing.map((r) => (r.id === id ? updated : r));
}

export async function updateRunRecord(id: string, name: string): Promise<void> {
  await patchRunRecord(id, { name });
}

export async function updateRunMemo(id: string, memo: string): Promise<void> {
  await patchRunRecord(id, { memo });
}
