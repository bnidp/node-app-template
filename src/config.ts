import { readFileSync } from 'node:fs';

/**
 * Settings from environment variables. Every one is required: a missing or malformed value stops the start
 * with the name of the variable, it is never replaced by a default. The values are in deploy/values.yaml for
 * the cluster and in the task `dev` of mise.toml for a laptop.
 */
export interface Config {
  readonly port: number;
  readonly metricsPort: number;
  readonly logLevel: LogLevel;
  /**
   * How long to keep serving after SIGTERM with /readyz failing, so that the endpoint is removed from the
   * Service before connections are refused.
   */
  readonly shutdownDelayMs: number;
  /** Upper bound of a request, and of the requests still open when the delay is over. */
  readonly requestTimeoutMs: number;
}

const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

export type Environment = Readonly<Record<string, string | undefined>>;

export function readConfig(env: Environment): Config {
  const config: Config = {
    port: parsed(env, 'PORT', parsePort),
    metricsPort: parsed(env, 'METRICS_PORT', parsePort),
    logLevel: parsed(env, 'LOG_LEVEL', parseLevel),
    shutdownDelayMs: parsed(env, 'SHUTDOWN_DELAY_SECS', parseSeconds),
    requestTimeoutMs: parsed(env, 'REQUEST_TIMEOUT_SECS', parsePositiveSeconds),
  };
  if (config.port === config.metricsPort) {
    throw new ConfigError(
      `PORT and METRICS_PORT are both ${String(config.port)}: the two listeners need different ports`,
    );
  }
  return config;
}

/**
 * The value of a variable, or the content of the file that <name>_FILE names. Use the file for secrets, and
 * never put a secret into an error.
 */
export function setting(env: Environment, name: string): string {
  const value = env[name];
  const path = env[`${name}_FILE`];
  if (value !== undefined && path !== undefined) {
    throw new ConfigError(`both ${name} and ${name}_FILE are set`);
  }
  if (value !== undefined) {
    return value;
  }
  if (path === undefined) {
    throw new ConfigError(`environment variable ${name} is not set, and neither is ${name}_FILE`);
  }
  try {
    return readFileSync(path, 'utf8').replace(/[\r\n]+$/, '');
  } catch (cause) {
    throw new ConfigError(`cannot read what ${name}_FILE names: ${String(cause)}`, { cause });
  }
}

/** `parse` returns undefined for what it does not accept. */
function parsed<T>(env: Environment, name: string, parse: (text: string) => T | undefined): T {
  const text = setting(env, name);
  const value = parse(text);
  if (value === undefined) {
    throw new ConfigError(`environment variable ${name}=${JSON.stringify(text)} is invalid`);
  }
  return value;
}

function parseInteger(text: string, min: number, max: number): number | undefined {
  const value = Number(text);
  return /^\d+$/.test(text) && value >= min && value <= max ? value : undefined;
}

const parsePort = (text: string): number | undefined => parseInteger(text, 1, 65_535);

function parseSeconds(text: string): number | undefined {
  const seconds = parseInteger(text, 0, 3600);
  return seconds === undefined ? undefined : seconds * 1000;
}

const parsePositiveSeconds = (text: string): number | undefined => parseSeconds(text) || undefined;

const parseLevel = (text: string): LogLevel | undefined => LOG_LEVELS.find((level) => level === text);
