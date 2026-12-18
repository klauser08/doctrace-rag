import { chromium } from "playwright";
import { api } from "../src/api.ts";
import { Store } from "../src/store.ts";
import { provider } from "../src/embed.ts";
import express from "express";
import { readFileSync, mkdirSync } from "node:fs";
import { once } from "node:events";
const store = new Store(":memory:", provider("hash"));
const server = api(store)
  .use(express.static("dist/web"))
  .listen(0, "127.0.0.1");
await once(server, "listening");
const addr = server.address();
if (!addr || typeof addr === "string") throw Error();
try {
  const browser = await chromium.launch({
    channel: process.env.BROWSER || "msedge",
    headless: true,
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1360, height: 920 },
    });
    page.setDefaultTimeout(7000);
    await page.goto("http://127.0.0.1:" + addr.port);
    await page.getByText("Documents", { exact: true }).click();
    await page.locator("input[type=file]").setInputFiles("data/errors.md");
    await page.getByText("ready", { exact: true }).waitFor();
    await page.getByText("Ask", { exact: true }).click();
    await page.getByLabel("Question").fill("E_POOL_17");
    await page.getByRole("button", { name: "Ask ↗" }).click();
    await page.getByRole("link", { name: "[S1]" }).waitFor();
    mkdirSync("docs", { recursive: true });
    await page.screenshot({ path: "docs/ask.png", fullPage: true });
    await page.getByRole("link", { name: "[S1]" }).click();
    await page.getByText("Retrieval inspector").click();
    await page.getByText("Compare ↗").click();
    await page.locator("section").nth(2).waitFor();
    const id = "scifact-test-local-160-24-20-10";
    store.db
      .prepare("INSERT INTO runs VALUES(?,?)")
      .run(id, readFileSync("benchmarks/results/" + id + ".json", "utf8"));
    await page.getByText("Evaluation", { exact: true }).click();
    await page.getByText("reranked", { exact: true }).first().waitFor();
    await page.screenshot({ path: "docs/evaluation.png", fullPage: true });
    console.log("Browser workflow passed");
  } finally {
    await browser.close();
  }
} finally {
  server.close();
}
