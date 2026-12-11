// Checks, on a phone or emulator with a run in progress, how much data Android is holding back
// for the app's location task.
//
// Background: Android hands the task's fixes to the app in a "job", and adds every new fix to
// that job while it is being held back (the phone is dozing, or the app has used up its job
// allowance). A job carrying more than about 500 KB cannot be delivered; Android then reports
// the app as not responding and closes it. That is the crash of December 2026 — see
// docs/crash-report-2026-12-11.md. With the task asking for one fix a minute the job should
// stay in the tens of kilobytes at most.
//
//   node scripts/check-job-payload.mjs            one reading
//   node scripts/check-job-payload.mjs --watch 10 a reading a minute for 10 minutes
//
// To hold jobs back on an emulator while a run is in progress:
//   adb shell dumpsys battery unplug
//   adb shell input keyevent 26                  (screen off)
//   adb shell dumpsys deviceidle force-idle deep
// and afterwards: adb shell dumpsys deviceidle unforce ; adb shell dumpsys battery reset
import { APP_ID, adb, parseArgs, requireDevice, sleep } from './lib/adb.mjs';

const WARN_BYTES = 100 * 1024;   // far more than a run should ever build up
const LIMIT_BYTES = 500 * 1024;  // what Android can still deliver

const args = parseArgs({ watch: '0' });
requireDevice();

// The size of the pending job's payload in bytes, or null when no job is waiting.
function payloadBytes() {
  const dump = adb(['shell', 'dumpsys', 'jobscheduler']);
  let inOurJob = false;
  for (const line of dump.split('\n')) {
    if (/JOB #u0a\d+\/\d+: /.test(line)) inOurJob = line.includes(APP_ID);
    const size = inOurJob && line.match(/mParcelledData\.dataSize=(\d+)/);
    if (size) return Number(size[1]);
  }
  return null;
}

const minutes = Number(args.watch);
let worst = 0;
for (let minute = 0; minute <= minutes; minute++) {
  const bytes = payloadBytes();
  worst = Math.max(worst, bytes ?? 0);
  const time = new Date().toTimeString().slice(0, 8);
  console.log(bytes == null ? `${time}  no job waiting` : `${time}  ${(bytes / 1024).toFixed(1)} KB held back`);
  if (minute < minutes) await sleep(60_000);
}

if (worst >= WARN_BYTES) {
  console.error(`\n✗ ${(worst / 1024).toFixed(0)} KB is being held back — Android cannot deliver more than about ${LIMIT_BYTES / 1024} KB.`);
  process.exit(1);
}
console.log('\n✓ The job stays small.');
