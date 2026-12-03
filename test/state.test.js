import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MAX_PROCESSED_IDS,
  getNewItems,
  loadState,
  saveState,
} from "../src/state.js";

describe("state", () => {
  const sampleItems = [
    { id: "3", title: "Newest" },
    { id: "2", title: "Middle" },
    { id: "1", title: "Oldest" },
  ];

  it("returns empty when feed has no items", () => {
    assert.deepEqual(getNewItems([], "1"), { status: "empty", items: [] });
  });

  it("sets baseline to newest item on first run", () => {
    assert.deepEqual(getNewItems(sampleItems, null), {
      status: "baseline",
      items: [sampleItems[0]],
    });
  });

  it("returns up-to-date when newest item matches lastItemId", () => {
    assert.deepEqual(getNewItems(sampleItems, "3"), {
      status: "up-to-date",
      items: [],
    });
  });

  it("returns unseen items in chronological (oldest-first) order", () => {
    assert.deepEqual(getNewItems(sampleItems, "1"), {
      status: "new",
      items: [sampleItems[1], sampleItems[0]],
    });
  });

  it("filters out items already present in processedIds", () => {
    assert.deepEqual(getNewItems(sampleItems, "1", ["1", "2"]), {
      status: "new",
      items: [sampleItems[0]],
    });

    assert.deepEqual(getNewItems(sampleItems, "1", ["1", "2", "3"]), {
      status: "up-to-date",
      items: [],
    });
  });

  it("posts only newest item when lastItemId has fallen out of feed", () => {
    assert.deepEqual(getNewItems(sampleItems, "missing-id"), {
      status: "new",
      items: [sampleItems[0]],
    });
  });

  it("loads default state when file does not exist and migrates legacy state", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omarchy-state-"));
    const stateFile = path.join(dir, "state.json");

    try {
      assert.deepEqual(loadState(stateFile), {
        lastItemId: null,
        processedIds: [],
      });

      // Legacy state without processedIds
      fs.writeFileSync(
        stateFile,
        JSON.stringify({ lastItemId: "legacy-1", updatedAt: "2026-11-20T00:00:00.000Z" }),
      );
      assert.deepEqual(loadState(stateFile), {
        lastItemId: "legacy-1",
        processedIds: ["legacy-1"],
        updatedAt: "2026-11-20T00:00:00.000Z",
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("round-trips state including ETag/Last-Modified fields and caps processedIds at 100", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omarchy-state-"));
    const stateFile = path.join(dir, "state.json");

    try {
      const ids = Array.from({ length: MAX_PROCESSED_IDS + 20 }, (_, i) => `id-${i}`);
      // Add duplicates to verify deduplication too
      ids.push("id-0", "id-119");

      saveState(
        {
          lastItemId: "id-119",
          processedIds: ids,
          updatedAt: "2026-11-21T00:00:00.000Z",
          feedUrl: "https://omarchy.org/news/rss.xml",
          etag: '"abc123"',
          lastModified: "Fri, 20 Nov 2026 15:00:00 GMT",
        },
        stateFile,
      );

      const loaded = loadState(stateFile);
      assert.equal(loaded.lastItemId, "id-119");
      assert.equal(loaded.processedIds.length, MAX_PROCESSED_IDS);
      assert.equal(loaded.processedIds[0], "id-20");
      assert.equal(loaded.processedIds.at(-1), "id-119");
      assert.equal(loaded.feedUrl, "https://omarchy.org/news/rss.xml");
      assert.equal(loaded.etag, '"abc123"');
      assert.equal(loaded.lastModified, "Fri, 20 Nov 2026 15:00:00 GMT");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
