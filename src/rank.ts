import { terms, type Chunk } from "./text.ts";
export type Row = Chunk & { vector: Float32Array };
export type Hit = Chunk & {
  score: number;
  bm25?: number;
  cosine?: number;
  lexRank?: number;
  vectorRank?: number;
  fused?: number;
  coverage?: number;
};
export function dot(a: Float32Array, b: Float32Array) {
  if (!a.length || a.length !== b.length) throw Error("dimension");
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  if (!Number.isFinite(sum)) throw Error("invalid");
  return sum;
}
const order = (a: Hit, b: Hit) =>
  b.score - a.score || a.id.localeCompare(b.id, "en");
export function fuse(left: Hit[], right: Hit[], c = 60, weights = [1, 1]) {
  const results = new Map<string, Hit>();
  for (const [i, list] of [left, right].entries()) {
    const seen = new Set<string>();
    list.forEach((h, j) => {
      if (seen.has(h.id)) return;
      seen.add(h.id);
      const r = results.get(h.id) ?? { ...h, score: 0 };
      if (i) {
        r.cosine = h.score;
        r.vectorRank = j + 1;
      } else {
        r.bm25 = h.score;
        r.lexRank = j + 1;
      }
      r.score += weights[i] / (c + j + 1);
      r.fused = r.score;
      results.set(h.id, r);
    });
  }
  return [...results.values()].sort(order);
}
export const content = (s: string) => [
  ...new Set(
    terms(s).filter(
      (t) =>
        !"a an and are at by can do does for from how i in is it of on or should the to what when where which why with my"
          .split(" ")
          .includes(t),
    ),
  ),
];
export function coverage(q: string, s: string) {
  const words = new Set(terms(s)),
    keys = content(q);
  return keys.filter((x) => words.has(x)).length / (keys.length || 1);
}
export function rerank(list: Hit[], q: string) {
  return list
    .map((h) => ({ ...h, coverage: coverage(q, h.text) }))
    .sort((a, b) => b.coverage - a.coverage || order(a, b));
}
export type Mode = "keyword" | "vector" | "hybrid";
export class Index {
  chunks: Chunk[] = [];
  vectors: Float32Array[] = [];
  postings = new Map<string, Map<number, number>>();
  lengths: number[] = [];
  avg = 0;
  constructor(rows: Row[]) {
    rows.forEach(({ vector, ...chunk }, i) => {
      this.vectors.push(vector);
      this.chunks.push(chunk);
      const words = terms(chunk.text);
      this.lengths.push(words.length);
      this.avg += words.length;
      for (const word of words) {
        let post = this.postings.get(word);
        if (!post) this.postings.set(word, (post = new Map()));
        post.set(i, (post.get(i) ?? 0) + 1);
      }
    });
    this.avg /= rows.length || 1;
  }
  keyword(q: string, n: number, doc?: string, k1 = 1.2, b = 0.75) {
    const scores = new Map<number, number>();
    for (const word of new Set(terms(q))) {
      const post = this.postings.get(word);
      if (!post) continue;
      const idf = Math.log1p(
        (this.chunks.length - post.size + 0.5) / (post.size + 0.5),
      );
      for (const [i, f] of post) {
        if (doc && doc !== this.chunks[i].doc) continue;
        scores.set(
          i,
          (scores.get(i) || 0) +
            (idf * f * (k1 + 1)) /
              (f + k1 * (1 - b + (b * this.lengths[i]) / this.avg)),
        );
      }
    }
    return [...scores]
      .map(([i, score]) => ({ ...this.chunks[i], score, bm25: score }))
      .sort(order)
      .slice(0, n)
      .map((h, i) => ({ ...h, lexRank: i + 1 }));
  }
  dense(v: Float32Array, n: number, doc?: string) {
    const pairs: { i: number; score: number }[] = [];
    this.vectors.forEach((x, i) => {
      if (!doc || doc === this.chunks[i].doc)
        pairs.push({ i, score: dot(x, v) });
    });
    return pairs
      .sort(
        (a, b) =>
          b.score - a.score ||
          this.chunks[a.i].id.localeCompare(this.chunks[b.i].id, "en"),
      )
      .slice(0, n)
      .map(({ i, score }, j) => ({
        ...this.chunks[i],
        score,
        cosine: score,
        vectorRank: j + 1,
      }));
  }
  async search(
    q: string,
    mode: Mode,
    embed: () => Promise<Float32Array>,
    n = 20,
    doc?: string,
    rank?: typeof rerank,
  ) {
    const warnings: string[] = [];
    const pending = mode === "keyword" ? null : embed().catch(() => null);
    let left = mode === "vector" ? [] : this.keyword(q, n, doc);
    let hits: Hit[] = left;
    if (pending) {
      try {
        const v = await pending;
        if (!v) throw Error();
        const right = this.dense(v, n, doc);
        hits = mode === "vector" ? right : fuse(left, right).slice(0, n);
      } catch {
        warnings.push("Vector unavailable. Using BM25.");
        if (mode === "vector") left = this.keyword(q, n, doc);
        hits = left;
        mode = "keyword";
      }
    }
    if (rank) {
      try {
        const next = rank(structuredClone(hits), q);
        if (
          next.length !== hits.length ||
          new Set(next.map((h) => h.id)).size !== hits.length ||
          next.some(
            (h) =>
              !hits.some((x) => x.id === h.id) || !Number.isFinite(h.score),
          )
        )
          throw Error();
        hits = next;
      } catch {
        warnings.push("Reranking failed. Original order retained.");
      }
    }
    return { hits, mode, warnings };
  }
}
