import fs from "node:fs";

export const DEFAULT_STATE_FILE = "state.json";
export const MAX_PROCESSED_IDS = 100;

export function loadState(stateFile = DEFAULT_STATE_FILE) {
  if (!fs.existsSync(stateFile)) {
    return { lastItemId: null, processedIds: [] };
  }

  const parsed = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  const processedIds = Array.isArray(parsed.processedIds)
    ? parsed.processedIds
    : parsed.lastItemId
      ? [parsed.lastItemId]
      : [];

  return {
    ...parsed,
    lastItemId: parsed.lastItemId ?? null,
    processedIds,
  };
}

export function saveState(state, stateFile = DEFAULT_STATE_FILE) {
  const uniqueIds = [...new Set(state.processedIds ?? [])].slice(
    -MAX_PROCESSED_IDS,
  );

  const payload = {
    lastItemId: state.lastItemId ?? null,
    processedIds: uniqueIds,
    updatedAt: state.updatedAt,
  };

  if (state.feedUrl) payload.feedUrl = state.feedUrl;
  if (state.etag) payload.etag = state.etag;
  if (state.lastModified) payload.lastModified = state.lastModified;

  fs.writeFileSync(stateFile, JSON.stringify(payload, null, 2) + "\n");
}

export function getNewItems(items, lastItemId, processedIds = []) {
  if (!items || items.length === 0) {
    return { status: "empty", items: [] };
  }

  if (!lastItemId) {
    return { status: "baseline", items: [items[0]] };
  }

  const previousIndex = items.findIndex((item) => item.id === lastItemId);

  if (previousIndex === 0) {
    return { status: "up-to-date", items: [] };
  }

  const candidateItems =
    previousIndex === -1
      ? // If the old article has fallen out of the feed, avoid flooding.
        [items[0]]
      : items.slice(0, previousIndex).reverse();

  const processedSet = new Set(processedIds);
  const newItems = candidateItems.filter((item) => !processedSet.has(item.id));

  if (newItems.length === 0) {
    return { status: "up-to-date", items: [] };
  }

  return {
    status: "new",
    items: newItems,
  };
}
