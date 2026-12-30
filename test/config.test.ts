import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { ConfigError, readConfig, setting, type Environment } from '../src/config.ts';

const COMPLETE: Environment = {
  PORT: '8080',
  METRICS_PORT: '9090',
  LOG_LEVEL: 'warn',
  SHUTDOWN_DELAY_SECS: '2',
  REQUEST_TIMEOUT_SECS: '20',
};

const refused = (name: string) => (error: unknown) =>
  error instanceof ConfigError && error.message.includes(name);

test('a complete configuration', () => {
  assert.deepEqual(readConfig(COMPLETE), {
    port: 8080,
    metricsPort: 9090,
    logLevel: 'warn',
    shutdownDelayMs: 2_000,
    requestTimeoutMs: 20_000,
  });
});

test('every variable is required, and the error names it', () => {
  for (const name of Object.keys(COMPLETE)) {
    assert.throws(() => readConfig({ ...COMPLETE, [name]: undefined }), refused(name));
  }
});

test('a malformed value is refused, and the error names the variable', () => {
  const malformed = { PORT: 'http', METRICS_PORT: '8080', LOG_LEVEL: 'loud', REQUEST_TIMEOUT_SECS: '0' };
  for (const [name, value] of Object.entries(malformed)) {
    assert.throws(() => readConfig({ ...COMPLETE, [name]: value }), refused(name));
  }
});

test('a value can come from a file', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'config-'));
  t.after(() => {
    rmSync(directory, { recursive: true });
  });
  const path = join(directory, 'secret');
  writeFileSync(path, 'from the file\n');
  assert.equal(setting({ SECRET_FILE: path }, 'SECRET'), 'from the file');
  assert.throws(() => setting({ SECRET_FILE: path, SECRET: 'x' }, 'SECRET'), refused('SECRET_FILE'));
  assert.throws(() => setting({ SECRET_FILE: `${path}-missing` }, 'SECRET'), refused('SECRET_FILE'));
});
