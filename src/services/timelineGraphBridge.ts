import type {
  DerivedRelationshipGraph,
  ProjectDeltaPayload,
  TimelineEventRecord,
  TimelineFilterState,
  TimelineOrderMode,
} from '@/types/studio';

export const timelineGraphBridge = {
  async queryTimelineEvents(
    bookId: string,
    filter: Partial<TimelineFilterState>
  ): Promise<TimelineEventRecord[] | null> {
    if (window.electronAPI?.timeline?.queryEvents) {
      return window.electronAPI.timeline.queryEvents(bookId, filter);
    }
    return null;
  },

  async addManualEvent(
    bookId: string,
    input: {
      chapterNumber: number;
      title: string;
      summary: string;
      track?: string;
      sceneId?: string;
      locationId?: string | null;
      participantIds?: string[];
    }
  ): Promise<TimelineEventRecord | null> {
    if (window.electronAPI?.timeline?.addManualEvent) {
      return window.electronAPI.timeline.addManualEvent(bookId, input);
    }
    return null;
  },

  async updateEvent(
    bookId: string,
    eventId: string,
    patch: {
      chapterNumber?: number;
      title?: string;
      summary?: string;
      track?: string;
      sceneId?: string | null;
      locationId?: string | null;
      participantIds?: string[];
    }
  ): Promise<TimelineEventRecord | null> {
    if (window.electronAPI?.timeline?.updateEvent) {
      return window.electronAPI.timeline.updateEvent(bookId, eventId, patch);
    }
    return null;
  },

  async reorderEvents(
    bookId: string,
    draggedId: string,
    targetId: string,
    orderMode?: TimelineOrderMode
  ): Promise<TimelineEventRecord[] | null> {
    if (window.electronAPI?.timeline?.reorderEvents) {
      return window.electronAPI.timeline.reorderEvents(
        bookId,
        draggedId,
        targetId,
        orderMode
      );
    }
    return null;
  },

  async getDerivedGraph(
    bookId: string,
    upToStoryTime: number
  ): Promise<DerivedRelationshipGraph | null> {
    if (window.electronAPI?.graph?.getDerived) {
      return window.electronAPI.graph.getDerived(bookId, upToStoryTime);
    }
    return null;
  },

  onProjectDelta(cb: (delta: ProjectDeltaPayload) => void): () => void {
    if (window.electronAPI?.delta?.onProjectDelta) {
      return window.electronAPI.delta.onProjectDelta(cb);
    }
    return () => {};
  },
};
