import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import type {
  EditorWidthPreset,
  ManuscriptFontId,
  ThemeMode,
} from '@/types/studio';

interface TypographyPopoverProps {
  open: boolean;
  onClose: () => void;
}

const FONT_OPTIONS: Array<{ id: ManuscriptFontId; label: string }> = [
  { id: 'newsreader', label: 'Newsreader' },
  { id: 'literata', label: 'Literata' },
  { id: 'lora', label: 'Lora' },
  { id: 'merriweather', label: 'Merriweather' },
  { id: 'source-serif', label: 'Source Serif' },
  { id: 'inter', label: 'Inter' },
  { id: 'jetbrains-mono', label: 'Monospace' },
  { id: 'system', label: 'System' },
];

export const TypographyPopover: React.FC<TypographyPopoverProps> = ({
  open,
  onClose,
}) => {
  const {
    theme,
    setThemeMode,
    globalSettings,
    bookTypographyOverride,
    updateTypography,
    setUseBookTypography,
  } = useStudioStore();

  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [open, onClose]);

  if (!open) return null;

  const isBookOnly = Boolean(bookTypographyOverride);
  const current = bookTypographyOverride || globalSettings.typography;
  const scope = isBookOnly ? 'book' : 'global';

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Text and style settings"
      className="absolute right-6 top-11 z-40 w-80 rounded-surface border border-border bg-bg shadow-float p-4 space-y-4 text-xs"
    >
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold text-text">Text & style</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close text and style"
          className="p-1 rounded-control text-text-muted hover:text-text hover:bg-surface"
        >
          <X className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </div>

      {/* Font Family */}
      <label className="block space-y-1.5">
        <span className="text-text-muted">Font family</span>
        <select
          value={current.fontFamily}
          onChange={(e) =>
            updateTypography(
              { fontFamily: e.target.value as ManuscriptFontId },
              scope
            )
          }
          className="w-full px-2.5 py-1.5 rounded-control border border-border bg-surface text-xs text-text outline-none"
        >
          {FONT_OPTIONS.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
      </label>

      {/* Font Size (14-24px) */}
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <span className="text-text-muted">Font size</span>
          <span className="text-text font-medium tabular-nums">
            {current.fontSize}px
          </span>
        </div>
        <input
          type="range"
          min={14}
          max={24}
          step={1}
          value={current.fontSize}
          onChange={(e) =>
            updateTypography({ fontSize: Number(e.target.value) }, scope)
          }
          className="w-full h-1.5 accent-accent cursor-pointer"
        />
      </div>

      {/* Line Height (1.4-2.0) */}
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <span className="text-text-muted">Line height</span>
          <span className="text-text font-medium tabular-nums">
            {current.lineHeight.toFixed(2)}
          </span>
        </div>
        <input
          type="range"
          min={1.4}
          max={2.0}
          step={0.05}
          value={current.lineHeight}
          onChange={(e) =>
            updateTypography({ lineHeight: Number(e.target.value) }, scope)
          }
          className="w-full h-1.5 accent-accent cursor-pointer"
        />
      </div>

      {/* Paragraph Spacing */}
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <span className="text-text-muted">Paragraph spacing</span>
          <span className="text-text font-medium tabular-nums">
            {current.paragraphSpacing.toFixed(2)}em
          </span>
        </div>
        <input
          type="range"
          min={0.5}
          max={1.8}
          step={0.1}
          value={current.paragraphSpacing}
          onChange={(e) =>
            updateTypography(
              { paragraphSpacing: Number(e.target.value) },
              scope
            )
          }
          className="w-full h-1.5 accent-accent cursor-pointer"
        />
      </div>

      {/* Alignment & Indent */}
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <span className="text-text-muted block">Alignment</span>
          <div className="grid grid-cols-2 gap-1 p-0.5 rounded-surface bg-surface">
            <button
              type="button"
              onClick={() => updateTypography({ textAlign: 'left' }, scope)}
              className={`py-1 rounded-control font-medium transition-colors duration-ui ${
                current.textAlign === 'left'
                  ? 'bg-bg text-text shadow-sm'
                  : 'text-text-muted hover:text-text'
              }`}
            >
              Left
            </button>
            <button
              type="button"
              onClick={() => updateTypography({ textAlign: 'justify' }, scope)}
              className={`py-1 rounded-control font-medium transition-colors duration-ui ${
                current.textAlign === 'justify'
                  ? 'bg-bg text-text shadow-sm'
                  : 'text-text-muted hover:text-text'
              }`}
            >
              Justified
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <span className="text-text-muted block">First-line indent</span>
          <button
            type="button"
            onClick={() =>
              updateTypography(
                { firstLineIndent: !current.firstLineIndent },
                scope
              )
            }
            className={`w-full py-1.5 rounded-control border border-border font-medium transition-colors duration-ui ${
              current.firstLineIndent
                ? 'bg-accent text-bg border-accent'
                : 'bg-surface text-text'
            }`}
          >
            {current.firstLineIndent ? 'On' : 'Off'}
          </button>
        </div>
      </div>

      {/* Editor Width */}
      <div className="space-y-1.5">
        <span className="text-text-muted block">Editor width</span>
        <div className="grid grid-cols-3 gap-1 p-0.5 rounded-surface bg-surface">
          {(['narrow', 'medium', 'wide'] as EditorWidthPreset[]).map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => updateTypography({ editorWidth: w }, scope)}
              className={`py-1 rounded-control font-medium capitalize transition-colors duration-ui ${
                current.editorWidth === w
                  ? 'bg-bg text-text shadow-sm'
                  : 'text-text-muted hover:text-text'
              }`}
            >
              {w}
            </button>
          ))}
        </div>
      </div>

      {/* Theme */}
      <div className="space-y-1.5">
        <span className="text-text-muted block">Theme</span>
        <div className="grid grid-cols-3 gap-1 p-0.5 rounded-surface bg-surface">
          {(
            [
              { id: 'paper', label: 'Light' },
              { id: 'sepia', label: 'Sepia' },
              { id: 'matte', label: 'Dark' },
            ] as Array<{ id: ThemeMode; label: string }>
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setThemeMode(t.id, scope)}
              className={`py-1 rounded-control font-medium transition-colors duration-ui ${
                theme === t.id
                  ? 'bg-bg text-text shadow-sm'
                  : 'text-text-muted hover:text-text'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Scope Checkbox */}
      <label className="pt-2 border-t border-border flex items-center justify-between gap-2 cursor-pointer">
        <span className="text-text">Use for this book only</span>
        <input
          type="checkbox"
          checked={isBookOnly}
          onChange={(e) => setUseBookTypography(e.target.checked)}
          className="accent-accent w-4 h-4 cursor-pointer"
        />
      </label>
    </div>
  );
};
