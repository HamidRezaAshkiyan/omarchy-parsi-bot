import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  TRANSLATION_RESPONSE_SCHEMA,
  buildTranslationPrompt,
  translateToPersian,
} from "../src/translate.js";

describe("translate", () => {
  it("falls back to English when GEMINI_API_KEY is missing", async () => {
    const result = await translateToPersian("Title", "Description", {
      apiKey: "",
    });

    assert.deepEqual(result, {
      success: false,
      title: "Title",
      description: "Description",
    });
  });

  it("builds prompt with optional author, article context, and empty-description hint", () => {
    const full = buildTranslationPrompt("Title", "Desc", {
      author: "DHH",
      articleText: "Full article text",
    });
    assert.ok(full.includes("Author:\nDHH"));
    assert.ok(full.includes("Article Context:\nFull article text"));
    assert.ok(!full.includes("Description is empty"));

    const emptyDesc = buildTranslationPrompt("Title", "");
    assert.ok(emptyDesc.includes('(Description is empty: return "" for "description".)'));
  });

  it("sends systemInstruction + responseSchema and normalizes Persian characters", async () => {
    let requestBody;
    const mockFetch = async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title: "انتشار نسخه جديد Omarchy",
                      description: "جزئيات نسخه جديد كد منتشر شد.",
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    };

    const result = await translateToPersian("Omarchy release", "Details", {
      author: "DHH",
      articleText: "Longer article context",
      apiKey: "test-key",
      models: ["model-a"],
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
    });

    assert.ok(requestBody.systemInstruction.parts[0].text.includes("Omarchy"));
    assert.deepEqual(
      requestBody.generationConfig.responseSchema,
      TRANSLATION_RESPONSE_SCHEMA,
    );
    assert.deepEqual(result, {
      success: true,
      title: "انتشار نسخه جدید Omarchy",
      description: "جزئیات نسخه جدید کد منتشر شد.",
    });
  });

  it("allows empty description when source description is empty", async () => {
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    title: "خبر کوتاه Omarchy",
                    description: "",
                  }),
                },
              ],
            },
          },
        ],
      }),
    });

    const result = await translateToPersian("Short news", "", {
      apiKey: "test-key",
      models: ["model-a"],
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
    });

    assert.deepEqual(result, {
      success: true,
      title: "خبر کوتاه Omarchy",
      description: "",
    });
  });

  it("retries on 429 and falls back to next model when first model fails", async () => {
    const attemptedModels = [];
    const mockFetch = async (url) => {
      const model = url.match(/models\/([^:]+):/)?.[1];
      attemptedModels.push(model);

      if (model === "model-a") {
        return {
          ok: false,
          status: 429,
          text: async () => "rate limited",
        };
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title: "خبر جدید Omarchy",
                      description: "توضیحات کوتاه خبر.",
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    };

    const result = await translateToPersian("News", "Short desc", {
      apiKey: "test-key",
      models: ["model-a", "model-b"],
      attemptsPerModel: 2,
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
    });

    assert.deepEqual(attemptedModels, ["model-a", "model-a", "model-b"]);
    assert.equal(result.success, true);
    assert.equal(result.title, "خبر جدید Omarchy");
  });
});
