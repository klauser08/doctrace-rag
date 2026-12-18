import { DatabaseSync } from "node:sqlite";
import { data } from "./data.ts";
import { split } from "../src/text.ts";
import { Embeddings, provider } from "../src/embed.ts";
import { writeFileSync } from "node:fs";
const { docs, questions } = data(true),
  e = new Embeddings(new DatabaseSync(".cache/bench.db"), provider("local"));
const chunks = docs
  .flatMap((d) => split(d.id, d.id, [d.text]))
  .sort((a, b) => a.text.length - b.text.length);
const start = performance.now();
for (let i = 0; i < chunks.length; i += 160) {
  await e.embed(chunks.slice(i, i + 160).map((c) => c.text));
  console.log(i, e.generated, performance.now() - start);
}
const docMs = performance.now() - start;
await e.embed(
  questions.map((x) => x.q),
  true,
);
const result = {
  chunks: chunks.length,
  docMs,
  totalMs: performance.now() - start,
  generated: e.generated,
  hits: e.hits,
  model: e.p.key,
};
console.log(result);
writeFileSync(".cache/timing.json", JSON.stringify(result));
