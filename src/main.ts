import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

import { destination, type Logger } from 'pino';

import { newApp } from './app.ts';
import { readConfig, type Config } from './config.ts';
import { newLogger } from './log.ts';
import { newMetrics, newMetricsServer } from './metrics.ts';
import { startTraces } from './traces.ts';

/** `[::]`: IPv6 and, with the Linux default bindv6only=0, IPv4 too. */
const ALL_ADDRESSES = '::';

// Written at once: the last line before an exit must not be lost.
const stdout = destination({ fd: 1, sync: true });

function fail(error: unknown): never {
  newLogger('error', stdout).error(error, error instanceof Error ? error.message : String(error));
  process.exit(1);
}

/** Returns after SIGTERM, when every open request is answered. */
async function serve(config: Config, logger: Logger): Promise<void> {
  const stop = new Promise((resolve) => {
    process.once('SIGTERM', resolve).once('SIGINT', resolve);
  });
  let ready = true;
  const metrics = newMetrics();
  const app = newApp({ logger, metrics, requestTimeoutMs: config.requestTimeoutMs, isReady: () => ready });

  const metricsServer = newMetricsServer(metrics.registry);
  metricsServer.listen(config.metricsPort, ALL_ADDRESSES);
  await once(metricsServer, 'listening');
  await app.listen({ port: config.port, host: ALL_ADDRESSES });

  await stop;
  logger.info('shutting down: not ready, draining');
  ready = false;
  await sleep(config.shutdownDelayMs);
  await Promise.race([app.close(), overdue(config.requestTimeoutMs)]);
  logger.info('stopped');
}

async function overdue(ms: number): Promise<never> {
  await sleep(ms);
  throw new Error(`requests were still open ${String(ms)} ms after the drain began`);
}

process.on('uncaughtException', fail);
const args = process.argv.slice(2);
if (args.length > 0) {
  fail(new Error(`unknown arguments ${JSON.stringify(args)}`));
}
const config = readConfig(process.env);
const logger = newLogger(config.logLevel, stdout);
const stopTraces = startTraces(process.env['OTEL_EXPORTER_OTLP_ENDPOINT'], logger);
await serve(config, logger);
await stopTraces();
// The metrics listener stops with the process: scrapes need no draining.
process.exit(0);
