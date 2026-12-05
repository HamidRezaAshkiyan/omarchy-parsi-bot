import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { main } from "../src/index.js";

const ETAG = '"feed-v1"';

const FEED_XML = `<?xml version="1.0"?>
<rss version="2.0"><channel><title>Omarchy</title>
<item><guid>a3</guid><title>Third</title><link>https://omarchy.org/news/a3</link><description>Three</description></item>
<item><guid>a2</guid><title>Second</title><link>https://omarchy.org/news/a2</link><description>Two</description></item>
<item><guid>a1</guid><title>First</title><link>https://omarchy.org/news/a1</link><description>One</description></item>
</channel></rss>`;

const ENV = {
  TELEGRAM_BOT_TOKEN: "test-token",
  TELEGRAM_CHAT_ID: "-100",
  RSS_URL: "https://example.test/rss.xml",
};

/**
 * Stubs global fetch: serves the feed with an ETag (304 when it matches) and
 * answers Telegram calls, failing the Nth one with a non-retryable 400.
 */
function installFetchStub({ failTelegramCall } = {}) {
  const calls = { feed: [], telegram: [] };

  globalThis.fetch = async (url, options = {}) => {
    url = String(url);

    if (url.includes("api.telegram.org")) {
      calls.telegram.push(JSON.parse(options.body));

      if (calls.telegram.length === failTelegramCall) {
        return new Response(
          JSON.stringify({ ok: false, description: "Bad Request" }),
          { status: 400 },
        );
      }

      return new Response(JSON.stringify({ ok: true, result: {} }));
    }

    const ifNoneMatch = options.headers?.["If-None-Match"];
    calls.feed.push({ url, ifNoneMatch });

    if (ifNoneMatch === ETAG) {
      return new Response(null, { status: 304, headers: { etag: ETAG } });
    }

    return new Response(FEED_XML, { headers: { etag: ETAG } });
  };

  return calls;
}

describe("main", () => {
  const originalCwd = process.cwd();
  const originalFetch = globalThis.fetch;
  const originalGeminiKey = process.env.GEMINI_API_KEY;
  let dir;

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "omarchy-main-"));
    process.chdir(dir);
    // Skip translation so the test never reaches Gemini.
    delete process.env.GEMINI_API_KEY;
  });

  after(() => {
    process.chdir(originalCwd);
    globalThis.fetch = originalFetch;
    if (originalGeminiKey !== undefined) {
      process.env.GEMINI_API_KEY = originalGeminiKey;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("retries unposted items after a partial failure instead of trusting a 304", async () => {
    fs.writeFileSync(
      "state.json",
      JSON.stringify({ lastItemId: "a1", processedIds: ["a1"] }),
    );

    // Run 1: a2 posts, a3 is rejected by Telegram.
    const run1 = installFetchStub({ failTelegramCall: 2 });
    await assert.rejects(main({ argv: [], env: ENV }), /Telegram error/);
    assert.equal(run1.telegram.length, 2);

    const afterFailure = JSON.parse(fs.readFileSync("state.json", "utf8"));
    assert.equal(afterFailure.lastItemId, "a2");
    assert.equal(
      afterFailure.etag,
      undefined,
      "ETag must not be saved while items are still unposted",
    );

    // Run 2: feed unchanged; a3 must be retried, not skipped via 304.
    const run2 = installFetchStub();
    await main({ argv: [], env: ENV });
    assert.equal(run2.feed[0].ifNoneMatch, undefined);
    assert.equal(run2.telegram.length, 1);
    assert.match(run2.telegram[0].text, /Third/);

    const afterRetry = JSON.parse(fs.readFileSync("state.json", "utf8"));
    assert.equal(afterRetry.lastItemId, "a3");
    assert.deepEqual(afterRetry.processedIds, ["a1", "a2", "a3"]);
    assert.equal(afterRetry.etag, ETAG);

    // Run 3: everything posted, so the conditional request short-circuits.
    const run3 = installFetchStub();
    await main({ argv: [], env: ENV });
    assert.equal(run3.feed[0].ifNoneMatch, ETAG);
    assert.equal(run3.telegram.length, 0);
  });
});
