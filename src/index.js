import fs from "node:fs";
import { fetchFeed, getFeedUrls, parseFeed } from "./feed.js";
import { getNewItems, loadState, saveState } from "./state.js";
import { sendTelegramMessage, sendTelegramRichMarkdown } from "./telegram.js";
import { sleep } from "./utils.js";

export const INTER_POST_DELAY_MS = 1500;

export function parseCliArgs(argv) {
  const args = {
    markdown: null,
    markdownFile: null,
    isRtl: undefined,
    skipEntityDetection: argv.includes("--skip-entity-detection"),
    dryRun: argv.includes("--dry-run"),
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

function resolveMessageFormat(env) {
  return ["markdown", "rich_markdown"].includes(
    (env.TELEGRAM_MESSAGE_FORMAT || "html").toLowerCase(),
  )
    ? "rich_markdown"
    : "html";
}

function buildCacheFields(feedResult) {
  const fields = {};
  if (feedResult.url) fields.feedUrl = feedResult.url;
  if (feedResult.etag) fields.etag = feedResult.etag;
  if (feedResult.lastModified) fields.lastModified = feedResult.lastModified;
  return fields;
}

export async function main({
  argv = process.argv.slice(2),
  env = process.env,
} = {}) {
  const cli = parseCliArgs(argv);
  const dryRun = cli.dryRun || env.DRY_RUN === "1";

  const botToken = env.TELEGRAM_BOT_TOKEN;
  const chatId = env.TELEGRAM_CHAT_ID;
  const topicId = env.TELEGRAM_TOPIC_ID;
  const messageFormat = resolveMessageFormat(env);

  if (cli.markdown !== null || cli.markdownFile !== null) {
    const content = cli.markdownFile
      ? fs.readFileSync(cli.markdownFile, "utf8")
      : cli.markdown;

    await sendTelegramRichMarkdown(content, {
      isRtl: cli.isRtl,
      skipEntityDetection: cli.skipEntityDetection,
      dryRun,
      chatId,
      topicId,
      botToken,
    });
    return;
  }

  if (!dryRun && (!botToken || !chatId)) {
    throw new Error(
      "Missing Telegram environment variables (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID).",
    );
  }

  const state = loadState();
  const processedSet = new Set(state.processedIds);

  const feedResult = await fetchFeed({
    feedUrls: getFeedUrls(env.RSS_URL),
    cache: dryRun
      ? {}
      : {
          feedUrl: state.feedUrl,
          etag: state.etag,
          lastModified: state.lastModified,
        },
  });

  if (feedResult.notModified) {
    console.log("No new Omarchy news (feed not modified).");
    return;
  }

  const items = parseFeed(feedResult.xml);

  if (items.length === 0) {
    console.log("No RSS items found.");
    return;
  }

  if (dryRun) {
    console.log(
      "Dry-run mode enabled. Previewing newest item without modifying state.",
    );
    await sendTelegramMessage(items[0], {
      botToken,
      chatId,
      topicId,
      messageFormat,
      dryRun: true,
    });
    return;
  }

  const cacheFields = buildCacheFields(feedResult);
  const diff = getNewItems(items, state.lastItemId, state.processedIds);

  if (diff.status === "baseline") {
    const newestItem = diff.items[0];
    console.log(`First run. Setting baseline to: ${newestItem.title}`);

    processedSet.add(newestItem.id);
    saveState({
      lastItemId: newestItem.id,
      processedIds: [...processedSet],
      updatedAt: new Date().toISOString(),
      ...cacheFields,
    });

    return;
  }

  if (diff.status === "up-to-date") {
    console.log("No new Omarchy news.");

    // Persist ETag / Last-Modified if newly learned or updated so future runs get 304.
    if (
      cacheFields.etag !== state.etag ||
      cacheFields.lastModified !== state.lastModified ||
      cacheFields.feedUrl !== state.feedUrl
    ) {
      saveState({
        ...state,
        ...cacheFields,
      });
    }

    return;
  }

  for (let index = 0; index < diff.items.length; index++) {
    const item = diff.items[index];
    console.log(`Posting: ${item.title}`);

    await sendTelegramMessage(item, {
      botToken,
      chatId,
      topicId,
      messageFormat,
      dryRun: false,
    });

    processedSet.add(item.id);

    // Only remember the new ETag / Last-Modified once every new item has been
    // posted. If a later post fails, the next run must re-download the feed
    // (not get a 304) so the remaining items are retried.
    const isLastItem = index === diff.items.length - 1;
    saveState({
      lastItemId: item.id,
      processedIds: [...processedSet],
      updatedAt: new Date().toISOString(),
      ...(isLastItem
        ? cacheFields
        : {
            feedUrl: state.feedUrl,
            etag: state.etag,
            lastModified: state.lastModified,
          }),
    });

    if (index < diff.items.length - 1) {
      await sleep(INTER_POST_DELAY_MS);
    }
  }
}
