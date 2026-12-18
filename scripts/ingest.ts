import { Store } from "../src/store.ts";
import { basename } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
const store = new Store(),
  paths = process.argv.slice(2);
for (const path of paths.length
  ? paths
  : readdirSync("data").map((f) => "data/" + f)) {
  const { doc } = store.add(basename(path), readFileSync(path));
  await store.tail;
  const row = store.db
    .prepare("SELECT status,error FROM docs WHERE id=?")
    .get(doc);
  console.log(doc, row);
  if (row?.status !== "ready") process.exitCode = 1;
}
