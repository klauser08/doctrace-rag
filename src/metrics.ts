export function score(ids: string[], rel: Record<string, number>, k: number) {
  const ideal = Object.values(rel)
    .filter((x) => x > 0)
    .sort((a, b) => b - a);
  if (!ideal.length) return null;
  const grades = [...new Set(ids)].slice(0, k).map((id) => rel[id] || 0);
  const dcg = (g: number[]) =>
    g.slice(0, k).reduce((a, x, i) => a + (2 ** x - 1) / Math.log2(i + 2), 0);
  const count = grades.filter((x) => x > 0).length;
  return {
    hit: +!!count,
    precision: count / k,
    recall: count / ideal.length,
    mrr: count ? 1 / (grades.findIndex((x) => x > 0) + 1) : 0,
    ndcg: dcg(grades) / dcg(ideal),
  };
}
export function stats(a: number[]) {
  const s = a.slice().sort((a, b) => a - b);
  const p = (x: number) => s[Math.ceil(x * s.length) - 1];
  const total = a.reduce((a, b) => a + b, 0);
  return {
    mean: total / a.length,
    p50: p(0.5),
    p95: p(0.95),
    p99: a.length >= 100 ? p(0.99) : undefined,
    qps: (1000 * a.length) / total,
  };
}
