import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import type { FastifyInstance, InjectOptions } from 'fastify';

import { newApp } from '../src/app.ts';
import { newLogger } from '../src/log.ts';
import { newMetrics, type Metrics } from '../src/metrics.ts';

interface TestApp {
  readonly app: FastifyInstance;
  readonly metrics: Metrics;
  readonly lines: string[];
}

function testApp(isReady: () => boolean): TestApp {
  const lines: string[] = [];
  const logger = newLogger('info', { write: (line) => lines.push(line) });
  const metrics = newMetrics();
  return { app: newApp({ logger, metrics, requestTimeoutMs: 100, isReady }), metrics, lines };
}

const post = (payload: string): InjectOptions => ({
  method: 'POST',
  url: '/v1/hello',
  headers: { 'content-type': 'application/json' },
  payload,
});

test('health and readiness', async () => {
  let ready = true;
  const { app } = testApp(() => ready);
  assert.equal((await app.inject('/readyz')).statusCode, 200);
  assert.notEqual((await app.inject('/healthz')).headers.connection, 'close');
  ready = false;
  for (const [path, status] of [
    ['/readyz', 503],
    ['/healthz', 200],
    ['/no-such-route', 404],
  ] as const) {
    const answer = await app.inject(path);
    assert.deepEqual([answer.statusCode, answer.headers.connection], [status, 'close'], path);
  }
});

test('the example route', async () => {
  const { app } = testApp(() => true);
  assert.deepEqual((await app.inject('/v1/hello')).json(), { message: 'hello' });
  assert.deepEqual((await app.inject(post('{"name":"Ada"}'))).json(), { message: 'hello Ada' });
  for (const [payload, status] of [
    ['{"', 400],
    ['{"name":1}', 400],
    ['{"name":"Ada","more":1}', 400],
    [`{"name":"${'a'.repeat(1024 * 1024)}"}`, 413],
  ] as const) {
    assert.equal((await app.inject(post(payload))).statusCode, status, payload.slice(0, 40));
  }
});

/** Over a real socket. An answer is counted and logged once it is sent, so look only after `close`. */
async function served(app: FastifyInstance, send: (address: string) => Promise<void>): Promise<void> {
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  await send(address);
  await app.close();
}

test('every answer is counted, by route template', async () => {
  const { app, metrics } = testApp(() => true);
  app.get('/things/:id', () => ({}));
  app.get('/slow', async () => {
    await sleep(300);
    return {};
  });
  app.get('/broken', () => {
    throw new Error('the reason');
  });

  await served(app, async (address) => {
    for (const path of ['/things/1', '/things/2', '/no-such-route']) {
      await fetch(address + path);
    }
    assert.equal((await fetch(`${address}/slow`)).status, 503);
    assert.deepEqual(await (await fetch(`${address}/broken`)).json(), { error: 'internal error' });
    // A client that does not wait for the answer is no error of the app.
    await assert.rejects(fetch(`${address}/slow`, { signal: AbortSignal.timeout(30) }));
  });

  const text = await metrics.registry.metrics();
  for (const sample of [
    'http_requests_total{method="GET",route="/things/:id",status="200"} 2',
    'http_requests_total{method="GET",route="unmatched",status="404"} 1',
    'http_requests_total{method="GET",route="/slow",status="503"} 1',
    'http_requests_total{method="GET",route="/broken",status="500"} 1',
    'http_request_duration_seconds_count{method="GET",route="/broken",status="500"} 1',
  ]) {
    assert.ok(text.includes(sample), sample);
  }
  assert.ok(!text.includes('no-such-route'));
});

test('a request is logged with its ID and without its query', async () => {
  const { app, lines } = testApp(() => true);
  await served(app, async (address) => {
    await fetch(`${address}/v1/hello?token=hidden`, { headers: { 'x-request-id': 'id-1' } });
  });
  const requests = lines
    .map((line) => JSON.parse(line) as Readonly<Record<string, unknown>>)
    .filter((line) => line['message'] === 'request');
  assert.equal(requests.length, 1);
  const line = requests[0] ?? {};
  assert.deepEqual(
    [line['level'], line['request_id'], line['route'], line['status'], typeof line['timestamp']],
    ['INFO', 'id-1', '/v1/hello', 200, 'string'],
  );
  assert.ok(!lines.join('').includes('hidden'));
});
