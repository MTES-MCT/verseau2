const { basename } = require('node:path');
const Sequencer = require('@jest/test-sequencer').default;

// With no timing cache Jest schedules small files last. Start containers and
// the isolated instrumentation process early so their startup overlaps other tests.
const slowStartup = new Set([
  's3-upload.e2e-spec.ts',
  's3-upload-size.e2e-spec.ts',
  'sentry.e2e-spec.ts',
  'dossier.e2e-spec-api-worker.ts',
]);

module.exports = class BackendSequencer extends Sequencer {
  sort(tests) {
    const priority = (test) => Number(slowStartup.has(basename(test.path)));
    return super.sort(tests).sort((a, b) => priority(b) - priority(a));
  }
};
