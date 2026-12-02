import { describe, expect, it, vi } from "vitest";

const chromiumMock = {
  use: vi.fn(),
  launch: vi.fn(),
};

vi.mock("playwright-extra", () => ({
  chromium: chromiumMock,
}));

vi.mock("puppeteer-extra-plugin-stealth", () => () => "stealth-plugin");

const { default: history } = await import("../bs-history.js");

const {
  buildContextOptions,
  getAuthPaths,
  registerStealth,
  runHistoryScrape,
  normalizeHistoryResult,
  parseCsvLine,
  parseHistoryCsvText,
} = history;

describe("parseCsvLine", () => {
  it("splits quoted fields", () => {
    expect(parseCsvLine('"2026/12/02","12345678","0"')).toEqual([
      "2026/12/02",
      "12345678",
      "0",
    ]);
  });

  it("keeps commas inside quotes and unescapes double quotes", () => {
    expect(parseCsvLine('"a,b","c""d",e')).toEqual(["a,b", 'c"d', "e"]);
  });
});

describe("parseHistoryCsvText", () => {
  it("parses the MoneyForward export and strips the （円） header suffix", () => {
    const csv = [
      '"日付","合計（円）","預金・現金（円）","株式(現物)（円）"',
      '"2026/12/02","1500","1000","500"',
      '"2014/09/30","600","600","1"',
    ].join("\n");
    expect(parseHistoryCsvText(csv)).toEqual({
      headers: ["日付", "合計", "預金・現金", "株式(現物)"],
      rows: [
        ["2026/12/02", "1500", "1000", "500"],
        ["2014/09/30", "600", "600", "1"],
      ],
    });
  });

  it("tolerates CRLF and blank lines", () => {
    const csv = '"日付","合計（円）"\r\n"2026/12/02","1500"\r\n\r\n';
    expect(parseHistoryCsvText(csv)).toEqual({
      headers: ["日付", "合計"],
      rows: [["2026/12/02", "1500"]],
    });
  });

  it("handles empty input", () => {
    expect(parseHistoryCsvText("")).toEqual({ headers: [], rows: [] });
  });
});

describe("normalizeHistoryResult", () => {
  it("should normalize parsed CSV data and convert dates to ISO format", () => {
    const rawResult = {
      timestamp: "2024-01-01T00:00:00.000Z",
      headers: ["日付", "合計", "預金・現金", "株式(現物)"],
      rows: [
        ["2024/01/01", "1500", "1000", "500"],
        ["2023/12/31", "1200", "900", "300"],
      ],
    };
    const expected = {
      timestamp: "2024-01-01T00:00:00.000Z",
      headers: ["日付", "合計", "預金・現金", "株式(現物)"],
      history: [
        {
          date_text: "2024-01-01",
          total_yen: 1500,
          values: { 合計: 1500, "預金・現金": 1000, "株式(現物)": 500 },
        },
        {
          date_text: "2023-12-31",
          total_yen: 1200,
          values: { 合計: 1200, "預金・現金": 900, "株式(現物)": 300 },
        },
      ],
      meta: { rows: 2 },
    };
    expect(normalizeHistoryResult(rawResult)).toEqual(expected);
  });

  it("should map unparseable amounts to null and skip dateless rows", () => {
    const rawResult = {
      timestamp: "2024-01-01T00:00:00.000Z",
      headers: ["日付", "合計", "暗号資産"],
      rows: [
        ["2024/01/01", "100", "―"],
        ["  ", "100", "10"],
        ["2023/12/31", "", "10"],
      ],
    };
    const expected = {
      timestamp: "2024-01-01T00:00:00.000Z",
      headers: ["日付", "合計", "暗号資産"],
      history: [
        {
          date_text: "2024-01-01",
          total_yen: 100,
          values: { 合計: 100, 暗号資産: null },
        },
        {
          date_text: "2023-12-31",
          total_yen: null,
          values: { 合計: null, 暗号資産: 10 },
        },
      ],
      meta: { rows: 2 },
    };
    expect(normalizeHistoryResult(rawResult)).toEqual(expected);
  });

  it("should handle an empty table", () => {
    const rawResult = {
      timestamp: "2024-01-01T00:00:00.000Z",
      headers: [],
      rows: [],
    };
    const expected = {
      timestamp: "2024-01-01T00:00:00.000Z",
      headers: [],
      history: [],
      meta: { rows: 0 },
    };
    expect(normalizeHistoryResult(rawResult)).toEqual(expected);
  });
});

