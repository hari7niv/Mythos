import type {
  AttributeRegistryConfig,
  EntityDossier,
  EntityStateSnapshot,
  UpsertFactInput,
} from '@/types/studio';

export const factsBridge = {
  async getRegistry(): Promise<AttributeRegistryConfig | null> {
    if (window.electronAPI?.facts?.getRegistry) {
      return window.electronAPI.facts.getRegistry();
    }
    return null;
  },

  async saveRegistry(
    config: AttributeRegistryConfig
  ): Promise<AttributeRegistryConfig | null> {
    if (window.electronAPI?.facts?.saveRegistry) {
      return window.electronAPI.facts.saveRegistry(config);
    }
    return config;
  },

  async resetRegistry(): Promise<AttributeRegistryConfig | null> {
    if (window.electronAPI?.facts?.resetRegistry) {
      return window.electronAPI.facts.resetRegistry();
    }
    return null;
  },

  async getStateAt(
    bookId: string,
    entityId: string,
    storyTime: number
  ): Promise<EntityStateSnapshot | null> {
    if (window.electronAPI?.facts?.getStateAt) {
      return window.electronAPI.facts.getStateAt(bookId, entityId, storyTime);
    }
    return null;
  },

  async getEntityDossier(
    bookId: string,
    entityId: string,
    upToStoryTime: number
  ): Promise<EntityDossier | null> {
    if (window.electronAPI?.facts?.getEntityDossier) {
      return window.electronAPI.facts.getEntityDossier(
        bookId,
        entityId,
        upToStoryTime
      );
    }
    return null;
  },

  async upsertFact(
    bookId: string,
    input: UpsertFactInput
  ): Promise<{ id: string } | null> {
    if (window.electronAPI?.facts?.upsertFact) {
      return window.electronAPI.facts.upsertFact(bookId, input);
    }
    return null;
  },
};
