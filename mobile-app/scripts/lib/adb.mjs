// Shared helpers for the device scripts: finding adb and talking to the phone or emulator.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const APP_ID = 'com.roamer.app';

function findAdb() {
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const candidates = [
    process.env.ANDROID_HOME && path.join(process.env.ANDROID_HOME, 'platform-tools', exe),
    process.env.ANDROID_SDK_ROOT && path.join(process.env.ANDROID_SDK_ROOT, 'platform-tools', exe),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', exe),
    process.env.HOME && path.join(process.env.HOME, 'Library', 'Android', 'sdk', 'platform-tools', exe),
    process.env.HOME && path.join(process.env.HOME, 'Android', 'Sdk', 'platform-tools', exe),
  ].filter(Boolean);
  for (const candidate of candidates) if (fs.existsSync(candidate)) return candidate;
  return exe; // hope it is on PATH
}

export const ADB = findAdb();

// Runs adb and returns its output as text. Throws if adb fails.
export function adb(args, { timeoutMs = 60000 } = {}) {
  return execFileSync(ADB, args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
}

// Like adb(), but returns raw bytes (for pulling files) and '' instead of throwing.
export function adbBytes(args, { timeoutMs = 60000 } = {}) {
  const result = spawnSync(ADB, args, { timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024 });
  return result.status === 0 ? result.stdout : Buffer.alloc(0);
}

export function requireDevice() {
  let out;
  try {
    out = adb(['devices']);
  } catch {
    console.error(`Could not run adb (${ADB}). Is the Android SDK installed?`);
    process.exit(2);
  }
  const devices = out.split('\n').slice(1).map((l) => l.trim()).filter((l) => l.endsWith('\tdevice'));
  if (devices.length === 0) {
    console.error('No phone or emulator is connected. Start the emulator or plug in a phone with USB debugging on.');
    process.exit(2);
  }
  return devices[0].split('\t')[0];
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Reads --name value pairs from the command line, with defaults.
export function parseArgs(defaults) {
  const args = { ...defaults };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) args[key] = true;
    else { args[key] = next; i++; }
  }
  return args;
}
