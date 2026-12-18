import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { unzipSync } from "fflate";
const response = await fetch(
  "https://public.ukp.informatik.tu-darmstadt.de/thakur/BEIR/datasets/scifact.zip",
);
const bytes = new Uint8Array(await response.arrayBuffer());
if (
  createHash("md5").update(bytes).digest("hex") !==
  "5f7d1de60b170fc8027bb7898e2efca1"
)
  throw Error("Unexpected BEIR release");
const files = unzipSync(bytes);
mkdirSync(".cache/qrels", { recursive: true });
for (const path of [
  "queries.jsonl",
  "corpus.jsonl",
  "qrels/train.tsv",
  "qrels/test.tsv",
])
  writeFileSync(".cache/" + path, files["scifact/" + path]);
