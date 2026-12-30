import type { IncomingHttpHeaders } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

import { propagation, ROOT_CONTEXT, SpanKind, SpanStatusCode, trace, type Context } from '@opentelemetry/api';
import { setGlobalErrorHandler, W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { detectResources, resourceAttributesEnvDetector } from '@opentelemetry/resources';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import type { Logger } from 'pino';

/** How long the last spans may hold up the end of the app. */
const LAST_SPANS_TIMEOUT_MS = 1_000;

const tracer = trace.getTracer('service');

/**
 * Sends spans to where OTEL_EXPORTER_OTLP_ENDPOINT says, which the platform sets. Without it, as on a laptop, there
 * are none. A trace is never a reason to fail: what goes wrong is logged, and the app goes on without.
 */
export function startTraces(endpoint: string | undefined, logger: Logger): () => Promise<void> {
  if (endpoint === undefined) {
    return () => Promise.resolve();
  }
  setGlobalErrorHandler((error) => {
    logger.warn({ error }, 'spans are lost');
  });
  const provider = new TracerProvider({
    resource: detectResources({ detectors: [resourceAttributesEnvDetector] }),
    // The exporter reads the endpoint itself.
    spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })],
  });
  trace.setGlobalTracerProvider(provider);
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  return async () => {
    await Promise.race([provider.shutdown(), sleep(LAST_SPANS_TIMEOUT_MS)]);
  };
}

/**
 * The span of a request, which continues the trace of who calls. The path and the query are the client's and can hold
 * secrets: only the template is in it.
 */
export function startRequest(method: string, route: string, headers: IncomingHttpHeaders): Context {
  const caller = propagation.extract(ROOT_CONTEXT, headers);
  const attributes = { 'http.request.method': method, 'http.route': route };
  const span = tracer.startSpan(`${method} ${route}`, { kind: SpanKind.SERVER, attributes }, caller);
  return trace.setSpan(caller, span);
}

export function endRequest(request: Context, status: number): void {
  const span = trace.getSpan(request);
  span?.setAttribute('http.response.status_code', status);
  if (status >= 500) {
    span?.setStatus({ code: SpanStatusCode.ERROR });
  }
  span?.end();
}

/** None when nothing is sent. */
export function traceId(request: Context): string | undefined {
  const span = trace.getSpanContext(request);
  return span !== undefined && trace.isSpanContextValid(span) ? span.traceId : undefined;
}
