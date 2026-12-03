import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  RICH_MESSAGE_MAX_CHARS,
  TELEGRAM_MAX_MESSAGE_LENGTH,
  buildRichMarkdownMessage,
  buildRichTelegramPayload,
  buildTelegramPayload,
  formatNewsRichMarkdown,
  postTelegram,
  sendTelegramRichMarkdown,
} from "../src/telegram.js";
import { LRM, RLM } from "../src/utils.js";

describe("telegram", () => {
  const item = {
    title: "Omarchy 4.5",
    link: "https://omarchy.org/news/test_(v1)",
    author: "DHH",
    date: "2026-11-20T15:00:00Z",
  };

  it("buildTelegramPayload formats Persian HTML message with RTL, meta, and inline keyboard", () => {
    const payload = buildTelegramPayload(
      item,
      {
        success: true,
        title: "انتشار نسخه جدید Omarchy",
        description: "پاراگراف اول\nپاراگراف دوم <tag>",
      },
      { chatId: "-1001", topicId: "42" },
    );

    assert.equal(payload.chat_id, "-1001");
    assert.equal(payload.message_thread_id, 42);
    assert.equal(payload.parse_mode, "HTML");
    assert.ok(payload.text.startsWith(`${RLM}📰 <b>انتشار نسخه جدید Omarchy</b>`));
    assert.ok(payload.text.includes(`${RLM}پاراگراف اول\n${RLM}پاراگراف دوم &lt;tag&gt;`));
    assert.ok(payload.text.includes("✍️ DHH"));
    assert.ok(
      payload.text.includes(
        `${LRM}🆔 <a href="https://t.me/OmarchyParsi">@OmarchyParsi</a>`,
      ),
    );
    assert.equal(
      payload.reply_markup.inline_keyboard[0][0].url,
      item.link,
    );
  });

  it("buildTelegramPayload formats English fallback without forcing RLM and omits topicId when unset", () => {
    const payload = buildTelegramPayload(
      { link: "https://omarchy.org/news/test" },
      {
        success: false,
        title: "Omarchy & Linux",
        description: "English fallback",
      },
      { chatId: "-1001", topicId: "" },
    );

    assert.equal("message_thread_id" in payload, false);
    assert.ok(payload.text.startsWith("📰 <b>Omarchy &amp; Linux</b>"));
    assert.ok(payload.text.includes("\n\nEnglish fallback\n\n"));
  });

  it("buildTelegramPayload guards against Telegram's 4096-character limit", () => {
    const payload = buildTelegramPayload(
      { link: "https://omarchy.org/news/long" },
      {
        success: true,
        title: "خبر طولانی",
        description: "ت".repeat(5000),
      },
      { chatId: "-1001" },
    );

    assert.ok(payload.text.length <= TELEGRAM_MAX_MESSAGE_LENGTH);
    assert.ok(payload.text.includes("…"));
  });

  it("buildRichMarkdownMessage auto-detects RTL and validates empty/oversized content", () => {
    const persian = buildRichMarkdownMessage("## عنوان خبر");
    assert.deepEqual(persian, { markdown: "## عنوان خبر", is_rtl: true });

    const english = buildRichMarkdownMessage("## English", {
      skipEntityDetection: true,
    });
    assert.deepEqual(english, {
      markdown: "## English",
      skip_entity_detection: true,
    });

    const forcedLtr = buildRichMarkdownMessage("سلام", { isRtl: false });
    assert.equal(forcedLtr.is_rtl, false);

    assert.throws(() => buildRichMarkdownMessage("   "), {
      message: "Rich message markdown content cannot be empty.",
    });

    assert.throws(
      () => buildRichMarkdownMessage("a".repeat(RICH_MESSAGE_MAX_CHARS + 1)),
      /exceeds Telegram's/,
    );
  });

  it("formatNewsRichMarkdown and buildRichTelegramPayload escape markdown and URLs", () => {
    const rich = formatNewsRichMarkdown(item, {
      success: true,
      title: "انتشار *نسخه* جدید",
      description: "توضیحات با [لینک] و #تگ",
    });

    assert.equal(rich.is_rtl, true);
    assert.ok(rich.markdown.startsWith("### 📰 انتشار \\*نسخه\\* جدید"));
    assert.ok(rich.markdown.includes("توضیحات با \\[لینک\\] و \\#تگ"));
    assert.ok(
      rich.markdown.includes(
        "[مطالعه خبر اصلی در Omarchy](https://omarchy.org/news/test_(v1\\))",
      ),
    );

    const payload = buildRichTelegramPayload(
      item,
      { success: true, title: "عنوان", description: "متن" },
      { chatId: "-1001", topicId: "7" },
    );
    assert.equal(payload.chat_id, "-1001");
    assert.equal(payload.message_thread_id, 7);
    assert.ok(payload.rich_message.markdown.includes("عنوان"));
  });

  it("postTelegram retries on 429 with retry_after and succeeds on next attempt", async () => {
    let calls = 0;
    const sleeps = [];
    const mockFetch = async () => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: false,
          status: 429,
          json: async () => ({ ok: false, parameters: { retry_after: 3 } }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 99 } }),
      };
    };

    const result = await postTelegram(
      "sendMessage",
      { chat_id: "1", text: "hi" },
      {
        botToken: "tok",
        fetchImpl: mockFetch,
        sleepImpl: async (ms) => sleeps.push(ms),
      },
    );

    assert.equal(calls, 2);
    assert.deepEqual(sleeps, [4000]);
    assert.equal(result.ok, true);
  });

  it("sendTelegramRichMarkdown returns payload without calling network in dryRun mode", async () => {
    let called = false;
    const res = await sendTelegramRichMarkdown("سلام **دنیا**", {
      dryRun: true,
      chatId: "-1001",
      topicId: "5",
      fetchImpl: async () => {
        called = true;
      },
    });

    assert.equal(called, false);
    assert.equal(res.dryRun, true);
    assert.equal(res.payload.chat_id, "-1001");
    assert.equal(res.payload.message_thread_id, 5);
    assert.equal(res.payload.rich_message.is_rtl, true);
  });
});
