import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DEFAULT_SIGNATURE_MAX_AGE_HOURS, SIGNATURE_MAX_AGE_HOURS_LIMIT } from '../src/config.ts';
import { CLAMD_MAX_SCAN_TIME_MS, MAX_BYTES } from '../src/contract.ts';

// scalingo-postbuild runs in the selected PROJECT_DIR build directory, after
// the preceding ClamAV buildpack generated these files, before profile.d starts
// daemons at runtime. Do not use CLAMD_CONFIG_FILE (it points to runtime /app).
const policy = {
  StreamMaxLength: String(MAX_BYTES),
  MaxFileSize: String(MAX_BYTES),
  MaxScanSize: String(MAX_BYTES),
  MaxRecursion: '10',
  MaxFiles: '1000',
  MaxScanTime: String(CLAMD_MAX_SCAN_TIME_MS),
  AlertExceedsMax: 'yes',
  AlertEncrypted: 'yes',
  MaxThreads: '1',
  MaxQueue: '1',
  ReadTimeout: '120',
  CommandReadTimeout: '5',
  SendBufTimeout: '5000',
  // Never let a previous clean cache entry bypass current scan limits.
  DisableCache: 'yes',
  LeaveTemporaryFiles: 'no',
  LogFile: '/dev/null',
  LogFileUnlock: 'yes',
  LogSyslog: 'no',
  LogVerbose: 'no',
  LogClean: 'no',
  Debug: 'no',
};

function applyPolicy(original) {
  const preserved = original.split('\n')
    .filter(line => !Object.hasOwn(policy, line.trim().split(/\s+/)[0]))
    .join('\n').trimEnd();
  const overrides = Object.entries(policy).map(([key, value]) => `${key} ${value}`);
  return [preserved, ...overrides, ''].join('\n');
}

export async function configure(root = process.cwd()) {
  const conf = resolve(root, 'clamav/conf/clamd.conf');
  const original = await readFile(conf, 'utf8'); // Missing buildpack is fatal, not silently skipped.
  if (!/^LocalSocket\s+\/app\/clamav\/run\/clamd.sock\s*$/m.test(original) ||
      !/^DatabaseDirectory\s+\/app\/clamav\/data\s*$/m.test(original) ||
      /^\s*TCPSocket\b/m.test(original)) {
    throw new Error('Unexpected generated ClamAV configuration: review upstream buildpack changes');
  }
  const profile = resolve(root, '.profile.d/010-clamav.sh');
  const startup = await readFile(profile, 'utf8');
  // Older builds called rev, which may be absent from the runtime stack.
  const oldProcessType = 'current_process_type="$( echo "${CONTAINER}" | rev | cut -d\'-\' -f2- | rev )"';
  const currentProcessType = 'current_process_type="${CONTAINER%-*}"';
  const compatibleStartup = startup.replace(oldProcessType, currentProcessType);
  if (!compatibleStartup.split('\n').includes(currentProcessType)) {
    throw new Error('Unexpected ClamAV process-type detection: review upstream buildpack changes');
  }
  const freshclam = await readFile(resolve(root, 'clamav/conf/freshclam.conf'), 'utf8');
  const notifyClamd = /^NotifyClamd[ \t]+\/app\/clamav\/conf\/clamd\.conf[ \t]*$/m;
  if (!/^DatabaseDirectory[ \t]+\/app\/clamav\/data[ \t]*$/m.test(freshclam) || !notifyClamd.test(freshclam)) {
    throw new Error('Unexpected generated FreshClam configuration: review upstream buildpack changes');
  }
  const refresh = await readFile(new URL('./refresh-signatures.sh', import.meta.url), 'utf8');
  await writeFile(resolve(root, 'clamav/conf/freshclam-startup.conf'), freshclam.replace(notifyClamd, ''));
  await writeFile(resolve(root, '.profile.d/015-antivirus-signatures.sh'), refresh
    .replace('@DEFAULT_SIGNATURE_MAX_AGE_HOURS@', String(DEFAULT_SIGNATURE_MAX_AGE_HOURS))
    .replace('@SIGNATURE_MAX_AGE_HOURS_LIMIT@', String(SIGNATURE_MAX_AGE_HOURS_LIMIT)));
  await writeFile(conf, applyPolicy(original));
  if (compatibleStartup !== startup) {
    await writeFile(profile, compatibleStartup);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  await configure();
}
