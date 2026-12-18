import { readFileSync, readdirSync } from "node:fs";
export type Question = {
  id: string;
  q: string;
  rel: Record<string, number>;
  fact?: string;
};
export function parse(s: string) {
  return s
    .trim()
    .split(/\r?\n/)
    .map(
      (line) =>
        JSON.parse(line) as { _id: string; title: string; text: string },
    );
}
export function data(science: boolean) {
  const read = (s: string) => readFileSync(s, "utf8");
  if (!science)
    return {
      docs: readdirSync("data")
        .sort()
        .map((id) => ({ id, text: read("data/" + id) })),
      questions: JSON.parse(read("scripts/questions.json")) as Question[],
    };
  const docs = parse(read(".cache/corpus.jsonl")).map((d) => ({
    id: d._id,
    text: d.title + "\n" + d.text,
  }));
  const queries = new Map(
    parse(read(".cache/queries.jsonl")).map((d) => [d._id, d.text]),
  );
  const byID = new Map<string, Question>();
  for (const line of read(".cache/qrels/test.tsv")
    .trim()
    .split(/\r?\n/)
    .slice(1)) {
    const [id, d, g] = line.split("\t");
    if (!byID.has(id)) byID.set(id, { id, q: queries.get(id)!, rel: {} });
    byID.get(id)!.rel[d] = Number(g);
  }
  if (docs.length !== 5183 || byID.size !== 300)
    throw Error("unexpected dataset");
  return { docs, questions: [...byID.values()] };
}
