import React, { useEffect, useState } from 'react';
import { Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { factsBridge } from '@/services/factsBridge';
import type {
  AttributeCardinality,
  AttributeDefinition,
  AttributeKind,
  AttributeRegistryConfig,
} from '@/types/studio';

interface AttributeRegistryModalProps {
  open: boolean;
  onClose: () => void;
}

function synonymsToText(synonyms: Record<string, string>): string {
  return Object.entries(synonyms)
    .map(([k, v]) => `${k} -> ${v}`)
    .join(', ');
}

function parseSynonymsText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of text.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const sep = trimmed.includes('->') ? '->' : trimmed.includes(':') ? ':' : '=';
    const idx = trimmed.indexOf(sep);
    if (idx === -1) continue;
    const rawKey = trimmed.slice(0, idx).trim().toLowerCase();
    const rawVal = trimmed.slice(idx + sep.length).trim().toLowerCase();
    if (rawKey && rawVal) out[rawKey] = rawVal;
  }
  return out;
}

export const AttributeRegistryModal: React.FC<AttributeRegistryModalProps> = ({
  open,
  onClose,
}) => {
  const [config, setConfig] = useState<AttributeRegistryConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);

  // Edit / New attribute fields
  const [formOpen, setFormOpen] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [labelInput, setLabelInput] = useState('');
  const [kindInput, setKindInput] = useState<AttributeKind>('trait');
  const [cardinalityInput, setCardinalityInput] =
    useState<AttributeCardinality>('single');
  const [aliasesInput, setAliasesInput] = useState('');
  const [synonymsInput, setSynonymsInput] = useState('');
  const [terminalInput, setTerminalInput] = useState('');

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    factsBridge
      .getRegistry()
      .then((res) => {
        if (res) setConfig(res);
      })
      .finally(() => setLoading(false));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (formOpen) setFormOpen(false);
        else onClose();
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [open, formOpen, onClose]);

  if (!open) return null;

  const openAdd = () => {
    setEditingKey(null);
    setKeyInput('');
    setLabelInput('');
    setKindInput('trait');
    setCardinalityInput('single');
    setAliasesInput('');
    setSynonymsInput('');
    setTerminalInput('');
    setFormOpen(true);
  };

  const openEdit = (def: AttributeDefinition) => {
    setEditingKey(def.key);
    setKeyInput(def.key);
    setLabelInput(def.label);
    setKindInput(def.kind);
    setCardinalityInput(def.cardinality);
    setAliasesInput(def.aliases.join(', '));
    setSynonymsInput(synonymsToText(def.synonyms));
    setTerminalInput(def.terminalValues.join(', '));
    setFormOpen(true);
  };

  const persist = async (next: AttributeRegistryConfig) => {
    setSaving(true);
    try {
      const saved = await factsBridge.saveRegistry(next);
      if (saved) setConfig(saved);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAttr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;
    const cleanKey = (keyInput || labelInput)
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '_');
    if (!cleanKey) return;

    const newDef: AttributeDefinition = {
      key: cleanKey,
      label: labelInput.trim() || cleanKey,
      kind: kindInput,
      cardinality: cardinalityInput,
      aliases: aliasesInput
        .split(',')
        .map((a) => a.trim().toLowerCase())
        .filter(Boolean),
      synonyms: parseSynonymsText(synonymsInput),
      terminalValues: terminalInput
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
    };

    const existingIdx = config.attributes.findIndex(
      (a) => a.key === (editingKey || cleanKey)
    );
    const nextAttrs = [...config.attributes];
    if (existingIdx >= 0) {
      nextAttrs[existingIdx] = newDef;
    } else {
      nextAttrs.push(newDef);
    }

    await persist({ ...config, attributes: nextAttrs });
    setFormOpen(false);
  };

  const handleDelete = async (key: string) => {
    if (!config) return;
    await persist({
      ...config,
      attributes: config.attributes.filter((a) => a.key !== key),
    });
  };

  const handleReset = async () => {
    setSaving(true);
    try {
      const reset = await factsBridge.resetRegistry();
      if (reset) setConfig(reset);
      setFormOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const kindGroups: Array<{ kind: AttributeKind; title: string; subtitle: string }> = [
    {
      kind: 'trait',
      title: 'Permanent traits',
      subtitle: 'Apply across all story times; changes require explicit canon confirmation',
    },
    {
      kind: 'state',
      title: 'Dynamic states',
      subtitle: 'Latest fact at or before story time supersedes earlier states',
    },
    {
      kind: 'mutable',
      title: 'Mutable facts',
      subtitle: 'Evolve cleanly across chapters by story time',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl max-h-[85vh] rounded-surface border border-border bg-bg shadow-float flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-border flex items-center justify-between gap-4 shrink-0">
          <div>
            <h2 className="text-base font-semibold text-text">
              Attribute registry
            </h2>
            <p className="text-xs text-text-muted mt-0.5">
              Define tracked traits, states, synonym normalization rules, and terminal values
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
            aria-label="Close attribute registry"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {loading ? (
            <p className="text-sm text-text-muted py-6 text-center">
              Loading attribute registry…
            </p>
          ) : !config ? (
            <p className="text-sm text-text-muted py-6 text-center">
              Attribute registry is available in the desktop app.
            </p>
          ) : (
            <>
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-text-muted tabular-nums">
                  {config.attributes.length} attributes configured
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleReset}
                    disabled={saving}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-control border border-border text-xs font-medium text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui disabled:opacity-50"
                  >
                    <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>Reset defaults</span>
                  </button>
                  <button
                    type="button"
                    onClick={openAdd}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 transition-opacity duration-ui"
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={1.75} />
                    <span>Add attribute</span>
                  </button>
                </div>
              </div>

              {formOpen && (
                <form
                  onSubmit={handleSaveAttr}
                  className="p-4 rounded-surface border border-border bg-surface space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-text">
                      {editingKey ? `Edit “${editingKey}”` : 'New attribute'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setFormOpen(false)}
                      className="text-xs text-text-muted hover:text-text"
                    >
                      Cancel
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <label className="space-y-1 text-xs">
                      <span className="text-text-muted">Key</span>
                      <input
                        type="text"
                        value={keyInput}
                        onChange={(e) => setKeyInput(e.target.value)}
                        disabled={Boolean(editingKey)}
                        placeholder="e.g. eye_color"
                        className="w-full px-2.5 py-1.5 rounded-control border border-border bg-bg text-sm text-text outline-none disabled:opacity-60"
                        required
                      />
                    </label>
                    <label className="space-y-1 text-xs">
                      <span className="text-text-muted">Display label</span>
                      <input
                        type="text"
                        value={labelInput}
                        onChange={(e) => setLabelInput(e.target.value)}
                        placeholder="e.g. Eye color"
                        className="w-full px-2.5 py-1.5 rounded-control border border-border bg-bg text-sm text-text outline-none"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <label className="space-y-1 text-xs">
                      <span className="text-text-muted">Kind</span>
                      <select
                        value={kindInput}
                        onChange={(e) => setKindInput(e.target.value as AttributeKind)}
                        className="w-full px-2.5 py-1.5 rounded-control border border-border bg-bg text-sm text-text outline-none"
                      >
                        <option value="trait">trait (permanent)</option>
                        <option value="state">state (supersedes by time)</option>
                        <option value="mutable">mutable (evolves by time)</option>
                      </select>
                    </label>
                    <label className="space-y-1 text-xs">
                      <span className="text-text-muted">Cardinality</span>
                      <select
                        value={cardinalityInput}
                        onChange={(e) =>
                          setCardinalityInput(e.target.value as AttributeCardinality)
                        }
                        className="w-full px-2.5 py-1.5 rounded-control border border-border bg-bg text-sm text-text outline-none"
                      >
                        <option value="single">single value</option>
                        <option value="multi">multi value</option>
                      </select>
                    </label>
                  </div>

                  <label className="block space-y-1 text-xs">
                    <span className="text-text-muted">
                      Aliases (comma-separated)
                    </span>
                    <input
                      type="text"
                      value={aliasesInput}
                      onChange={(e) => setAliasesInput(e.target.value)}
                      placeholder="eye color, eyes"
                      className="w-full px-2.5 py-1.5 rounded-control border border-border bg-bg text-sm text-text outline-none"
                    />
                  </label>

                  <label className="block space-y-1 text-xs">
                    <span className="text-text-muted">
                      Normalization synonyms (comma-separated, e.g. emerald -&gt; green, jade -&gt; green)
                    </span>
                    <input
                      type="text"
                      value={synonymsInput}
                      onChange={(e) => setSynonymsInput(e.target.value)}
                      placeholder="emerald -> green, raven -> black"
                      className="w-full px-2.5 py-1.5 rounded-control border border-border bg-bg text-sm text-text outline-none"
                    />
                  </label>

                  <label className="block space-y-1 text-xs">
                    <span className="text-text-muted">
                      Terminal values (comma-separated, e.g. dead)
                    </span>
                    <input
                      type="text"
                      value={terminalInput}
                      onChange={(e) => setTerminalInput(e.target.value)}
                      placeholder="dead"
                      className="w-full px-2.5 py-1.5 rounded-control border border-border bg-bg text-sm text-text outline-none"
                    />
                  </label>

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="submit"
                      disabled={saving}
                      className="px-3.5 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 disabled:opacity-50"
                    >
                      Save attribute
                    </button>
                  </div>
                </form>
              )}

              {kindGroups.map((group) => {
                const items = config.attributes.filter((a) => a.kind === group.kind);
                return (
                  <section key={group.kind} className="space-y-2">
                    <div>
                      <h3 className="text-sm font-semibold text-text">{group.title}</h3>
                      <p className="text-xs text-text-muted">{group.subtitle}</p>
                    </div>
                    <div className="divide-y divide-border rounded-surface border border-border">
                      {items.map((def) => {
                        const synCount = Object.keys(def.synonyms || {}).length;
                        return (
                          <div
                            key={def.key}
                            className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-medium text-text">
                                  {def.label}
                                </span>
                                <span className="text-xs text-text-muted font-mono">
                                  {def.key}
                                </span>
                                <span className="text-xs px-1.5 py-0.5 rounded-control bg-surface text-text-muted">
                                  {def.cardinality}
                                </span>
                                {def.terminalValues.length > 0 && (
                                  <span className="text-xs px-1.5 py-0.5 rounded-control bg-surface text-danger">
                                    terminal: {def.terminalValues.join(', ')}
                                  </span>
                                )}
                              </div>
                              {synCount > 0 && (
                                <p className="text-xs text-text-muted truncate mt-0.5">
                                  {synonymsToText(def.synonyms)}
                                </p>
                              )}
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => openEdit(def)}
                                className="px-2 py-1 rounded-control text-xs text-text-muted hover:text-text hover:bg-surface"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDelete(def.key)}
                                className="p-1 rounded-control text-text-muted hover:text-danger hover:bg-surface"
                                aria-label={`Delete ${def.key}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
