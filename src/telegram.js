import {
  LRM,
  RLM,
  applyRtl,
  containsPersian,
  escapeHtml,
  escapeRichMarkdownText,
  escapeRichMarkdownUrl,
  fetchWithTimeout,
  formatJalaliDate,
  sleep,
  stripHtml,
  truncateAtWord,
} from "./utils.js";
import { translateToPersian } from "./translate.js";

export const TELEGRAM_TIMEOUT_MS = 15000;
export const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
// Telegram Bot API Rich Message limit: up to 32,768 UTF-8 characters.
export const RICH_MESSAGE_MAX_CHARS = 32768;
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

export function buildNewsMetaParts(item) {
  const parts = [];
  const author = stripHtml(item.author);
  const jalaliDate = formatJalaliDate(item.date);

  if (author) {
    parts.push({ icon: "✍️", text: author });
  }
  if (jalaliDate) {
    parts.push({ icon: "📅", text: jalaliDate });
  }

  return parts;
}

export function buildReadMoreKeyboard(item) {
  if (!item.link) return undefined;

  return {
    inline_keyboard: [
      [
        {
          text: "مطالعه خبر اصلی ↗️",
          url: item.link,
        },
      ],
    ],
  };
}

/**
 * Builds an InputRichMessage object for Telegram's sendRichMessage API using
 * Rich Markdown formatting (https://core.telegram.org/bots/api#rich-message-formatting-options).
 */
export function buildRichMarkdownMessage(
  markdown,
  { isRtl, skipEntityDetection = false } = {},
) {
  const normalized = String(markdown).replace(/\r\n/g, "\n").trim();

  if (!normalized) {
    throw new Error("Rich message markdown content cannot be empty.");
  }

  if (normalized.length > RICH_MESSAGE_MAX_CHARS) {
    throw new Error(
      `Rich message exceeds Telegram's ${RICH_MESSAGE_MAX_CHARS}-character limit (${normalized.length} chars).`,
    );
  }

  const richMessage = {
    markdown: normalized,
  };

  if (typeof isRtl === "boolean") {
    richMessage.is_rtl = isRtl;
  } else if (containsPersian(normalized)) {
    richMessage.is_rtl = true;
  }

  if (skipEntityDetection) {
    richMessage.skip_entity_detection = true;
  }

  return richMessage;
}

export function formatNewsRichMarkdown(item, translated) {
  const sections = [`### 📰 ${escapeRichMarkdownText(translated.title)}`];

  if (translated.description) {
    sections.push(escapeRichMarkdownText(translated.description));
  }

  const metaParts = buildNewsMetaParts(item);

  if (metaParts.length > 0) {
    sections.push(
      metaParts
        .map(({ icon, text }) => `${icon} ${escapeRichMarkdownText(text)}`)
        .join(" · "),
    );
  }

  if (item.link) {
    sections.push(
      `[مطالعه خبر اصلی در Omarchy](${escapeRichMarkdownUrl(item.link)})`,
    );
  }

  sections.push(`🆔 [@OmarchyParsi](https://t.me/OmarchyParsi)`);

  return buildRichMarkdownMessage(sections.join("\n\n"), {
    isRtl: Boolean(translated.success),
  });
}

export function buildRichTelegramPayload(
  item,
  translated,
  {
    chatId = process.env.TELEGRAM_CHAT_ID,
    topicId = process.env.TELEGRAM_TOPIC_ID,
  } = {},
) {
  const payload = {
    chat_id: chatId,
    rich_message: formatNewsRichMarkdown(item, translated),
  };

  if (topicId) {
    payload.message_thread_id = Number(topicId);
  }

  const replyMarkup = buildReadMoreKeyboard(item);

  if (replyMarkup) {
    payload.reply_markup = replyMarkup;
  }

  return payload;
}

export function buildTelegramPayload(
  item,
  translated,
  {
    chatId = process.env.TELEGRAM_CHAT_ID,
    topicId = process.env.TELEGRAM_TOPIC_ID,
  } = {},
) {
  // Persian content gets explicit RTL on every paragraph.
  // English fallback gets no direction forcing.
  const contentDirection = translated.success ? RLM : "";

  const headerLine = `${contentDirection}📰 <b>${escapeHtml(translated.title)}</b>`;

  const metaParts = buildNewsMetaParts(item).map(
    ({ icon, text }) => `${icon} ${escapeHtml(text)}`,
  );

  const metaLine = metaParts.length > 0 ? `${RLM}${metaParts.join(" · ")}` : "";

  const sourceLine = `${RLM}<a href="${escapeHtml(
    item.link,
  )}">مطالعه خبر اصلی در Omarchy</a>`;

  // Explicitly keep community attribution LTR / left aligned.
  const communityLine = `${LRM}🆔 <a href="https://t.me/OmarchyParsi">@OmarchyParsi</a>`;

  const suffixParts = [metaLine, sourceLine, communityLine].filter(Boolean);
  const suffix = `\n\n${suffixParts.join("\n\n")}`;

  let descriptionBlock = "";

  if (translated.description) {
    // Telegram's 4096 limit counts visible characters, not HTML markup, so
    // measuring the raw description against the HTML header/suffix is a
    // conservative bound. Trim before escaping so no entity is cut in half.
    const maxDescLength =
      TELEGRAM_MAX_MESSAGE_LENGTH -
      headerLine.length -
      suffix.length -
      (translated.description.match(/\n/g)?.length ?? 0) -
      4; // "\n\n" + RLM + safety margin

    const rawDesc =
      translated.description.length > maxDescLength
        ? `${translated.description.slice(0, Math.max(0, maxDescLength - 1)).trimEnd()}…`
        : translated.description;

    const escapedDesc = escapeHtml(rawDesc);
    const safeDesc = translated.success ? applyRtl(escapedDesc) : escapedDesc;

    if (rawDesc) {
      descriptionBlock = `\n\n${safeDesc}`;
    }
  }

  const text = `${headerLine}${descriptionBlock}${suffix}`;

  const payload = {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: false,
  };

  if (topicId) {
    payload.message_thread_id = Number(topicId);
  }

  const replyMarkup = buildReadMoreKeyboard(item);

  if (replyMarkup) {
    payload.reply_markup = replyMarkup;
  }

  return payload;
}

