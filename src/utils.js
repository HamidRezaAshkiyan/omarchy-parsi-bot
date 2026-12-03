export const RLM = "\u200F";
export const LRM = "\u200E";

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

export function decodeHtmlEntities(text = "") {
  return String(text).replace(
    /&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g,
    (match, hex, dec) => {
      if (hex) {
        const code = Number.parseInt(hex, 16);
        return Number.isNaN(code) ? match : String.fromCodePoint(code);
      }

      if (dec) {
        const code = Number.parseInt(dec, 10);
        return Number.isNaN(code) ? match : String.fromCodePoint(code);
      }

      return HTML_ENTITIES[match.toLowerCase()] ?? match;
    },
  );
}

export function escapeHtml(text = "") {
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

export function stripHtml(text = "") {
  return decodeHtmlEntities(String(text).replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export function truncateAtWord(text = "", maxLength = 500) {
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

export function normalizePersian(text = "") {
  return String(text)
    .replaceAll("\u064A", "\u06CC") // Arabic Yeh -> Persian Yeh
    .replaceAll("\u0649", "\u06CC") // Alef Maksura -> Persian Yeh
    .replaceAll("\u0643", "\u06A9") // Arabic Kaf -> Persian Kaf
    .replace(/ *\u200C */g, "\u200C")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function applyRtl(text = "") {
  return String(text)
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return "";
      return trimmed.startsWith(RLM) ? trimmed : `${RLM}${trimmed}`;
    })
    .join("\n");
}

export function toArray(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

export function startsWithPersian(text = "") {
  return /^[\s\u200F«»"'\(\[\u06F0-\u06F9]*[\u0600-\u06FF]/.test(text);
}

export function containsPersian(text = "") {
  return /[\u0600-\u06FF]/.test(text);
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchWithTimeout(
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

export function formatJalaliDate(dateString) {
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
