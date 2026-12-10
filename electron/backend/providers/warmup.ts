import type { RoleAssignment, WarmupStatus } from '../../../src/types/studio';
import { ProviderClassifiedError, classifyProviderError } from './errors';
import { DEFAULT_COLD_START_TIMEOUT_MS, resolveRoleTimeoutMs } from './timeouts';
import type { LLMProvider } from './types';

function makeKey(providerId: string, model: string): string {
  return `${providerId}::${model.trim()}`;
}

export class ExtractionWarmupManager {
  private readonly onStatusChanged?: (status: WarmupStatus) => void;
  private status: WarmupStatus = {
    status: 'idle',
    providerId: '',
    model: '',
    message: 'No model configured',
    updatedAt: new Date().toISOString(),
  };
  private readonly inflight = new Map<string, Promise<WarmupStatus>>();
  private readonly warmedKeys = new Set<string>();
  private readonly bypassedKeys = new Set<string>();
  private readonly tokPerSecHistory = new Map<string, number[]>();

  constructor(opts?: { onStatusChanged?: (status: WarmupStatus) => void }) {
    this.onStatusChanged = opts?.onStatusChanged;
  }

  getStatus(): WarmupStatus {
    return { ...this.status };
  }

  private setStatus(next: WarmupStatus): WarmupStatus {
    this.status = next;
    this.onStatusChanged?.(next);
    return { ...next };
  }

  syncAssignment(providerId?: string, model?: string): WarmupStatus {
    const pid = (providerId || '').trim();
    const mod = (model || '').trim();
    if (!pid || !mod) {
      return this.setStatus({
        status: 'idle',
        providerId: '',
        model: '',
        message: 'No model configured',
        updatedAt: new Date().toISOString(),
      });
    }

    const key = makeKey(pid, mod);
    const currentKey = makeKey(this.status.providerId, this.status.model);
    if (currentKey === key) {
      return this.getStatus();
    }

    if (this.warmedKeys.has(key)) {
      return this.setStatus({
        status: 'ready',
        providerId: pid,
        model: mod,
        message: 'Model ready',
        tokensPerSec: this.getTokensPerSec(pid, mod) ?? undefined,
        updatedAt: new Date().toISOString(),
      });
    }
    if (this.bypassedKeys.has(key)) {
      return this.setStatus({
        status: 'bypassed',
        providerId: pid,
        model: mod,
        message: 'Continuing without warm-up',
        updatedAt: new Date().toISOString(),
      });
    }

    return this.setStatus({
      status: 'idle',
      providerId: pid,
      model: mod,
      message: 'Model not warmed up yet',
      updatedAt: new Date().toISOString(),
    });
  }

  isGateOpen(providerId: string, model: string): boolean {
    const key = makeKey(providerId, model);
    return this.warmedKeys.has(key) || this.bypassedKeys.has(key);
  }

  isColdStart(providerId: string, model: string): boolean {
    return !this.warmedKeys.has(makeKey(providerId, model));
  }

  markSucceeded(providerId: string, model: string, tokensPerSec?: number): void {
    const key = makeKey(providerId, model);
    this.warmedKeys.add(key);
    this.bypassedKeys.delete(key);
    if (tokensPerSec && Number.isFinite(tokensPerSec) && tokensPerSec > 0) {
      this.recordTokenRate(providerId, model, tokensPerSec);
    }
    if (
      makeKey(this.status.providerId, this.status.model) === key &&
      this.status.status !== 'ready'
    ) {
      this.setStatus({
        status: 'ready',
        providerId,
        model,
        message: 'Model ready',
        tokensPerSec: this.getTokensPerSec(providerId, model) ?? undefined,
        updatedAt: new Date().toISOString(),
      });
    }
  }

  recordTokenRate(providerId: string, model: string, tokPerSec: number): void {
    if (!Number.isFinite(tokPerSec) || tokPerSec <= 0) return;
    const key = makeKey(providerId, model);
    const list = this.tokPerSecHistory.get(key) || [];
    list.push(tokPerSec);
    if (list.length > 8) list.shift();
    this.tokPerSecHistory.set(key, list);
  }

  getTokensPerSec(providerId?: string, model?: string): number | null {
    if (providerId && model) {
      const list = this.tokPerSecHistory.get(makeKey(providerId, model));
      if (list && list.length > 0) {
        const avg = list.reduce((a, b) => a + b, 0) / list.length;
        return Number(avg.toFixed(1));
      }
    }
    const all = Array.from(this.tokPerSecHistory.values()).flat();
    if (all.length === 0) return null;
    const avg = all.reduce((a, b) => a + b, 0) / all.length;
    return Number(avg.toFixed(1));
  }

  resolveTimeoutMs(params: {
    providerId: string;
    model: string;
    roleConfig?: Partial<RoleAssignment>;
    estimatedPromptTokens?: number;
    estimatedOutputTokens?: number;
  }): number {
    const cold = this.isColdStart(params.providerId, params.model);
    const measured = this.getTokensPerSec(params.providerId, params.model);
    return resolveRoleTimeoutMs({
      roleConfig: params.roleConfig,
      isColdStart: cold,
      estimatedPromptTokens: params.estimatedPromptTokens,
      estimatedOutputTokens: params.estimatedOutputTokens,
      measuredTokensPerSec: measured,
    });
  }

