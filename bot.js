import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { XMLParser } from "fast-xml-parser";

const DRY_RUN =
  process.argv.includes("--dry-run") || process.env.DRY_RUN === "1";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const TOPIC_ID = process.env.TELEGRAM_TOPIC_ID;

const MESSAGE_FORMAT = ["markdown", "rich_markdown"].includes(
  (process.env.TELEGRAM_MESSAGE_FORMAT || "html").toLowerCase(),
)
  ? "rich_markdown"
  : "html";

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

const GEMINI_MODELS = ["gemini-3.8-flash", "gemini-3.5-flash-lite"];

const STATE_FILE = "state.json";
const MAX_PROCESSED_IDS = 100;

const FEED_TIMEOUT_MS = 15000;
const GEMINI_TIMEOUT_MS = 20000;
const TELEGRAM_TIMEOUT_MS = 15000;

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
const INTER_POST_DELAY_MS = 1500;

// Telegram Bot API Rich Message limit: up to 32,768 UTF-8 characters.
const RICH_MESSAGE_MAX_CHARS = 32768;

const RLM = "\u200F";
const LRM = "\u200E";

const FEED_URLS = [
  process.env.RSS_URL,
  "https://omarchy.org/news/rss.xml",
  "https://omarchy.org/news/feed.xml",
  "https://omarchy.org/rss.xml",
  "https://omarchy.org/feed.xml",
].filter(Boolean);

const HTML_ENTITIES = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
  "&#39;": "'",
  "&nbsp;": " ",
  "&rsquo;": "\u2019",
  "&lsquo;": "\u2018",
  "&rdquo;": "\u201D",
  "&ldquo;": "\u201C",
  "&mdash;": "\u2014",
  "&ndash;": "\u2013",
  "&hellip;": "\u2026",
};

const TRANSLATION_SYSTEM_INSTRUCTION = `
You are the Persian editor for a technology community focused on Omarchy.

Translate the given Omarchy news item from English into polished,
natural Persian suitable for publication in a Telegram technology community.

TRANSLATION STYLE:
- Write fluent, idiomatic Persian, not word-for-word machine translation.
- Use contemporary Persian commonly used by Iranian software developers.
- Keep the tone professional, clear, concise, and readable.
- Preserve the exact meaning and factual content.
- Do not add opinions, explanations, or information not present in the source.
- Do not omit meaningful information.
- Prefer natural Persian sentence structure over English sentence structure.
- If full article context is provided, use it to write a clear, informative
  2-3 sentence Persian summary (up to ~450 characters) without inventing facts.

RTL REQUIREMENT:
- Every title and description paragraph MUST begin with a Persian word.
- Never begin a title or paragraph with an English proper noun.
- If the English sentence begins with a name such as "ThePrimeagen",
  restructure it naturally in Persian.
- This is important because the text will be displayed right-to-left.

TECHNICAL TERMINOLOGY:
- Keep established product names, usernames, project names, commands,
  model names, URLs, package names, and version numbers in English.
- Examples: Omarchy, Hyprland, ThePrimeagen, Omakub, Omacom,
  GitHub, Linux, Gemini, Wayland.
- Do not transliterate these names into Persian.
- Translate general technical concepts when there is a natural Persian equivalent.

PERSIAN WRITING:
- Use Persian characters, not Arabic variants.
- Use "ی" instead of "ي".
- Use "ک" instead of "ك".
- Use proper Persian نیم‌فاصله where appropriate.
- Avoid overly formal or literary vocabulary.
- Avoid awkward literal translations from English.
- Keep the title short and news-like.
`.trim();

const TRANSLATION_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    title: {
      type: "STRING",
      description: "Concise Persian news title starting with a Persian word.",
    },
    description: {
      type: "STRING",
      description:
        "Natural Persian news summary starting with a Persian word.",
    },
  },
  required: ["title", "description"],
};

function loadState() {
  if (!fs.existsSync(STATE_FILE)) {
    return { lastItemId: null, processedIds: [] };
  }

  const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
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

function saveState(state) {
  const uniqueIds = [...new Set(state.processedIds ?? [])].slice(
    -MAX_PROCESSED_IDS,
  );

  fs.writeFileSync(
    STATE_FILE,
    JSON.stringify(
      {
        lastItemId: state.lastItemId,
        processedIds: uniqueIds,
        updatedAt: state.updatedAt,
      },
      null,
      2,
    ) + "\n",
  );
}

function decodeHtmlEntities(text = "") {
  return String(text)
    .replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g, (match, hex, dec) => {
      if (hex) {
        const code = Number.parseInt(hex, 16);
        return Number.isNaN(code) ? match : String.fromCodePoint(code);
      }

      if (dec) {
        const code = Number.parseInt(dec, 10);
        return Number.isNaN(code) ? match : String.fromCodePoint(code);
      }

      return HTML_ENTITIES[match.toLowerCase()] ?? match;
    });
}

