import path from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "./src/index.js";

export {
  escapeRichMarkdownText,
  escapeRichMarkdownUrl,
} from "./src/utils.js";
export {
  buildRichMarkdownMessage,
  formatNewsRichMarkdown,
  sendTelegramRichMarkdown,
} from "./src/telegram.js";

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
