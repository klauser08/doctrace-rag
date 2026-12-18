import { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import { data } from "./data.ts";
import { split } from "../src/text.ts";
import { Embeddings, provider } from "../src/embed.ts";
import { Index, rerank, type Mode } from "../src/rank.ts";
import { answer } from "../src/answer.ts";
import { score, stats } from "../src/metrics.ts";
import { Store } from "../src/store.ts";
delete process.env.GEMINI_GENERATION_MODEL;
const science = process.argv[2] === "science",
  trials = process.argv[2] === "trials";
const { docs, questions } = data(science);
mkdirSync(".cache", { recursive: true });
mkdirSync("benchmarks/results", { recursive: true });
const kind = science || trials ? "local" : "hash";
const emb = new Embeddings(new DatabaseSync(".cache/bench.db"), provider(kind));
const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8" }).trim();
const checkout = existsSync(".git");
const machine = {
  cpu: os.cpus()[0].model,
  threads: os.cpus().length,
  ram: os.totalmem(),
  os: os.platform() + os.release(),
  node: process.version,
  commit: checkout ? git("rev-parse", "HEAD") : "unversioned source",
  dirty:
    !checkout ||
    !!git(
      "status",
      "--porcelain",
      "--",
      "src",
      "scripts",
      "package-lock.json",
      "data",
    ),
};
const db = new DatabaseSync("library.db");
db.exec("CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,result TEXT)");
const configs = trials
  ? [
      [160, 24, 20, 3],
      [16, 0, 20, 3],
      [16, 4, 20, 3],
      [24, 4, 20, 3],
      [160, 24, 3, 3],
      [160, 24, 20, 1],
    ]
  : [[160, 24, 20, science ? 10 : 3]];
for (const [size, overlap, n, k] of configs) {
  const id = [
    science ? "scifact-test" : "harbor",
    kind,
    size,
    overlap,
    n,
    k,
  ].join("-");
  const chunks = docs.flatMap((d) =>
    split(d.id, d.id, [d.text], size, overlap),
  );
  const before = performance.now();
  const vectors = await emb.embed(chunks.map((c) => c.text));
  const embedded = performance.now();
  const rows = chunks.map((c, i) => ({ ...c, vector: vectors[i] }));
  const idx = new Index(rows);
  const buildMs = performance.now() - embedded;
  const queries = await emb.embed(
    questions.map((x) => x.q),
    true,
  );
  const runs = [];
  for (const method of ["keyword", "vector", "hybrid", "reranked"] as const) {
    const times: number[] = [],
      details = [];
    const execute = (i: number) =>
      idx.search(
        questions[i].q,
        method === "reranked" ? "hybrid" : (method as Mode),
        async () => queries[i],
        n,
        undefined,
        method === "reranked" ? rerank : undefined,
      );
    await execute(0);
    for (let trial = 0; trial < 3; trial++)
      for (const [i, x] of questions.entries()) {
        const start = performance.now();
        const result = await execute(i);
        const ids = [...new Set(result.hits.map((h) => h.doc))].slice(0, k);
        times.push(performance.now() - start);
        if (result.warnings.length || (method !== "keyword" && !ids.length))
          throw Error("invalid run");
        if (!trial)
          details.push({
            id: x.id,
            expected: Object.keys(x.rel),
            ids,
            metrics: score(ids, x.rel, k),
          });
      }
    const judged = details.flatMap((x) => (x.metrics ? [x.metrics] : []));
    const metrics = Object.fromEntries(
      Object.keys(judged[0]).map((key) => [
        key,
        judged.reduce((a, x) => a + x[key as keyof typeof x], 0) /
          judged.length,
      ]),
    );
    runs.push({ method, ...metrics, metrics, latency: stats(times), details });
  }
  const hybridMetrics = runs[2].metrics;
  const deltas = runs.slice(0, 2).map(({ method, metrics }) => ({
    baseline: method,
    hybrid: Object.fromEntries(
      Object.keys(metrics).map((key) => {
        const absolute = hybridMetrics[key] - metrics[key];
        return [
          key,
          {
            absolute,
            relativePct: metrics[key] ? (100 * absolute) / metrics[key] : null,
          },
        ];
      }),
    ),
  }));
  const scale = [100, 1000, rows.length]
    .filter((count) => count <= rows.length)
    .map((count) => {
      const part = new Index(rows.slice(0, count));
      const latency = stats(
        Array.from({ length: 100 }, (_, i) => {
          const t = performance.now();
          if (!part.dense(queries[i % queries.length], n).length) throw Error();
          return performance.now() - t;
        }),
      );
      return { count, bytes: count * 384 * 4, latency };
    });
  let qa;
  if (!science) {
    const store = new Store(":memory:", provider(kind));
    for (const d of docs) {
      store.add(d.id, Buffer.from(d.text));
      await store.tail;
    }
    const checks = [],
      cold: number[] = [],
      warm: number[] = [],
      full: number[] = [];
    for (const x of questions) {
      const input = {
        q: x.q,
        k,
        mode: "hybrid" as const,
        rerank: false,
        candidates: n,
      };
      const start = performance.now(),
        result = await store.search(input);
      if (result.warnings.length) throw Error();
      const a = await answer(x.q, result.hits);
      full.push(performance.now() - start);
      cold.push(result.ms);
      for (let j = 0; j < 5; j++) {
        const cached = await store.search(input);
        if (!cached.cached || cached.hits[0]?.id !== result.hits[0]?.id)
          throw Error();
        warm.push(cached.ms);
      }
      const cited = a.sources.filter((s) => a.citations.includes(s.label));
      checks.push({
        id: x.id,
        answerable: !!x.fact,
        answered: a.sufficient,
        correct: x.fact ? a.answer.includes(x.fact) : !a.sufficient,
        valid: cited.length === a.citations.length,
        supported: cited.every(
          (s) => x.rel[s.name] && a.answer.includes(s.text),
        ),
        coverage: Object.keys(x.rel).length
          ? new Set(cited.filter((s) => x.rel[s.name]).map((s) => s.name))
              .size / Object.keys(x.rel).length
          : null,
        chars: a.chars,
      });
    }
    const positives = checks.filter((x) => x.answerable),
      negatives = checks.filter((x) => !x.answerable);
    qa = {
      config:
        "application defaults, k and candidates as reported, 160/24 words",
      cold: stats(cold),
      cached: stats(warm),
      extractEndToEnd: stats(full),
      hitRate: 5 / 6,
      correctAbstention:
        negatives.filter((x) => !x.answered).length / negatives.length,
      falseRefusal:
        positives.filter((x) => !x.answered).length / positives.length,
      unsupported:
        checks.filter((x) => x.answered && !x.supported).length / checks.length,
      checks,
    };
    store.db.close();
  }
  const report = {
    id,
    machine,
    version: science ? "BEIR 5f7d1de60b170fc8027bb7898e2efca1" : "Harbor v1",
    docs: docs.length,
    queries: questions.length,
    chunks: chunks.length,
    size,
    overlap,
    n,
    k,
    model: emb.p.key,
    k1: 1.2,
    b: 0.75,
    c: 60,
    trials: 3,
    buildMs,
    chunksPerSecond: (1000 * chunks.length) / buildMs,
    embeddingStageMs: embedded - before,
    scale,
    qa,
    runs,
    deltas,
    rss: process.memoryUsage().rss,
    warmup:
      science && existsSync(".cache/timing.json")
        ? JSON.parse(readFileSync(".cache/timing.json", "utf8"))
        : undefined,
  };
  const root = "benchmarks/results/" + id;
  const json = JSON.stringify(report);
  writeFileSync(root + ".json", json);
  db.prepare("INSERT OR REPLACE INTO runs VALUES(?,?)").run(id, json);
  writeFileSync(
    root + ".csv",
    [
      "method,query,hit,precision,recall,mrr,ndcg",
      ...runs.flatMap((r) =>
        r.details.map((d) =>
          [
            r.method,
            d.id,
            ...Object.values(d.metrics ?? { empty: ",,,," }),
          ].join(","),
        ),
      ),
    ].join("\n"),
  );
  const md = [
    "# " + id,
    "",
    "Model " + emb.p.key + " · " + machine.commit,
    "",
    "Method | Hit | Precision | Recall | MRR | nDCG | p50 ms | p95 ms",
    "---|---:|---:|---:|---:|---:|---:|---:",
    ...runs.map((r) =>
      [
        r.method,
        ...[...Object.values(r.metrics), r.latency.p50, r.latency.p95].map(
          (x) => x.toFixed(4),
        ),
      ].join(" | "),
    ),
  ].join("\n");
  writeFileSync(root + ".md", md);
  console.log(md);
}
