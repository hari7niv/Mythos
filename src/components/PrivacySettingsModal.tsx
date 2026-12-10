import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Globe,
  Loader2,
  Lock,
  ShieldCheck,
  WifiOff,
  X,
} from 'lucide-react';
import { modelsBridge } from '@/services/modelsBridge';
import type { PrivacyStatusReport } from '@/types/studio';

interface PrivacySettingsModalProps {
  open: boolean;
  onClose: () => void;
  onOpenModels?: () => void;
}

export const PrivacySettingsModal: React.FC<PrivacySettingsModalProps> = ({
  open,
  onClose,
  onOpenModels,
}) => {
  const [report, setReport] = useState<PrivacyStatusReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadReport = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      setReport(await modelsBridge.getPrivacyReport());
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    void loadReport();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleToggleBlockAll = async () => {
    if (!report) return;
    setToggling(true);
    setErrorMsg(null);
    try {
      await modelsBridge.setBlockAllNetwork(!report.blockAllNetwork);
      setReport(await modelsBridge.getPrivacyReport());
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setToggling(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Privacy settings"
    >
      <div className="w-full max-w-xl rounded-surface border border-border bg-bg shadow-float overflow-hidden">
        <div className="px-5 py-4 border-b border-border flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-accent" />
            <h2 className="text-base font-semibold text-text">
              Privacy &amp; network
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close privacy settings"
            className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-surface"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {errorMsg && (
            <div
              role="alert"
              className="px-3.5 py-2.5 rounded-surface border border-danger/30 bg-danger/10 text-xs text-danger flex items-center gap-2"
            >
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {loading || !report ? (
            <div className="py-8 flex items-center justify-center gap-2 text-xs text-text-muted">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Checking network guard configuration…</span>
            </div>
          ) : (
            <>
              {/* Plain privacy statement */}
              <div className="rounded-surface border border-border bg-surface p-4 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-text">
                  <ShieldCheck className="w-4 h-4 text-success" />
                  <span>Local-first guarantee</span>
                </div>
                <p className="text-xs text-text leading-relaxed">
                  {report.statement}
                </p>
                <div className="text-[11px] text-text-muted">
                  Telemetry: <strong className="text-text">Off (zero telemetry)</strong>
                  {' · '}Storage: <strong className="text-text">Local SQLite per book</strong>
                </div>
              </div>

              {/* One-click Block all network switch */}
              <div className="rounded-surface border border-border bg-bg p-4 flex items-center justify-between gap-4">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2 text-sm font-medium text-text">
                    <WifiOff className="w-4 h-4 text-text-muted" />
                    <span>Block all network</span>
                  </div>
                  <p className="text-xs text-text-muted">
                    Immediately blocks all outbound HTTP/HTTPS/WebSocket traffic
                    including local AI ports, leaving only offline deterministic
                    checks, spellcheck, and SQLite editing.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={report.blockAllNetwork}
                  aria-label="Block all network"
                  disabled={toggling}
                  onClick={() => void handleToggleBlockAll()}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border transition-colors duration-ui ${
                    report.blockAllNetwork
                      ? 'bg-danger border-danger'
                      : 'bg-surface border-border'
                  } disabled:opacity-50`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-bg shadow transition-transform duration-ui ${
                      report.blockAllNetwork ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {/* Allowed hosts allowlist */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                    Allowed hosts ({report.allowedHosts.length})
                  </h3>
                  {onOpenModels && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenModels();
                      }}
                      className="text-xs text-accent hover:underline"
                    >
                      Edit in Models settings
                    </button>
                  )}
                </div>

                {report.blockAllNetwork ? (
                  <div className="rounded-surface border border-border bg-surface/50 px-3.5 py-3 text-xs text-text-muted">
                    None — all network connections are currently blocked.
                  </div>
                ) : report.allowedHosts.length === 0 ? (
                  <div className="rounded-surface border border-border bg-surface/50 px-3.5 py-3 text-xs text-text-muted">
                    No provider endpoints configured. Mythos will make zero
                    network requests.
                  </div>
                ) : (
                  <div className="divide-y divide-border rounded-surface border border-border overflow-hidden">
                    {report.allowedHosts.map((host) => (
                      <div
                        key={host.origin}
                        className="px-3.5 py-2.5 bg-bg flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-mono text-text truncate">
                            <Globe className="w-3.5 h-3.5 text-text-muted shrink-0" />
                            <span>{host.origin}</span>
                          </div>
                          <div className="text-[11px] text-text-muted mt-0.5 truncate">
                            Used by: {host.providerNames.join(', ')}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                            host.kind === 'local'
                              ? 'bg-success/10 text-success border-success/25'
                              : host.kind === 'trusted-lan'
                                ? 'bg-warning/10 text-warning border-warning/25'
                                : 'bg-danger/10 text-danger border-danger/25'
                          }`}
                        >
                          {host.kind === 'local'
                            ? 'Localhost'
                            : host.kind === 'trusted-lan'
                              ? 'Trusted LAN'
                              : 'Cloud host'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="px-5 py-3 border-t border-border bg-surface/50 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-95"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
