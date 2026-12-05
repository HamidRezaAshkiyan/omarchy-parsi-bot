# Omarchy Parsi Bot

A small Telegram bot for the Persian Omarchy community.

The bot automatically checks the official Omarchy news feed, translates new posts into Persian with Gemini, and publishes them to the `News` topic in the Omarchy Parsi Telegram group.

## What it does

- Checks the official Omarchy RSS feed every 12 hours.
- Detects new news posts.
- Translates the title and description into natural Persian using Gemini.
- Keeps technical names such as `Omarchy`, `Hyprland`, and `ThePrimeagen` in English.
- Formats Persian posts as RTL for Telegram.
- Falls back to the original English text if Gemini is unavailable.
- Posts the original Omarchy article link.
- Adds a link back to the Omarchy Parsi Telegram community.
- Remembers the latest processed news item so the same post is not sent twice.

## How it works

```text
Omarchy RSS
    ↓
GitHub Actions
    ↓
Check for new posts
    ↓
Gemini translation
    ↓
Telegram News topic
```

The bot runs through GitHub Actions using a scheduled workflow.

The current schedule is:

```text
Every 12 hours
```

The latest processed RSS item is stored in:

```text
state.json
```

GitHub Actions updates this file automatically after a new article is posted.

## Translation fallback

The bot tries multiple Gemini models for translation.

If translation succeeds:

```text
Persian translation
→ RTL Telegram message
```

If Gemini is unavailable:

```text
Original English text
→ LTR Telegram message
```

The original Omarchy article link is included in every post.

## Environment variables

The GitHub Actions workflow requires these repository secrets:

```text
TELEGRAM_BOT_TOKEN
TELEGRAM_CHAT_ID
TELEGRAM_TOPIC_ID
GEMINI_API_KEY
```

Never commit API keys or bot tokens directly to the repository.

Optional environment variables:

```text
TELEGRAM_MESSAGE_FORMAT   # "html" (default) or "markdown" (uses Telegram sendRichMessage)
```

## Sending Rich Markdown messages

The bot supports Telegram Bot API [Rich Message Formatting Options](https://core.telegram.org/bots/api#rich-message-formatting-options) via `sendRichMessage` (`InputRichMessage.markdown` with native `is_rtl` support):

```bash
node bot.js --markdown $'## عنوان خبر\n\nمتن با **تاکید** و [لینک](https://omarchy.org)'
node bot.js --markdown-file announcement.md
```

Optional CLI flags:

- `--rtl` / `--ltr` — explicitly set `rich_message.is_rtl` (auto-detected from Persian text by default)
- `--skip-entity-detection` — sets `rich_message.skip_entity_detection: true`
- `--dry-run` — prints the `sendRichMessage` JSON payload without sending

RSS posts also honour `--dry-run` / `DRY_RUN=1`, printing the payload for the newest item without touching `state.json`.

## Development

The code lives in `src/` (`feed`, `state`, `translate`, `telegram`, `index`); `bot.js` is the entry point.

```bash
npm ci                      # install exact dependencies from package-lock.json
cp .env.example .env        # fill in your own tokens (never commit .env)
node --env-file=.env bot.js --dry-run   # preview the newest post without sending
npm test                    # run the unit tests (also run by CI on every push and PR)
```

## Community

Telegram:

https://t.me/OmarchyParsi

Bot:

`@OmarchyParsiBot`

## Tech

- JavaScript
- Node.js
- GitHub Actions
- Telegram Bot API
- Gemini API
- fast-xml-parser

## Purpose

This project currently handles Omarchy news, but `Omarchy Parsi Bot` is intentionally kept general so more community features can be added later.