/**
 * Calls a Telegram Bot API method with timeouts and retries on 429/5xx and
 * transient network errors.
 */
export async function postTelegram(
  method,
  payload,
  {
    botToken = process.env.TELEGRAM_BOT_TOKEN,
    timeoutMs = TELEGRAM_TIMEOUT_MS,
    maxAttempts = 3,
    fetchImpl = fetch,
    sleepImpl = sleep,
  } = {},
) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetchWithTimeout(
        `https://api.telegram.org/bot${botToken}/${method}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        },
        timeoutMs,
        fetchImpl,
      );

      const result = await response.json().catch(() => ({}));

      if (response.ok && result.ok) {
        return result;
      }

      const retryAfterSec = result?.parameters?.retry_after;
      const shouldRetry =
        attempt < maxAttempts &&
        (RETRYABLE_STATUSES.has(response.status) ||
          typeof retryAfterSec === "number");

      if (shouldRetry) {
        const delayMs =
          typeof retryAfterSec === "number"
            ? (retryAfterSec + 1) * 1000
            : attempt * 2000;
        console.warn(
          `Telegram attempt ${attempt}/${maxAttempts} failed (${response.status}). Retrying in ${delayMs / 1000}s...`,
        );
        await sleepImpl(delayMs);
        continue;
      }

      throw new Error(`Telegram error: ${JSON.stringify(result)}`);
    } catch (error) {
      if (
        attempt < maxAttempts &&
        !String(error.message).startsWith("Telegram error:")
      ) {
        const delayMs = attempt * 2000;
        console.warn(
          `Telegram attempt ${attempt}/${maxAttempts} network error: ${error.message}. Retrying in ${delayMs / 1000}s...`,
        );
        await sleepImpl(delayMs);
        continue;
      }

      throw error;
    }
  }
}

/**
 * Sends a Rich Markdown message using Telegram Bot API's sendRichMessage method.
 */
export async function sendTelegramRichMarkdown(
  markdown,
  {
    isRtl,
    skipEntityDetection = false,
    dryRun = false,
    chatId = process.env.TELEGRAM_CHAT_ID,
    topicId = process.env.TELEGRAM_TOPIC_ID,
    botToken = process.env.TELEGRAM_BOT_TOKEN,
    fetchImpl = fetch,
    sleepImpl = sleep,
  } = {},
) {
  const richMessage = buildRichMarkdownMessage(markdown, {
    isRtl,
    skipEntityDetection,
  });

  const payload = {
    chat_id: chatId,
    rich_message: richMessage,
  };

  if (topicId) {
    payload.message_thread_id = Number(topicId);
  }

  if (dryRun) {
    console.log(JSON.stringify(payload, null, 2));
    return { ok: true, dryRun: true, payload };
  }

  if (!botToken || !chatId) {
    throw new Error(
      "Missing Telegram environment variables (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID).",
    );
  }

  return postTelegram("sendRichMessage", payload, {
    botToken,
    fetchImpl,
    sleepImpl,
  });
}

export async function sendTelegramMessage(
  item,
  {
    botToken = process.env.TELEGRAM_BOT_TOKEN,
    chatId = process.env.TELEGRAM_CHAT_ID,
    topicId = process.env.TELEGRAM_TOPIC_ID,
    messageFormat = "html",
    dryRun = false,
    translateImpl = translateToPersian,
    fetchImpl = fetch,
    sleepImpl = sleep,
  } = {},
) {
  const originalDescription = truncateAtWord(stripHtml(item.description), 500);
  const articleText = truncateAtWord(stripHtml(item.content), 1500);

  const translated = await translateImpl(
    stripHtml(item.title),
    originalDescription,
    {
      author: stripHtml(item.author),
      articleText,
    },
  );

  const isRich = messageFormat === "rich_markdown";
  const payload = isRich
    ? buildRichTelegramPayload(item, translated, { chatId, topicId })
    : buildTelegramPayload(item, translated, { chatId, topicId });

  if (dryRun) {
    console.log(
      `\n--- DRY RUN TELEGRAM PAYLOAD (${isRich ? "sendRichMessage" : "sendMessage"}) ---`,
    );
    console.log(
      isRich ? JSON.stringify(payload.rich_message, null, 2) : payload.text,
    );
    if (payload.reply_markup) {
      console.log("Inline keyboard:", JSON.stringify(payload.reply_markup));
    }
    console.log("--- END DRY RUN ---\n");
    return;
  }

  await postTelegram(isRich ? "sendRichMessage" : "sendMessage", payload, {
    botToken,
    fetchImpl,
    sleepImpl,
  });
}
