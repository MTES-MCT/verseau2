import { ConsoleLogger, Logger } from '@nestjs/common';

// Jest uses the root testTimeout for every project in a combined run.
declare const E2E_TEST_TIMEOUT_MS: number | undefined;
if (typeof E2E_TEST_TIMEOUT_MS === 'number') {
  jest.setTimeout(E2E_TEST_TIMEOUT_MS);
}

const noop = () => undefined;

process.env.DOTENV_CONFIG_QUIET = 'true';

console.log = noop;
console.warn = noop;
console.error = noop;

Logger.overrideLogger(false);

ConsoleLogger.prototype.log = noop;
ConsoleLogger.prototype.warn = noop;
ConsoleLogger.prototype.error = noop;
ConsoleLogger.prototype.debug = noop;
ConsoleLogger.prototype.verbose = noop;
ConsoleLogger.prototype.fatal = noop;
