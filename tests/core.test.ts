import { it, expect, vi } from "vitest";
import { normalize, terms, split } from "../src/text.ts";
import { unit, retry } from "../src/embed.ts";
import { Index, dot, fuse } from "../src/rank.ts";
import { validate, select, answer } from "../src/answer.ts";
import { score } from "../src/metrics.ts";
import { parse } from "../scripts/data.ts";
const chunks = split("1", "guide", ["red red", "blue sky"]);
const index = new Index(
  chunks.map((c, i) => ({ ...c, vector: unit([i, 1 - i], 2) })),
);
const hits = index.keyword("red red", 20);
it("normalizes and preserves identifiers", () => {
  expect(normalize("é\r\n")).toBe("é\n");
  expect(terms("E_POOL_17 API X.y Redis-7")).toEqual([
    "e_pool_17",
    "api",
    "x.y",
    "redis-7",
  ]);
});
it.each(["sentence", "paragraph", "section", "fixed"])(
  "exact offsets for %s",
  (s) => {
    const raw = "# One\nhello world.\n\n# Two\nhello again now";
    const list = split("d", "x", [raw], 4, 1, s);
    expect(list.length).toBeGreaterThan(1);
    for (const c of list) expect(c.text).toBe(raw.slice(c.start, c.end));
    expect(list.at(-1)?.heading).toBe("Two");
    expect(() => split("", "", [], 1, 1)).toThrow();
  },
);
it("unit dot and validation", () => {
  expect(dot(unit([3, 4], 2), unit([1, 0], 2))).toBeCloseTo(0.6);
  for (const v of [[0, 0], [NaN, 1], [Infinity, 0], [1]])
    expect(() => unit(v, 2)).toThrow();
  expect(() => dot(new Float32Array(1), new Float32Array(2))).toThrow();
});
it("manual BM25 and top K", () => {
  expect(hits).toHaveLength(1);
  expect(hits[0].score).toBeCloseTo((Math.log(2) * 4.4) / 3.2);
  expect(index.dense(unit([1, 0], 2), 1)[0].page).toBe(2);
  expect(index.keyword("red", 4, "2")).toEqual([]);
  expect(index.dense(unit([1, 0], 2), 8, "2")).toEqual([]);
  expect(new Index([]).keyword("red", 10)).toEqual([]);
});
it("one based RRF", () => {
  expect(fuse(hits, hits)[0].score).toBeCloseTo(2 / 61);
  expect(fuse([], hits)[0].score).toBeCloseTo(1 / 61);
});
it("graded gain, unique documents, unjudged", () => {
  expect(parse('{"_id":"abc"}\n')[0]._id).toBe("abc");
  const m = score(["z", "b", "b"], { a: 2, b: 1 }, 3)!;
  expect(m.hit).toBe(1);
  expect(m.precision).toBe(1 / 3);
  expect(m.recall).toBe(0.5);
  expect(m.mrr).toBe(0.5);
  expect(m.ndcg).toBeCloseTo(1 / Math.log2(3) / (3 + 1 / Math.log2(3)));
  expect(score([], {}, 3)).toBeNull();
});
it("bounds evidence and rejects hallucinated sources", async () => {
  expect(select(hits, 2).sources).toHaveLength(0);
  expect(select([...hits, ...hits]).sources).toHaveLength(1);
  expect(() =>
    validate({ answer: "bad [S9]", sufficient: true }, ["S1"]),
  ).toThrow();
  const result = await answer("red", hits, async () => ({
    value: { answer: "bad [S9]", sufficient: true },
    usage: undefined,
  }));
  expect(result.fallback).toBe(true);
  expect(result.citations).toEqual(["S1"]);
  expect((await answer("unrelated", hits)).sufficient).toBe(false);
  expect((await answer("red", [])).sufficient).toBe(false);
});
it("LLM deadline falls back", async () => {
  vi.stubEnv("TIMEOUT_MS", "15");
  try {
    expect(
      (await answer("red", hits, () => new Promise(() => {}))).fallback,
    ).toBe(true);
  } finally {
    vi.unstubAllEnvs();
  }
});
it("rate limit retry cap and permanent failures", async () => {
  for (const status of [429, 401]) {
    const f = vi.fn(async () => {
      throw { status };
    });
    await expect(retry(f)).rejects.toMatchObject({ status });
    expect(f).toHaveBeenCalledTimes(status === 429 ? 3 : 1);
  }
});
it("preserves ranking after reranker failure or unknown ids", async () => {
  for (const rank of [
    () => {
      throw Error();
    },
    () => [{ ...hits[0], id: "fake", coverage: 1 }],
  ]) {
    const r = await index.search(
      "red",
      "keyword",
      async () => unit([1], 1),
      5,
      undefined,
      rank,
    );
    expect(r.hits).toEqual(hits);
    expect(r.warnings).toHaveLength(1);
  }
});
