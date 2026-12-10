import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { DiagnosticErrorEntry } from '../../../src/types/studio';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEY_RE =
  /^(text|content|contenthtml|prose|quote|evidence|evidencea|evidenceb|conflictingtext|surroundingcontext|surroundingcontexta|surroundingcontextb|excerpt|summary|synopsis|body|manuscript|paragraph|paragraphs|prompt|messages|apikey|api_key|secret|token|authorization)$/i;

export function sanitizeLogString(raw: string, maxLen = 220): string {
  // Collapse whitespace & strip long quoted manuscript excerpts (> 60 chars inside quotes)
  let cleaned = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/"[^"]{60,}"/g, '"[REDACTED_QUOTE]"')
    .trim();
  if (cleaned.length > maxLen) {
    cleaned = `${cleaned.slice(0, maxLen)}…`;
  }
  return cleaned;
}

export function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeLogString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeLogString(value.message || 'Unknown error'),
    };
  }
  if (depth >= 4) return '[DEPTH_LIMIT]';
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeLogValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k.trim())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeLogValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export class StructuredLogger {
  private readonly logsDir: string;
  private readonly logFilePath: string;
  private readonly recentErrorsPath: string;
  private readonly maxBytes: number;
  private readonly maxFiles: number;
  private readonly minLevel: LogLevel;
  private recentErrors: DiagnosticErrorEntry[] = [];

  constructor(
    userDataPath: string,
    opts?: {
      maxBytes?: number;
      maxFiles?: number;
      minLevel?: LogLevel;
    }
  ) {
    this.logsDir = path.join(userDataPath, 'logs');
    this.logFilePath = path.join(this.logsDir, 'mythos.log');
    this.recentErrorsPath = path.join(this.logsDir, 'recent-errors.json');
    this.maxBytes = opts?.maxBytes ?? 2 * 1024 * 1024;
    this.maxFiles = opts?.maxFiles ?? 3;
    this.minLevel = opts?.minLevel ?? 'info';
    this.loadRecentErrorsFromDisk();
  }

  getLogFilePath(): string {
    return this.logFilePath;
  }

  getRecentErrors(limit = 50): DiagnosticErrorEntry[] {
    return this.recentErrors.slice(0, limit);
  }

  private loadRecentErrorsFromDisk(): void {
    try {
      if (!fs.existsSync(this.recentErrorsPath)) return;
      const parsed = JSON.parse(
        fs.readFileSync(this.recentErrorsPath, 'utf-8')
      ) as DiagnosticErrorEntry[];
      if (Array.isArray(parsed)) {
        this.recentErrors = parsed.slice(0, 50);
      }
    } catch {
      this.recentErrors = [];
    }
  }

  private persistRecentErrors(): void {
    try {
      fs.mkdirSync(this.logsDir, { recursive: true });
      const tmp = `${this.recentErrorsPath}.tmp-${process.pid}`;
      fs.writeFileSync(
        tmp,
        JSON.stringify(this.recentErrors.slice(0, 50), null, 2),
        'utf-8'
      );
      fs.renameSync(tmp, this.recentErrorsPath);
    } catch {
      // Best effort
    }
  }

  private rotateIfNeeded(): void {
    try {
      if (!fs.existsSync(this.logFilePath)) return;
      const stat = fs.statSync(this.logFilePath);
      if (stat.size < this.maxBytes) return;

      for (let i = this.maxFiles; i >= 1; i--) {
        const src =
          i === 1
            ? this.logFilePath
            : path.join(this.logsDir, `mythos.${i - 1}.log`);
        const dst = path.join(this.logsDir, `mythos.${i}.log`);
        if (fs.existsSync(src)) {
          if (i === this.maxFiles && fs.existsSync(dst)) {
            fs.unlinkSync(dst);
          }
          fs.renameSync(src, dst);
        }
      }
    } catch {
      // Best-effort log rotation
    }
  }

  log(
    level: LogLevel,
    scope: string,
    event: string,
    meta?: Record<string, unknown>
  ): void {
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[this.minLevel]) return;

    const timestamp = new Date().toISOString();
    const sanitizedMeta = meta
      ? (sanitizeLogValue(meta) as Record<string, unknown>)
      : undefined;

    const lineObj: Record<string, unknown> = {
      timestamp,
      level,
      scope,
      event,
      ...(sanitizedMeta && Object.keys(sanitizedMeta).length > 0
        ? { meta: sanitizedMeta }
        : {}),
    };

    try {
      fs.mkdirSync(this.logsDir, { recursive: true });
      this.rotateIfNeeded();
      fs.appendFileSync(this.logFilePath, `${JSON.stringify(lineObj)}\n`, 'utf-8');
    } catch {
      // Never crash app due to logging IO failure
    }

    if (level === 'warn' || level === 'error') {
      const msg =
        typeof sanitizedMeta?.message === 'string'
          ? sanitizedMeta.message
          : typeof sanitizedMeta?.error === 'string'
            ? sanitizedMeta.error
            : event;
      const code =
        typeof sanitizedMeta?.code === 'string'
          ? sanitizedMeta.code
          : undefined;

      this.recentErrors.unshift({
        id: `err_${crypto.randomUUID().slice(0, 8)}`,
        timestamp,
        level,
        scope,
        event,
        message: sanitizeLogString(msg),
        code,
      });
      if (this.recentErrors.length > 50) {
        this.recentErrors.length = 50;
      }
      this.persistRecentErrors();
    }
  }

  debug(scope: string, event: string, meta?: Record<string, unknown>): void {
    this.log('debug', scope, event, meta);
  }

  info(scope: string, event: string, meta?: Record<string, unknown>): void {
    this.log('info', scope, event, meta);
  }

  warn(scope: string, event: string, meta?: Record<string, unknown>): void {
    this.log('warn', scope, event, meta);
  }

  error(
    scope: string,
    event: string,
    errOrMsg: unknown,
    meta?: Record<string, unknown>
  ): void {
    const message =
      errOrMsg instanceof Error
        ? errOrMsg.message
        : typeof errOrMsg === 'string'
          ? errOrMsg
          : String(errOrMsg ?? 'Unknown error');
    const code =
      errOrMsg && typeof errOrMsg === 'object' && 'kind' in errOrMsg
        ? String((errOrMsg as { kind: unknown }).kind)
        : undefined;
    this.log('error', scope, event, {
      ...(meta || {}),
      message,
      ...(code ? { code } : {}),
    });
  }
}