function escapeHtml(text = "") {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Escapes characters that could unintentionally trigger formatting in Telegram
 * Rich Markdown (https://core.telegram.org/bots/api#rich-message-formatting-options).
 */
export function escapeRichMarkdownText(text = "") {
  return String(text).replace(/([\\*_~`[\]|=$<>#])/g, "\\$1");
}

export function escapeRichMarkdownUrl(url = "") {
  return String(url).replace(/([)\\])/g, "\\$1");
}

function stripHtml(text = "") {
  return decodeHtmlEntities(String(text).replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function truncateAtWord(text = "", maxLength = 500) {
  const normalized = String(text).trim();

  if (normalized.length <= maxLength) {
    return normalized;
  }

  const sliced = normalized.slice(0, maxLength);
  const lastSpace = sliced.lastIndexOf(" ");

  if (lastSpace > Math.floor(maxLength * 0.6)) {
    return `${sliced.slice(0, lastSpace).trimEnd()}…`;
  }

  return `${sliced.trimEnd()}…`;
}

function normalizePersian(text = "") {
  return String(text)
    .replaceAll("\u064A", "\u06CC") // Arabic Yeh -> Persian Yeh
    .replaceAll("\u0649", "\u06CC") // Alef Maksura -> Persian Yeh
    .replaceAll("\u0643", "\u06A9") // Arabic Kaf -> Persian Kaf
    .replace(/ *\u200C */g, "\u200C")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function applyRtl(text = "") {
  return String(text)
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return "";
      return trimmed.startsWith(RLM) ? trimmed : `${RLM}${trimmed}`;
    })
    .join("\n");
}

function toArray(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function startsWithPersian(text = "") {
  return /^[\s\u200F«»"'\(\[\u06F0-\u06F9]*[\u0600-\u06FF]/.test(text);
}

function containsPersian(text = "") {
  return /[\u0600-\u06FF]/.test(text);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(
  url,
  options = {},
  timeoutMs = 15000,
  fetchImpl = fetch,
) {
  const controller = new AbortController();

  const timeout = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    return await fetchImpl(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

function formatJalaliDate(dateString) {
  if (!dateString) return "";

  const parsed = new Date(dateString);
  if (Number.isNaN(parsed.getTime())) return "";

  try {
    return new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
      dateStyle: "medium",
    }).format(parsed);
  } catch {
    return "";
  }
}

async function fetchFeed() {
  for (const url of FEED_URLS) {
    try {
      console.log(`Trying RSS feed: ${url}`);

      const response = await fetchWithTimeout(
        url,
        {
          headers: {
            "User-Agent": "OmarchyParsiBot/1.0",
          },
        },
        FEED_TIMEOUT_MS,
      );

      if (!response.ok) {
        console.log(`Feed returned ${response.status}`);
        continue;
      }

      const xml = await response.text();

      if (!xml.includes("<rss") && !xml.includes("<feed")) {
        console.log("Response does not look like RSS/Atom.");
        continue;
      }

      console.log(`Using feed: ${url}`);

      return xml;
    } catch (error) {
      console.log(`Failed ${url}: ${error.message}`);
    }
  }

  throw new Error("Could not load an Omarchy RSS feed.");
}

function parseFeed(xml) {
  const parser = new XMLParser({
    ignoreAttributes: false,
    trimValues: true,
  });

  const data = parser.parse(xml);

  // RSS
  if (data.rss?.channel?.item) {
    return toArray(data.rss.channel.item).map((item) => ({
      id: String(item.guid?.["#text"] ?? item.guid ?? item.link),
      title: item.title ?? "Omarchy News",
      link: item.link,
      description: item.description ?? item["content:encoded"] ?? "",
      content: item["content:encoded"] ?? "",
      author: item["dc:creator"] ?? item.author ?? "",
      date: item.pubDate ?? "",
    }));
  }

  // Atom
  if (data.feed?.entry) {
    return toArray(data.feed.entry).map((item) => {
      const links = toArray(item.link);

      const link =
        links.find((link) => link?.["@_rel"] === "alternate")?.["@_href"] ??
        links[0]?.["@_href"] ??
        item.link;

      return {
        id: String(item.id ?? link),
        title: item.title?.["#text"] ?? item.title ?? "Omarchy News",
        link,
        description:
          item.summary?.["#text"] ??
          item.summary ??
          item.content?.["#text"] ??
          item.content ??
          "",
        content: item.content?.["#text"] ?? item.content ?? "",
        author: item.author?.name ?? "",
        date: item.updated ?? item.published ?? "",
      };
    });
  }

  throw new Error("Unsupported RSS/Atom format.");
}

async function requestGeminiTranslation(model, userPrompt) {
  return fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": GEMINI_API_KEY,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [
            {
              text: TRANSLATION_SYSTEM_INSTRUCTION,
            },
          ],
        },
        contents: [
          {
            role: "user",
            parts: [
              {
                text: userPrompt,
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: "application/json",
          responseSchema: TRANSLATION_RESPONSE_SCHEMA,
        },
      }),
    },
    GEMINI_TIMEOUT_MS,
  );
}

async function translateToPersian(title, description, context = {}) {
  if (!GEMINI_API_KEY) {
    console.log("No Gemini API key. Using original English text.");

    return {
      success: false,
      title,
      description,
    };
  }

  const hasDescription = Boolean(description && description.trim());

  const parts = [`Title:\n${title}`, `Description:\n${description}`];

  if (context.author) {
    parts.push(`Author:\n${context.author}`);
  }

  if (context.articleText && context.articleText !== description) {
    parts.push(`Article Context:\n${context.articleText}`);
  }

  if (!hasDescription) {
    parts.push('(Description is empty: return "" for "description".)');
  }

  const userPrompt = parts.join("\n\n");

  // Two attempts per model.
  const attemptsPerModel = 2;
  const retryDelay = 2000;

  for (const model of GEMINI_MODELS) {
    console.log(`Trying Gemini model: ${model}`);

    for (let attempt = 1; attempt <= attemptsPerModel; attempt++) {
      try {
        console.log(`Gemini ${model} attempt ${attempt}/${attemptsPerModel}`);

        const response = await requestGeminiTranslation(model, userPrompt);

        if (!response.ok) {
          const errorText = await response.text();

          console.error(
            `Gemini ${model} returned ${response.status}: ${errorText}`,
          );

          if (
            RETRYABLE_STATUSES.has(response.status) &&
            attempt < attemptsPerModel
          ) {
            console.log(`Retrying ${model} in ${retryDelay / 1000}s...`);

            await sleep(retryDelay);
            continue;
          }

          break;
        }

        const data = await response.json();

        const text = data.candidates?.[0]?.content?.parts?.[0]?.text;

        if (!text) {
          throw new Error("Gemini returned no translation text.");
        }

        const translated = JSON.parse(text);
        const translatedTitle =
          typeof translated.title === "string" ? translated.title.trim() : "";
        const translatedDescription =
          typeof translated.description === "string"
            ? translated.description.trim()
            : "";

        if (!translatedTitle || (hasDescription && !translatedDescription)) {
          throw new Error("Gemini returned incomplete translation.");
        }

        const normalizedTitle = normalizePersian(translatedTitle);
        const normalizedDescription = normalizePersian(translatedDescription);

        if (
          !startsWithPersian(normalizedTitle) ||
          (hasDescription && !startsWithPersian(normalizedDescription))
        ) {
          throw new Error("Gemini returned non-RTL-safe Persian text.");
        }

        console.log(`Translation succeeded with ${model}.`);

        return {
          success: true,
          title: normalizedTitle,
          description: hasDescription ? normalizedDescription : "",
        };
      } catch (error) {
        console.error(
          `Gemini ${model} attempt ${attempt} failed: ${error.message}`,
        );

        if (attempt < attemptsPerModel) {
          console.log(`Retrying ${model} in ${retryDelay / 1000}s...`);

          await sleep(retryDelay);
        }
      }
    }

    console.log(`${model} failed. Trying next Gemini model...`);
  }

  console.log("All Gemini models failed. Using original English text.");

  return {
    success: false,
    title,
    description,
  };
}

function buildNewsMetaParts(item) {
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

function buildReadMoreKeyboard(item) {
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

function buildRichTelegramPayload(item, translated) {
  const payload = {
    chat_id: CHAT_ID,
    rich_message: formatNewsRichMarkdown(item, translated),
  };

  if (TOPIC_ID) {
    payload.message_thread_id = Number(TOPIC_ID);
  }

  const replyMarkup = buildReadMoreKeyboard(item);

  if (replyMarkup) {
    payload.reply_markup = replyMarkup;
  }

  return payload;
}

function buildTelegramPayload(item, translated) {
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
    chat_id: CHAT_ID,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: false,
  };

  if (TOPIC_ID) {
    payload.message_thread_id = Number(TOPIC_ID);
  }

  const replyMarkup = buildReadMoreKeyboard(item);

  if (replyMarkup) {
    payload.reply_markup = replyMarkup;
  }

  return payload;
}

async function sendTelegramMessage(item) {
  const originalDescription = truncateAtWord(stripHtml(item.description), 500);
  const articleText = truncateAtWord(stripHtml(item.content), 1500);

  const translated = await translateToPersian(
    stripHtml(item.title),
    originalDescription,
    {
      author: stripHtml(item.author),
      articleText,
    },
  );

  const isRich = MESSAGE_FORMAT === "rich_markdown";
  const payload = isRich
    ? buildRichTelegramPayload(item, translated)
    : buildTelegramPayload(item, translated);

  if (DRY_RUN) {
    console.log(
      `\n--- DRY RUN TELEGRAM PAYLOAD (${isRich ? "sendRichMessage" : "sendMessage"}) ---`,
    );
    console.log(isRich ? JSON.stringify(payload.rich_message, null, 2) : payload.text);
    if (payload.reply_markup) {
      console.log("Inline keyboard:", JSON.stringify(payload.reply_markup));
    }
    console.log("--- END DRY RUN ---\n");
    return;
  }

  await postTelegram(isRich ? "sendRichMessage" : "sendMessage", payload);
}

/**
 * Calls a Telegram Bot API method with timeouts and retries on 429/5xx and
 * transient network errors.
 */
async function postTelegram(
  method,
  payload,
  { botToken = BOT_TOKEN, fetchImpl = fetch } = {},
) {
  const maxAttempts = 3;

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
        TELEGRAM_TIMEOUT_MS,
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
        await sleep(delayMs);
        continue;
      }

      throw new Error(`Telegram error: ${JSON.stringify(result)}`);
    } catch (error) {
      if (attempt < maxAttempts && !String(error.message).startsWith("Telegram error:")) {
        const delayMs = attempt * 2000;
        console.warn(
          `Telegram attempt ${attempt}/${maxAttempts} network error: ${error.message}. Retrying in ${delayMs / 1000}s...`,
        );
        await sleep(delayMs);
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
    chatId = CHAT_ID,
    topicId = TOPIC_ID,
    botToken = BOT_TOKEN,
    fetchImpl = fetch,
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

  return postTelegram("sendRichMessage", payload, { botToken, fetchImpl });
}

function parseCliArgs(argv) {
  const args = {
    markdown: null,
    markdownFile: null,
    isRtl: undefined,
    skipEntityDetection: argv.includes("--skip-entity-detection"),
  };

  if (argv.includes("--rtl")) {
    args.isRtl = true;
  } else if (argv.includes("--ltr")) {
    args.isRtl = false;
  }

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--markdown" && argv[i + 1]) {
      args.markdown = argv[i + 1];
      i++;
    } else if (argv[i] === "--markdown-file" && argv[i + 1]) {
      args.markdownFile = argv[i + 1];
      i++;
    }
  }

  return args;
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));

  if (cli.markdown !== null || cli.markdownFile !== null) {
    const content = cli.markdownFile
      ? fs.readFileSync(cli.markdownFile, "utf8")
      : cli.markdown;

    await sendTelegramRichMarkdown(content, {
      isRtl: cli.isRtl,
      skipEntityDetection: cli.skipEntityDetection,
      dryRun: DRY_RUN,
    });
    return;
  }

  if (!DRY_RUN && (!BOT_TOKEN || !CHAT_ID)) {
    throw new Error(
      "Missing Telegram environment variables (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID).",
    );
  }

  const state = loadState();
  const processedSet = new Set(state.processedIds);

  const xml = await fetchFeed();

  const items = parseFeed(xml);

  if (items.length === 0) {
    console.log("No RSS items found.");
    return;
  }

  const newestItem = items[0];

  if (DRY_RUN) {
    console.log("Dry-run mode enabled. Previewing newest item without modifying state.");
    await sendTelegramMessage(newestItem);
    return;
  }

  // First run:
  // remember the newest article
  // without posting old history.
  if (!state.lastItemId) {
    console.log(`First run. Setting baseline to: ${newestItem.title}`);

    processedSet.add(newestItem.id);
    saveState({
      lastItemId: newestItem.id,
      processedIds: [...processedSet],
      updatedAt: new Date().toISOString(),
    });

    return;
  }

  const previousIndex = items.findIndex((item) => item.id === state.lastItemId);

  if (previousIndex === 0) {
    console.log("No new Omarchy news.");
    return;
  }

  let candidateItems;

  if (previousIndex === -1) {
    // If the old article has fallen
    // out of the feed, avoid flooding.
    candidateItems = [newestItem];
  } else {
    candidateItems = items.slice(0, previousIndex).reverse();
  }

  const newItems = candidateItems.filter((item) => !processedSet.has(item.id));

  if (newItems.length === 0) {
    console.log("No new Omarchy news.");
    return;
  }

  for (let index = 0; index < newItems.length; index++) {
    const item = newItems[index];
    console.log(`Posting: ${item.title}`);

    await sendTelegramMessage(item);

    processedSet.add(item.id);
    saveState({
      lastItemId: item.id,
      processedIds: [...processedSet],
      updatedAt: new Date().toISOString(),
    });

    if (index < newItems.length - 1) {
      await sleep(INTER_POST_DELAY_MS);
    }
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
