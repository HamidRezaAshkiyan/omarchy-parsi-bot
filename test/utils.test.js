import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  RLM,
  applyRtl,
  containsPersian,
  decodeHtmlEntities,
  escapeHtml,
  escapeRichMarkdownText,
  escapeRichMarkdownUrl,
  fetchWithTimeout,
  formatJalaliDate,
  normalizePersian,
  startsWithPersian,
  stripHtml,
  toArray,
  truncateAtWord,
} from "../src/utils.js";

describe("utils", () => {
  it("decodeHtmlEntities decodes named, decimal, and hex entities", () => {
    assert.equal(
      decodeHtmlEntities("A &amp; B &lt;C&gt; &quot;hi&quot; &#39;ok&#39;"),
      `A & B <C> "hi" 'ok'`,
    );
    assert.equal(
      decodeHtmlEntities("&#x2014; &mdash; &#8230; &hellip; &unknown;"),
      "\u2014 \u2014 \u2026 \u2026 &unknown;",
    );
  });

  it("escapeHtml escapes &, <, >, and double quotes", () => {
    assert.equal(
      escapeHtml(`<b title="a">Omarchy & Linux</b>`),
      "&lt;b title=&quot;a&quot;&gt;Omarchy &amp; Linux&lt;/b&gt;",
    );
    assert.equal(escapeHtml(), "");
  });

  it("escapeRichMarkdownText and escapeRichMarkdownUrl escape special characters", () => {
    assert.equal(
      escapeRichMarkdownText("Hello *bold* _it_ [link] #1 | a=b $c <d> ~e~ `f` \\g"),
      "Hello \\*bold\\* \\_it\\_ \\[link\\] \\#1 \\| a\\=b \\$c \\<d\\> \\~e\\~ \\`f\\` \\\\g",
    );
    assert.equal(
      escapeRichMarkdownUrl("https://example.com/a_(b)\\c"),
      "https://example.com/a_(b\\)\\\\c",
    );
  });

  it("stripHtml removes tags, decodes entities, and collapses whitespace", () => {
    assert.equal(
      stripHtml("<p>Hello&nbsp;<b>Omarchy &amp; Linux</b>\n\t world!</p>"),
      "Hello Omarchy & Linux world!",
    );
    assert.equal(stripHtml(), "");
  });

  it("truncateAtWord preserves word boundaries when possible", () => {
    assert.equal(truncateAtWord("Short text", 50), "Short text");
    assert.equal(
      truncateAtWord("One two three four five six", 15),
      "One two three…",
    );
    assert.equal(truncateAtWord("Supercalifragilistic", 10), "Supercalif…");
  });

  it("normalizePersian converts Arabic Yeh/Kaf and normalizes ZWNJ/newlines", () => {
    assert.equal(
      normalizePersian("كتاب\u064A  \u200C  جديد\r\n\r\n\r\nخبر"),
      "کتابی\u200Cجدید\n\nخبر",
    );
  });

  it("applyRtl prefixes non-empty lines with RLM once", () => {
    const input = `خط اول\n\n${RLM}خط دوم`;
    assert.equal(applyRtl(input), `${RLM}خط اول\n\n${RLM}خط دوم`);
  });

  it("toArray normalizes empty, single, and array values", () => {
    assert.deepEqual(toArray(null), []);
    assert.deepEqual(toArray(undefined), []);
    assert.deepEqual(toArray("a"), ["a"]);
    assert.deepEqual(toArray(["a", "b"]), ["a", "b"]);
  });

  it("startsWithPersian allows optional RLM, quotes, brackets, and Persian digits", () => {
    assert.equal(startsWithPersian("انتشار نسخه جدید Omarchy"), true);
    assert.equal(startsWithPersian(`  ${RLM}«خبر جدید»`), true);
    assert.equal(startsWithPersian("۱۴۰۵ انتشار جدید"), true);
    assert.equal(startsWithPersian("Omarchy 4.5 released"), false);
    assert.equal(startsWithPersian(""), false);
  });

  it("containsPersian detects Persian characters anywhere in text", () => {
    assert.equal(containsPersian("Omarchy نسخه جدید"), true);
    assert.equal(containsPersian("Omarchy 4.5 released"), false);
  });

  it("formatJalaliDate formats valid dates and returns empty string for invalid input", () => {
    const formatted = formatJalaliDate("2026-11-20T15:00:00Z");
    assert.ok(formatted.length > 0);
    assert.equal(formatJalaliDate("not-a-date"), "");
    assert.equal(formatJalaliDate(""), "");
  });

  it("fetchWithTimeout aborts requests that exceed timeoutMs", async () => {
    const slowFetch = (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      });

    await assert.rejects(
      fetchWithTimeout("https://example.com", {}, 20, slowFetch),
      { name: "AbortError" },
    );
  });
});
