import type {
  BulkEntityReviewInput,
  EntityReviewBundle,
  SuggestedEntity,
} from '@/types/studio';

export const entitiesBridge = {
  async getSuggested(bookId: string): Promise<SuggestedEntity[]> {
    if (window.electronAPI?.entities?.getSuggested) {
      return window.electronAPI.entities.getSuggested(bookId);
    }
    return [];
  },

  async getReviewBundle(bookId: string): Promise<EntityReviewBundle> {
    if (window.electronAPI?.entities?.getReviewBundle) {
      return window.electronAPI.entities.getReviewBundle(bookId);
    }
    return { suggested: [], confirmed: [], mergeSuggestions: [] };
  },

  async bulkResolveSuggested(
    bookId: string,
    input: BulkEntityReviewInput
  ): Promise<EntityReviewBundle> {
    if (window.electronAPI?.entities?.bulkResolveSuggested) {
      return window.electronAPI.entities.bulkResolveSuggested(bookId, input);
    }
    return { suggested: [], confirmed: [], mergeSuggestions: [] };
  },

  async confirmSuggested(
    bookId: string,
    entityId: string
  ): Promise<SuggestedEntity[]> {
    if (window.electronAPI?.entities?.confirmSuggested) {
      return window.electronAPI.entities.confirmSuggested(bookId, entityId);
    }
    return [];
  },

  async mergeSuggested(
    bookId: string,
    suggestedId: string,
    targetEntityId: string
  ): Promise<SuggestedEntity[]> {
    if (window.electronAPI?.entities?.mergeSuggested) {
      return window.electronAPI.entities.mergeSuggested(
        bookId,
        suggestedId,
        targetEntityId
      );
    }
    return [];
  },

  async ignoreSuggested(
    bookId: string,
    entityId: string
  ): Promise<SuggestedEntity[]> {
    if (window.electronAPI?.entities?.ignoreSuggested) {
      return window.electronAPI.entities.ignoreSuggested(bookId, entityId);
    }
    return [];
  },

  onSuggestedChanged(
    cb: (payload: { bookId: string; suggested: SuggestedEntity[] }) => void
  ): () => void {
    if (window.electronAPI?.entities?.onSuggestedChanged) {
      return window.electronAPI.entities.onSuggestedChanged(cb);
    }
    return () => {};
  },
};
