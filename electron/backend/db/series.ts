import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { SeriesRecord } from '../../../src/types/studio';

interface SeriesDiskShape {
  series: SeriesRecord[];
}

export class SeriesStore {
  private readonly filePath: string;

  constructor(userDataPath: string) {
    this.filePath = path.join(userDataPath, 'mythos-series.json');
  }

  private readRaw(): SeriesDiskShape {
    try {
      if (!fs.existsSync(this.filePath)) {
        return { series: [] };
      }
      const parsed = JSON.parse(
        fs.readFileSync(this.filePath, 'utf-8')
      ) as Partial<SeriesDiskShape>;
      return {
        series: Array.isArray(parsed.series)
          ? parsed.series.map((s) => ({
              ...s,
              bookIds: Array.isArray(s.bookIds) ? [...s.bookIds] : [],
            }))
          : [],
      };
    } catch {
      return { series: [] };
    }
  }

  private writeRaw(data: SeriesDiskShape): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(data, null, 2), 'utf-8');
  }

  listSeries(): SeriesRecord[] {
    return this.readRaw().series.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    );
  }

  getSeriesById(seriesId: string): SeriesRecord | null {
    return this.readRaw().series.find((s) => s.id === seriesId) ?? null;
  }

  getSeriesForBook(
    bookId: string
  ): { series: SeriesRecord; order: number } | null {
    for (const s of this.readRaw().series) {
      const idx = s.bookIds.indexOf(bookId);
      if (idx >= 0) {
        return { series: s, order: idx + 1 };
      }
    }
    return null;
  }

  createSeries(input: {
    name: string;
    description?: string;
    bookIds?: string[];
  }): SeriesRecord {
    const raw = this.readRaw();
    const now = new Date().toISOString();
    const initialIds = Array.from(new Set(input.bookIds || []));

    // Ensure assigned books don't remain duplicated in other series
    for (const existing of raw.series) {
      existing.bookIds = existing.bookIds.filter(
        (bid) => !initialIds.includes(bid)
      );
    }

    const record: SeriesRecord = {
      id: `ser_${crypto.randomUUID().slice(0, 10)}`,
      name: input.name.trim() || 'Untitled Series',
      description: input.description?.trim() || undefined,
      bookIds: initialIds,
      createdAt: now,
      updatedAt: now,
    };

    raw.series.push(record);
    this.writeRaw(raw);
    return record;
  }

  updateSeries(
    seriesId: string,
    patch: { name?: string; description?: string; bookIds?: string[] }
  ): SeriesRecord | null {
    const raw = this.readRaw();
    const target = raw.series.find((s) => s.id === seriesId);
    if (!target) return null;

    if (typeof patch.name === 'string' && patch.name.trim()) {
      target.name = patch.name.trim();
    }
    if (typeof patch.description === 'string') {
      target.description = patch.description.trim() || undefined;
    }
    if (Array.isArray(patch.bookIds)) {
      const uniqueIds = Array.from(new Set(patch.bookIds));
      for (const other of raw.series) {
        if (other.id !== seriesId) {
          other.bookIds = other.bookIds.filter((bid) => !uniqueIds.includes(bid));
        }
      }
      target.bookIds = uniqueIds;
    }
    target.updatedAt = new Date().toISOString();
    this.writeRaw(raw);
    return target;
  }

  deleteSeries(seriesId: string): boolean {
    const raw = this.readRaw();
    const before = raw.series.length;
    raw.series = raw.series.filter((s) => s.id !== seriesId);
    if (raw.series.length === before) return false;
    this.writeRaw(raw);
    return true;
  }

  assignBookToSeries(
    bookId: string,
    seriesId: string | null,
    order?: number
  ): SeriesRecord | null {
    const raw = this.readRaw();
    const now = new Date().toISOString();

    for (const s of raw.series) {
      if (s.bookIds.includes(bookId)) {
        s.bookIds = s.bookIds.filter((id) => id !== bookId);
        s.updatedAt = now;
      }
    }

    if (!seriesId) {
      this.writeRaw(raw);
      return null;
    }

    const target = raw.series.find((s) => s.id === seriesId);
    if (!target) {
      this.writeRaw(raw);
      return null;
    }

    const insertIdx =
      typeof order === 'number' && Number.isFinite(order)
        ? Math.max(0, Math.min(target.bookIds.length, Math.round(order) - 1))
        : target.bookIds.length;
    target.bookIds.splice(insertIdx, 0, bookId);
    target.updatedAt = now;
    this.writeRaw(raw);
    return target;
  }
}
