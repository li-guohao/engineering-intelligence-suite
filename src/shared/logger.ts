export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'] as const;

function resolveLogLevel(fallback: LogLevel = 'warn'): LogLevel {
  const envLevel = process.env.EIS_LOG_LEVEL;
  if (envLevel && LOG_LEVELS.includes(envLevel as LogLevel)) {
    return envLevel as LogLevel;
  }
  return fallback;
}

class ConsoleLogger implements Logger {
  private level: LogLevel;

  constructor(level?: LogLevel) {
    this.level = resolveLogLevel(level);
  }

  private shouldLog(targetLevel: LogLevel): boolean {
    return LOG_LEVELS.indexOf(targetLevel) >= LOG_LEVELS.indexOf(this.level);
  }

  debug(message: string, ...args: unknown[]): void {
    if (this.shouldLog('debug')) console.debug(`[EIS] ${message}`, ...args);
  }

  info(message: string, ...args: unknown[]): void {
    if (this.shouldLog('info')) console.info(`[EIS] ${message}`, ...args);
  }

  warn(message: string, ...args: unknown[]): void {
    if (this.shouldLog('warn')) console.warn(`[EIS] ${message}`, ...args);
  }

  error(message: string, ...args: unknown[]): void {
    if (this.shouldLog('error')) console.error(`[EIS] ${message}`, ...args);
  }
}

let globalLogger: Logger = new ConsoleLogger();

export function getLogger(): Logger {
  return globalLogger;
}

export function setLogger(logger: Logger): void {
  globalLogger = logger;
}

export const logger: Logger = new Proxy({} as Logger, {
  get(_, prop: string) {
    return (...args: unknown[]) => {
      try {
        const instance = getLogger();
        const method = (instance as unknown as Record<string, Function>)[prop];
        if (typeof method === 'function') {
          method(...args);
        }
      } catch {
        const fallback = console[prop as keyof typeof console] as Function | undefined;
        if (typeof fallback === 'function') {
          fallback(`[EIS]`, ...args);
        }
      }
    };
  },
});