describe("bs-history helpers", () => {
  it("registers stealth plugin", () => {
    registerStealth(chromiumMock, "stealth-plugin");
    expect(chromiumMock.use).toHaveBeenCalledWith("stealth-plugin");
  });

  it("builds auth paths from homedir", () => {
    const fakeHomedir = () => "/home/tester";
    const join = (...parts) => parts.join("/");

    const paths = getAuthPaths({ homedir: fakeHomedir, join, env: {} });

    expect(paths).toEqual({
      authDir: "/home/tester/.config/playwright-mf",
      authPath: "/home/tester/.config/playwright-mf/auth.json",
    });
  });

  it("builds context options with storage state", () => {
    const options = buildContextOptions("/tmp/auth.json");

    expect(options).toEqual({
      storageState: "/tmp/auth.json",
      viewport: { width: 1280, height: 800 },
    });
  });
});

describe("runHistoryScrape", () => {
  const csvText = [
    '"日付","合計（円）","預金・現金（円）"',
    '"2024/01/01","1500","1000"',
    '"2023/12/31","1200","900"',
  ].join("\n");

  const buildPage = () => ({
    goto: vi.fn().mockResolvedValue(undefined),
    waitForSelector: vi.fn().mockResolvedValue(undefined),
    waitForEvent: vi.fn().mockResolvedValue({ fakeDownload: true }),
    evaluate: vi.fn().mockResolvedValue(undefined),
    screenshot: vi.fn().mockResolvedValue(undefined),
  });

  it("should download the history CSV and log the result", async () => {
    const page = buildPage();
    const context = { newPage: vi.fn().mockResolvedValue(page) };
    const browser = {
      newContext: vi.fn().mockResolvedValue(context),
      close: vi.fn().mockResolvedValue(undefined),
    };
    chromiumMock.launch.mockResolvedValue(browser);

    const logger = { log: vi.fn(), error: vi.fn() };
    const authPaths = {
      authDir: "/tmp/auth",
      authPath: "/tmp/auth/auth.json",
    };
    const readDownloadTextFn = vi.fn().mockResolvedValue(csvText);

    await runHistoryScrape({
      chromiumModule: chromiumMock,
      authPaths,
      logger,
      readDownloadTextFn,
    });

    expect(page.goto).toHaveBeenCalledWith(
      "https://moneyforward.com/bs/history",
      { waitUntil: "domcontentloaded" }
    );
    expect(page.waitForSelector).toHaveBeenCalledWith(
      'a[href$="/bs/history/csv"]',
      { timeout: 30000, state: "attached" }
    );
    expect(page.waitForEvent).toHaveBeenCalledWith("download", {
      timeout: 30000,
    });
    expect(page.evaluate).toHaveBeenCalledWith(
      expect.any(Function),
      'a[href$="/bs/history/csv"]'
    );
    expect(readDownloadTextFn).toHaveBeenCalledWith({ fakeDownload: true });
    const logged = JSON.parse(logger.log.mock.calls[0][0]);
    expect(logged.timestamp).toEqual(expect.any(String));
    expect(logged).toEqual(
      expect.objectContaining({
        headers: ["日付", "合計", "預金・現金"],
        history: [
          {
            date_text: "2024-01-01",
            total_yen: 1500,
            values: { 合計: 1500, "預金・現金": 1000 },
          },
          {
            date_text: "2023-12-31",
            total_yen: 1200,
            values: { 合計: 1200, "預金・現金": 900 },
          },
        ],
        meta: { rows: 2 },
      })
    );
    expect(browser.close).toHaveBeenCalled();
  });

  it("should log an error instead of throwing when the download fails", async () => {
    const page = buildPage();
    page.waitForEvent.mockRejectedValue(new Error("download timeout"));
    const context = { newPage: vi.fn().mockResolvedValue(page) };
    const browser = {
      newContext: vi.fn().mockResolvedValue(context),
      close: vi.fn().mockResolvedValue(undefined),
    };
    chromiumMock.launch.mockResolvedValue(browser);

    const logger = { log: vi.fn(), error: vi.fn() };
    const authPaths = {
      authDir: "/tmp/auth",
      authPath: "/tmp/auth/auth.json",
    };

    await runHistoryScrape({
      chromiumModule: chromiumMock,
      authPaths,
      logger,
      readDownloadTextFn: vi.fn().mockResolvedValue(csvText),
    });

    expect(logger.log).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      "Error:",
      expect.any(Error)
    );
    expect(page.screenshot).toHaveBeenCalled();
    expect(browser.close).toHaveBeenCalled();
  });
});
