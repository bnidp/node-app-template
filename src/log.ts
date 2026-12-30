import { pino, stdTimeFunctions, type DestinationStream, type Logger } from 'pino';

import type { LogLevel } from './config.ts';

/** JSON lines with `timestamp`, `level` and `message`, as apps in every language write them. */
export function newLogger(level: LogLevel, out: DestinationStream): Logger {
  return pino(
    {
      level,
      base: null,
      messageKey: 'message',
      errorKey: 'error',
      timestamp: () => stdTimeFunctions.isoTime().replace('"time"', '"timestamp"'),
      formatters: { level: (label) => ({ level: label.toUpperCase() }) },
    },
    out,
  );
}
