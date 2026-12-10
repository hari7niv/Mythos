import type {
  LibraryIndex,
  SeriesRecord,
  SeriesSharedCanon,
} from '@/types/studio';

export const seriesBridge = {
  async list(): Promise<SeriesRecord[]> {
    if (window.electronAPI?.series?.list) {
      return window.electronAPI.series.list();
    }
    return [];
  },

  async create(input: {
    name: string;
    description?: string;
    bookIds?: string[];
  }): Promise<SeriesRecord | null> {
    if (window.electronAPI?.series?.create) {
      return window.electronAPI.series.create(input);
    }
    return null;
  },

  async update(
    seriesId: string,
    patch: { name?: string; description?: string; bookIds?: string[] }
  ): Promise<SeriesRecord | null> {
    if (window.electronAPI?.series?.update) {
      return window.electronAPI.series.update(seriesId, patch);
    }
    return null;
  },

  async remove(seriesId: string): Promise<{ ok: boolean }> {
    if (window.electronAPI?.series?.delete) {
      return window.electronAPI.series.delete(seriesId);
    }
    return { ok: false };
  },

  async assignBook(
    bookId: string,
    seriesId: string | null,
    order?: number
  ): Promise<LibraryIndex | null> {
    if (window.electronAPI?.series?.assignBook) {
      return window.electronAPI.series.assignBook(bookId, seriesId, order);
    }
    return null;
  },

  async getSharedCanon(seriesId: string): Promise<SeriesSharedCanon | null> {
    if (window.electronAPI?.series?.getSharedCanon) {
      return window.electronAPI.series.getSharedCanon(seriesId);
    }
    return null;
  },
};
