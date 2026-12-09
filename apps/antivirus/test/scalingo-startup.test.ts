import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { configure } from '../scripts/configure-clamd.mjs';

function clamscanVersion(hoursAgo: number): string {
  const date = new Date(Date.now() - hoursAgo * 3_600_000);
  const [weekday, day, month, year, time] = date.toUTCString().replace(',', '').split(' ');
  return `ClamAV 1.4.6/28204/${weekday} ${month} ${Number(day).toString().padStart(2, ' ')} ${time} ${year}`;
}

test('the Scalingo boot hook refreshes stale signatures before clamd starts', { skip: process.platform !== 'linux' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'av-scalingo-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const profileDir = join(root, '.profile.d');
  const configDir = join(root, 'clamav/conf');
  const binDir = join(root, 'bin');
  await Promise.all([profileDir, configDir, binDir].map(dir => mkdir(dir, { recursive: true })));
  const freshclamConfig = 'DatabaseDirectory /app/clamav/data\nNotifyClamd /app/clamav/conf/clamd.conf\n';
  await writeFile(join(configDir, 'freshclam.conf'), freshclamConfig);
  await writeFile(join(configDir, 'clamd.conf'), 'DatabaseDirectory /app/clamav/data\nLocalSocket /app/clamav/run/clamd.sock\n');
  await writeFile(join(profileDir, '010-clamav.sh'), `current_process_type="$( echo "\${CONTAINER}" | rev | cut -d'-' -f2- | rev )"\n`);
  await writeFile(join(binDir, 'clamscan'), '#!/bin/sh\nprintf "%s\\n" "$CLAMSCAN_VERSION"\n', { mode: 0o755 });
  await writeFile(join(binDir, 'freshclam'), '#!/bin/sh\nprintf "freshclam %s\\n" "$*"\nexit "$REFRESH_EXIT"\n', { mode: 0o755 });

  await configure(root);
  assert.equal(await readFile(join(profileDir, '010-clamav.sh'), 'utf8'), 'current_process_type="${CONTAINER%-*}"\n');
  assert.equal(await readFile(join(configDir, 'freshclam.conf'), 'utf8'), freshclamConfig);
  assert.doesNotMatch(await readFile(join(configDir, 'freshclam-startup.conf'), 'utf8'), /NotifyClamd/);

  function boot(version: string, extraEnv: NodeJS.ProcessEnv = {}) {
    const result = spawnSync('bash', ['--noprofile', '--norc', '-eu', '-c', `
      source "$HOME/.profile.d/010-clamav.sh"
      source "$HOME/.profile.d/015-antivirus-signatures.sh"
      test "$TZ" = UTC
      printf 'clamd starts\\n'
    `], {
      encoding: 'utf8',
      env: {
        HOME: root,
        PATH: `${binDir}:${process.env.PATH}`,
        CONTAINER: 'scanner-1',
        CLAMAV_START: '0',
        TZ: 'Europe/Paris',
        CLAMSCAN_VERSION: version,
        REFRESH_EXIT: '0',
        ...extraEnv,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return result;
  }

  assert.equal(boot(clamscanVersion(24)).stdout, 'clamd starts\n');
  assert.equal(boot(clamscanVersion(72), { CONTAINER: 'web-1' }).stdout, 'clamd starts\n');
  assert.equal(boot(clamscanVersion(72), { CLAMAV_START: '1' }).stdout, 'clamd starts\n');
  const refreshed = boot(clamscanVersion(72));
  assert.equal(refreshed.stderr, '');
  assert.match(refreshed.stdout, /freshclam --stdout --config-file=.*freshclam-startup\.conf\n.*"finished".*\nclamd starts\n$/);
  assert.match(boot(clamscanVersion(24), { SIGNATURE_MAX_AGE_HOURS: '012' }).stdout, /freshclam --stdout/);
  const failed = boot('ClamAV 1.4.6', { REFRESH_EXIT: '1' });
  assert.match(failed.stderr, /"status":"failed","exitCode":1/);
  assert.match(failed.stdout, /clamd starts\n$/);
});