  bypass(providerId?: string, model?: string): WarmupStatus {
    const pid = (providerId ?? this.status.providerId).trim();
    const mod = (model ?? this.status.model).trim();
    if (pid && mod) {
      this.bypassedKeys.add(makeKey(pid, mod));
    }
    return this.setStatus({
      status: 'bypassed',
      providerId: pid,
      model: mod,
      message: 'Continuing without warm-up',
      updatedAt: new Date().toISOString(),
    });
  }

  invalidate(providerId?: string, model?: string): void {
    if (providerId && model) {
      const key = makeKey(providerId, model);
      this.warmedKeys.delete(key);
      this.bypassedKeys.delete(key);
    } else {
      this.warmedKeys.clear();
      this.bypassedKeys.clear();
    }
  }

  async ensureWarm(params: {
    provider: LLMProvider;
    model: string;
    roleConfig?: Partial<RoleAssignment>;
    force?: boolean;
    signal?: AbortSignal;
  }): Promise<WarmupStatus> {
    const pid = params.provider.id;
    const mod = params.model.trim();
    if (!pid || !mod) {
      return this.setStatus({
        status: 'idle',
        providerId: '',
        model: '',
        message: 'No model configured',
        updatedAt: new Date().toISOString(),
      });
    }

    const key = makeKey(pid, mod);
    if (!params.force && this.warmedKeys.has(key)) {
      return this.syncAssignment(pid, mod);
    }
    if (!params.force && this.bypassedKeys.has(key)) {
      return this.syncAssignment(pid, mod);
    }

    if (params.force) {
      this.warmedKeys.delete(key);
      this.bypassedKeys.delete(key);
    }

    const existing = this.inflight.get(key);
    if (existing) {
      return existing;
    }

    const task = this.runWarmup(params).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, task);
    return task;
  }

  private async runWarmup(params: {
    provider: LLMProvider;
    model: string;
    roleConfig?: Partial<RoleAssignment>;
    signal?: AbortSignal;
  }): Promise<WarmupStatus> {
    const pid = params.provider.id;
    const mod = params.model.trim();
    const key = makeKey(pid, mod);
    const coldTimeoutMs =
      params.roleConfig?.coldStartTimeoutMs ?? DEFAULT_COLD_START_TIMEOUT_MS;

    this.setStatus({
      status: 'loading',
      providerId: pid,
      model: mod,
      message: 'Loading model...',
      updatedAt: new Date().toISOString(),
    });

    try {
      if (typeof params.provider.checkModelLoadedState === 'function') {
        const state = await params.provider.checkModelLoadedState(mod, params.signal);
        if (state === 'not-loaded') {
          return this.setStatus({
            status: 'not-loaded',
            providerId: pid,
            model: mod,
            message: 'Model not loaded - load it in LM Studio',
            updatedAt: new Date().toISOString(),
          });
        }
      }

      if (typeof params.provider.warmupModel === 'function') {
        const res = await params.provider.warmupModel(mod, {
          contextLength: params.roleConfig?.contextLength ?? 8192,
          keepAlive: params.roleConfig?.keepAlive ?? '30m',
          timeoutMs: coldTimeoutMs,
          signal: params.signal,
        });
        this.warmedKeys.add(key);
        this.bypassedKeys.delete(key);
        if (res.tokensPerSec && res.tokensPerSec > 0) {
          this.recordTokenRate(pid, mod, res.tokensPerSec);
        }
        return this.setStatus({
          status: 'ready',
          providerId: pid,
          model: mod,
          message: 'Model ready',
          latencyMs: res.latencyMs,
          tokensPerSec: this.getTokensPerSec(pid, mod) ?? res.tokensPerSec,
          updatedAt: new Date().toISOString(),
        });
      }

      // Mock/simple providers without warmupModel: verify reachability via health()
      const started = Date.now();
      const health = await params.provider.health(params.signal);
      if (!health.ok) {
        if (health.errorInfo?.kind === 'model-not-loaded') {
          return this.setStatus({
            status: 'not-loaded',
            providerId: pid,
            model: mod,
            message: 'Model not loaded - load it in LM Studio',
            updatedAt: new Date().toISOString(),
          });
        }
        return this.setStatus({
          status: 'failed',
          providerId: pid,
          model: mod,
          message: health.errorInfo?.message || health.error || 'Model unreachable',
          updatedAt: new Date().toISOString(),
        });
      }

      this.warmedKeys.add(key);
      return this.setStatus({
        status: 'ready',
        providerId: pid,
        model: mod,
        message: 'Model ready',
        latencyMs: Date.now() - started,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      const info =
        err instanceof ProviderClassifiedError
          ? err.toInfo()
          : classifyProviderError({
              err,
              providerId: pid,
              model: mod,
              providerType: params.provider.type,
            });
      if (info.kind === 'model-not-loaded') {
        return this.setStatus({
          status: 'not-loaded',
          providerId: pid,
          model: mod,
          message: 'Model not loaded - load it in LM Studio',
          updatedAt: new Date().toISOString(),
        });
      }
      return this.setStatus({
        status: 'failed',
        providerId: pid,
        model: mod,
        message: info.message,
        updatedAt: new Date().toISOString(),
      });
    }
  }
}
