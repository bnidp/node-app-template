import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

import type { Context } from '@opentelemetry/api';
import Fastify, {
  LogController,
  type FastifyBaseLogger,
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';

import type { Metrics } from './metrics.ts';
import { endRequest, startRequest, traceId } from './traces.ts';

/** A larger body is refused with 413. */
const MAX_BODY_BYTES = 1024 * 1024;
/** A client has this long to send its headers, and this long to send a whole request. */
const HEADERS_TIMEOUT_MS = 5_000;
const RECEIVE_TIMEOUT_MS = 15_000;
/**
 * Longer than the hour after which the gateway closes an idle connection. Whoever closes first can do so just
 * when the other sends a request, which then fails.
 */
const IDLE_TIMEOUT_MS = 65 * 60_000;

const PROBES: ReadonlySet<string> = new Set(['/healthz', '/readyz']);

export interface AppOptions {
  readonly logger: FastifyBaseLogger;
  readonly metrics: Metrics;
  readonly requestTimeoutMs: number;
  /** /readyz answers 200 while this is true. */
  readonly isReady: () => boolean;
}

/** All routes. /healthz and /readyz are for the kubelet; replace /v1/hello with the app's own. */
export function newApp({ logger, metrics, requestTimeoutMs, isReady }: AppOptions): FastifyInstance {
  const app = Fastify({
    loggerInstance: logger,
    genReqId: requestId,
    // Its own lines have the path and the query, which are the client's and can hold secrets.
    logController: new LogController({ requestIdLogLabel: 'request_id', disableRequestLogging: true }),
    bodyLimit: MAX_BODY_BYTES,
    // Answers 503, which a canary has to see. request.signal is aborted at the same time.
    handlerTimeout: requestTimeoutMs,
    requestTimeout: RECEIVE_TIMEOUT_MS,
    keepAliveTimeout: IDLE_TIMEOUT_MS,
    http: { headersTimeout: HEADERS_TIMEOUT_MS, connectionsCheckingInterval: 1_000 },
    // Refuse what does not match the schema instead of changing it.
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });

  app.setErrorHandler(answerError);
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: 'not found' }));
  // Once the app shuts down a connection ends with its answer, so that clients that keep theirs, like the
  // gateway, are gone before the listener is.
  app.addHook('onRequest', (_request, reply, done) => {
    if (!isReady()) {
      reply.header('connection', 'close');
    }
    done();
  });
  // A probe has no span.
  const traces = new WeakMap<FastifyRequest, Context>();
  app.addHook('onRequest', (request, _reply, done) => {
    const route = routeOf(request);
    if (!PROBES.has(route)) {
      const trace = startRequest(methodLabel(request.method), route, request.headers);
      traces.set(request, trace);
      const id = traceId(trace);
      if (id !== undefined) {
        request.log = request.log.child({ trace_id: id });
      }
    }
    done();
  });
  // Every answer passes here, also a timeout, an error and an unknown path.
  app.addHook('onResponse', (request, reply, done) => {
    observe(metrics, request, reply);
    const trace = traces.get(request);
    if (trace !== undefined) {
      endRequest(trace, reply.statusCode);
    }
    done();
  });

  // The process answers. It asks no other system: a restart would not repair that one.
  app.get('/healthz', () => ({ status: 'ok' }));
  // Fails while the app shuts down, so that the endpoint leaves the Service.
  app.get('/readyz', (_request, reply) =>
    isReady() ? reply.send({ status: 'ready' }) : reply.code(503).send({ status: 'shutting down' }),
  );

  app.get('/v1/hello', () => ({ message: 'hello' }));
  app.post<{ Body: Greeting }>('/v1/hello', { schema: { body: greetingSchema } }, (request) => ({
    message: `hello ${request.body.name}`,
  }));
  return app;
}

interface Greeting {
  readonly name: string;
}
const greetingSchema = {
  type: 'object',
  properties: { name: { type: 'string' } },
  required: ['name'],
  additionalProperties: false,
} as const;

function answerError(error: FastifyError, request: FastifyRequest, reply: FastifyReply): FastifyReply {
  const status = error.statusCode ?? 500;
  if (status < 500) {
    return reply.code(status).send({ error: error.message });
  }
  // For the log only: the client learns nothing about the inside.
  request.log.error(error, 'request failed');
  return reply.code(status).send({ error: status === 503 ? 'timeout' : 'internal error' });
}

function observe(metrics: Metrics, request: FastifyRequest, reply: FastifyReply): void {
  const method = methodLabel(request.method);
  const route = routeOf(request);
  if (!reply.raw.writableFinished) {
    // Nobody was answered, and it is no error of the app.
    request.log.info({ method, route }, 'the client went away');
    return;
  }
  const status = reply.statusCode;
  const seconds = reply.elapsedTime / 1000;
  metrics.count(method, route, status, seconds);
  request.log[levelOf(route, status)]({ method, route, status, seconds }, 'request');
}

const routeOf = (request: FastifyRequest): string => request.routeOptions.url ?? 'unmatched';

function levelOf(route: string, status: number): 'debug' | 'info' | 'error' {
  if (PROBES.has(route)) {
    return 'debug';
  }
  return status >= 500 ? 'error' : 'info';
}

const METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

const methodLabel = (method: string): string => (METHODS.has(method) ? method : 'other');

/** The ID the gateway gave the request, or a new one when there is none fit for a log. */
function requestId(request: IncomingMessage): string {
  const id = request.headers['x-request-id'];
  return typeof id === 'string' && /^[!-~]{1,64}$/.test(id) ? id : randomUUID();
}
