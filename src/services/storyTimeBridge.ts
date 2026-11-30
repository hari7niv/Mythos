import type {
  EntityStateSnapshot,
  SceneItem,
  SceneTimeMode,
  SceneTimeSuggestion,
  StoryTimeAnchor,
  StoryTimeOrderItem,
} from '@/types/studio';

const MIN_GAP = 1e-4;
const STEP = 1000;

export function defaultStoryTime(chapterNumber: number, sequenceIndex: number): number {
  return chapterNumber * 1000 + sequenceIndex;
}

function computeOrderInMemory(
  scenes: Record<string, SceneItem>,
  sceneId: string,
  mode: SceneTimeMode,
  anchor?: StoryTimeAnchor
): StoryTimeOrderItem[] {
  const list = Object.values(scenes)
    .map((s) => ({
      sceneId: s.id,
      title: s.title,
      chapterNumber: s.chapterNumber,
      sequenceIndex: s.sequenceIndex,
      storyTime: s.storyTime ?? defaultStoryTime(s.chapterNumber, s.sequenceIndex),
      timeMode: (s.timeMode || 'present') as SceneTimeMode,
    }))
    .sort((a, b) => a.storyTime - b.storyTime || a.sequenceIndex - b.sequenceIndex);

  const target = list.find((s) => s.sceneId === sceneId);
  if (!target) return list;

  if (mode === 'present' && !anchor) {
    target.storyTime = defaultStoryTime(target.chapterNumber, target.sequenceIndex);
    target.timeMode = 'present';
  } else if (anchor) {
    const others = list.filter((s) => s.sceneId !== sceneId);
    const findIdx = (id: string) => others.findIndex((o) => o.sceneId === id);

    const renormalize = () => {
      others.forEach((o, i) => {
        o.storyTime = (i + 1) * STEP;
      });
    };

    let nextTime = target.storyTime;
    if ('before' in anchor) {
      const idx = findIdx(anchor.before);
      if (idx <= 0) nextTime = (others[0]?.storyTime ?? STEP) - STEP;
      else {
        if (others[idx].storyTime - others[idx - 1].storyTime < MIN_GAP) renormalize();
        nextTime = (others[idx - 1].storyTime + others[idx].storyTime) / 2;
      }
    } else if ('after' in anchor) {
      const idx = findIdx(anchor.after);
      if (idx === -1 || idx === others.length - 1) {
        nextTime = (others[others.length - 1]?.storyTime ?? 0) + STEP;
      } else {
        if (others[idx + 1].storyTime - others[idx].storyTime < MIN_GAP) renormalize();
        nextTime = (others[idx].storyTime + others[idx + 1].storyTime) / 2;
      }
    } else {
      const idxA = findIdx(anchor.between[0]);
      const idxB = findIdx(anchor.between[1]);
      if (idxA !== -1 && idxB !== -1) {
        const low = Math.min(idxA, idxB);
        const high = Math.max(idxA, idxB);
        if (others[high].storyTime - others[low].storyTime < MIN_GAP) renormalize();
        nextTime = (others[low].storyTime + others[high].storyTime) / 2;
      }
    }

    target.storyTime = nextTime;
    target.timeMode = mode;
  } else {
    target.timeMode = mode;
  }

  return [...list].sort(
    (a, b) => a.storyTime - b.storyTime || a.sequenceIndex - b.sequenceIndex
  );
}

export const storyTimeBridge = {
  async placeScene(
    bookId: string,
    sceneId: string,
    mode: SceneTimeMode,
    anchor: StoryTimeAnchor | undefined,
    fallbackScenes: Record<string, SceneItem>
  ): Promise<StoryTimeOrderItem[]> {
    if (window.electronAPI?.storyTime?.placeScene) {
      return window.electronAPI.storyTime.placeScene(bookId, sceneId, mode, anchor);
    }
    return computeOrderInMemory(fallbackScenes, sceneId, mode, anchor);
  },

  async getStoryTimeOrder(
    bookId: string,
    fallbackScenes: Record<string, SceneItem>
  ): Promise<StoryTimeOrderItem[]> {
    if (window.electronAPI?.storyTime?.getStoryTimeOrder) {
      return window.electronAPI.storyTime.getStoryTimeOrder(bookId);
    }
    return Object.values(fallbackScenes)
      .map((s) => ({
        sceneId: s.id,
        title: s.title,
        chapterNumber: s.chapterNumber,
        sequenceIndex: s.sequenceIndex,
        storyTime: s.storyTime ?? defaultStoryTime(s.chapterNumber, s.sequenceIndex),
        timeMode: (s.timeMode || 'present') as SceneTimeMode,
      }))
      .sort((a, b) => a.storyTime - b.storyTime || a.sequenceIndex - b.sequenceIndex);
  },

  async getStateAt(
    bookId: string,
    entityId: string,
    storyTime: number
  ): Promise<EntityStateSnapshot> {
    if (window.electronAPI?.storyTime?.getStateAt) {
      return window.electronAPI.storyTime.getStateAt(bookId, entityId, storyTime);
    }
    return { entityId, storyTime, attributes: {}, facts: [] };
  },

  onTimeSuggestion(cb: (suggestion: SceneTimeSuggestion) => void): () => void {
    if (window.electronAPI?.storyTime?.onTimeSuggestion) {
      return window.electronAPI.storyTime.onTimeSuggestion(cb);
    }
    return () => {};
  },
};
