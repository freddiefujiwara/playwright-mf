// bs-history.js
//
// This script downloads the MoneyForward "Asset History" CSV
// (資産推移, from https://moneyforward.com/bs/history) using the page's
// own CSV download link, and outputs the data in a JSON format similar
// to bs-portfolio.js / bs-liability.js.
// - Uses ~/.config/playwright-mf/auth.json as storageState (assumes login).
// - The CSV is Shift_JIS with every field quoted; dates are YYYY/MM/DD
//   (month-end rows carry the actual last-day date), amounts are plain
//   integer yen. It covers daily rows for the recent period and
//   month-end rows before that, back to 2014-09.
// - Output is a bare JSON array, one object per row (newest first),
//   with English keys (see COLUMN_KEYS). The page's "詳細" link column
//   is not part of the CSV export, so nothing is lost.
//
// Usage:
//   node bs-history.js > history.json
//
const { chromium } = require("playwright-extra");
const stealth = require("puppeteer-extra-plugin-stealth")();
const fs = require("fs");
const {
  normalizeWhitespace,
  parseYen,
  getAuthPaths,
  buildContextOptions,
  registerStealth,
} = require("./lib/scrape-utils");

const DATE_HEADER = "日付";
const HISTORY_URL = "https://moneyforward.com/bs/history";
const CSV_LINK_SELECTOR = 'a[href$="/bs/history/csv"]';

// Japanese export header -> JSON key. Headers not listed here keep
// their Japanese name as the key, so a column MoneyForward adds in
// the future is carried through instead of being dropped silently.
const COLUMN_KEYS = {
  日付: "date",
  合計: "total",
  "預金・現金": "deposit",
  "株式(現物)": "stock",
  投資信託: "fund",
  暗号資産: "crypto",
  年金: "pension",
  ポイント: "point",
};

// Split one CSV line into fields, honoring double-quoted fields and
// "" escapes. (The MoneyForward export quotes every field.)
const parseCsvLine = (line) => {
  const fields = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(field);
      field = "";
    } else {
      field += ch;
    }
  }
  fields.push(field);
  return fields;
};

const parseHistoryCsvText = (csvText) => {
  const lines = String(csvText ?? "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "");
  if (lines.length === 0) {
    return { headers: [], rows: [] };
  }
  const headers = parseCsvLine(lines[0]).map((header) =>
    normalizeWhitespace(header).replace(/（円）$/, "")
  );
  const rows = lines.slice(1).map((line) => parseCsvLine(line));
  return { headers, rows };
};

const toIsoDate = (text) => {
  const match = text.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (!match) return text;
  return `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(
    2,
    "0"
  )}`;
};

const normalizeHistoryResult = (raw) => {
  const headers = (raw.headers ?? []).map((header) =>
    normalizeWhitespace(header)
  );
  const keys = headers.map((header) => COLUMN_KEYS[header] ?? header);
  const dateIndex = headers.indexOf(DATE_HEADER);

  return (raw.rows ?? [])
    .map((row) => {
      const cells = row ?? [];
      const dateText = normalizeWhitespace(cells[dateIndex] ?? "");
      if (!dateText) return null;

      const entry = {};
      headers.forEach((_, index) => {
        entry[keys[index]] =
          index === dateIndex
            ? toIsoDate(dateText)
            : parseYen(cells[index] ?? "");
      });
      return entry;
    })
    .filter(Boolean);
};

const readDownloadText = async (download, fsModule = fs) => {
  const path = await download.path();
  const buffer = fsModule.readFileSync(path);
  return new TextDecoder("shift_jis").decode(buffer);
};

const runHistoryScrape = async ({
  chromiumModule = chromium,
  authPaths = getAuthPaths(),
  logger = console,
  readDownloadTextFn = readDownloadText,
} = {}) => {
  registerStealth(chromiumModule, stealth);
  const browser = await chromiumModule.launch({ headless: true });
  const context = await browser.newContext({
    ...buildContextOptions(authPaths.authPath),
    acceptDownloads: true,
  });
  const page = await context.newPage();

  try {
    logger.error("Accessing asset history page...");
    await page.goto(HISTORY_URL, {
      waitUntil: "domcontentloaded",
    });

    // The CSV link lives inside a menu and is not visible, so wait for
    // it to be attached only, and click it through the DOM (a locator
    // click would fail the visibility check).
    await page.waitForSelector(CSV_LINK_SELECTOR, {
      timeout: 30000,
      state: "attached",
    });

    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 30000 }),
      page.evaluate((selector) => {
        const link = document.querySelector(selector);
        if (!link) throw new Error("CSV download link not found");
        link.click();
      }, CSV_LINK_SELECTOR),
    ]);

    const csvText = await readDownloadTextFn(download);
    const rawResult = parseHistoryCsvText(csvText);

    const result = normalizeHistoryResult(rawResult);

    // ===== Output =====
    logger.log(JSON.stringify(result, null, 2));

    logger.error("Data scraping complete");
    logger.error(`rows=${result.length}`);
  } catch (error) {
    logger.error("Error:", error);
    await page.screenshot({ path: "debug-error.png", fullPage: true });
  } finally {
    await browser.close();
  }
};

/* c8 ignore next 3 */
if (require.main === module) {
  runHistoryScrape();
}

module.exports = {
  COLUMN_KEYS,
  buildContextOptions,
  getAuthPaths,
  normalizeHistoryResult,
  parseCsvLine,
  parseHistoryCsvText,
  readDownloadText,
  registerStealth,
  runHistoryScrape,
};
