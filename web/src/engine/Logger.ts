/**
 * Log levels in increasing severity.
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
  silent: 4,
};

const LEVEL_STYLE: Record<Exclude<LogLevel, 'silent'>, string> = {
  debug: 'color: #888',
  info: 'color: #4a9eff',
  warn: 'color: #e6a400',
  error: 'color: #ff5252; font-weight: bold',
};

/**
 * Scoped logger with configurable minimum level.
 *
 * @example
 * ```ts
 * const log = createLogger('DuMalEngine');
 * log.info('Scene initialized');
 * log.warn('Low FPS detected');
 * log.error('Failed to load asset', err);
 *
 * // Change level at runtime (e.g. based on ?debug query param)
 * log.setLevel('debug');
 * ```
 */
export interface Logger {
  readonly scope: string;
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  /** Change the minimum log level */
  setLevel(level: LogLevel): void;
  /** Get the current minimum log level */
  getLevel(): LogLevel;
}

let globalLevel: LogLevel = 'info';

/**
 * Sets the global minimum log level for all loggers.
 */
export function setGlobalLogLevel(level: LogLevel): void {
  globalLevel = level;
}

/**
 * Gets the current global minimum log level.
 */
export function getGlobalLogLevel(): LogLevel {
  return globalLevel;
}

/**
 * Creates a scoped logger that prefixes all messages with `[scope]`.
 * Respects the global log level unless overridden per-instance.
 */
export function createLogger(scope: string): Logger {
  let instanceLevel: LogLevel | null = null;

  const shouldLog = (level: Exclude<LogLevel, 'silent'>): boolean => {
    const effective = instanceLevel ?? globalLevel;
    return LEVEL_PRIORITY[level] >= LEVEL_PRIORITY[effective];
  };

  return {
    scope,
    debug(...args: unknown[]): void {
      if (shouldLog('debug')) console.debug(`%c[${scope}]`, LEVEL_STYLE.debug, ...args);
    },
    info(...args: unknown[]): void {
      if (shouldLog('info')) console.info(`%c[${scope}]`, LEVEL_STYLE.info, ...args);
    },
    warn(...args: unknown[]): void {
      if (shouldLog('warn')) console.warn(`%c[${scope}]`, LEVEL_STYLE.warn, ...args);
    },
    error(...args: unknown[]): void {
      if (shouldLog('error')) console.error(`%c[${scope}]`, LEVEL_STYLE.error, ...args);
    },
    setLevel(level: LogLevel): void {
      instanceLevel = level;
    },
    getLevel(): LogLevel {
      return instanceLevel ?? globalLevel;
    },
  };
}
