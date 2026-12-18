import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import { Embeddings, env, provider, sha, unit } from "./embed.ts";
import { Index, rerank, type Mode } from "./rank.ts";
import { split } from "./text.ts";
export class Problem extends Error {
  status: number;
  constructor(status: number, msg: string) {
    super(msg);
    this.status = status;
  }
}
async function parse(file: Buffer, type: string) {
  if (type !== ".pdf") {
    if (file.includes(0) || file.subarray(0, 5).toString() === "%PDF-")
      throw Error();
    return [new TextDecoder("utf8", { fatal: true }).decode(file)];
  }
  if (file.subarray(0, 5).toString() !== "%PDF-") throw Error();
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(file) });
  try {
    return (await parser.getText({ pageJoiner: "" })).pages.map((p) => p.text);
  } finally {
    await parser.destroy();
  }
}
export type Query = {
  q: string;
  mode: Mode;
  k: number;
  doc?: string;
  rerank: boolean;
  candidates: number;
};
export class Store {
  db: DatabaseSync;
  embeddings: Embeddings;
  index?: Index;
  generation = 0;
  pending = 0;
  tail = Promise.resolve();
  cache = new Map<string, Awaited<ReturnType<Index["search"]>>>();
  config: string;
  constructor(path = "library.db", p = provider()) {
    const db = (this.db = new DatabaseSync(path));
    if (Number(db.prepare("PRAGMA user_version").get()?.user_version) > 1)
      throw Error("Newer database schema");
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;
 CREATE TABLE IF NOT EXISTS docs(id TEXT PRIMARY KEY,name TEXT,type TEXT,created TEXT DEFAULT CURRENT_TIMESTAMP,status TEXT,config TEXT,version INTEGER,error TEXT);
 CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,doc TEXT,status TEXT);
 CREATE TABLE IF NOT EXISTS chunks(id TEXT PRIMARY KEY,doc TEXT REFERENCES docs ON DELETE CASCADE,meta TEXT,v BLOB);
 CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,result TEXT);
 PRAGMA user_version=1;
 UPDATE docs SET status='failed',error='Interrupted. Upload again.' WHERE status='indexing';
 UPDATE jobs SET status='failed' WHERE status='indexing';`);
    db.exec("COMMIT");
    this.config = JSON.stringify([
      p.key,
      env.CHUNK_WORDS || 160,
      env.OVERLAP || 24,
      env.STRATEGY || "sentence",
    ]);
    this.embeddings = new Embeddings(db, p);
    this.generation = Number(
      db.prepare("SELECT max(version) v FROM docs").get()?.v || 0,
    );
  }
  add(name: string, bytes: Buffer) {
    const type = extname(name).toLowerCase();
    if (
      ![".pdf", ".md", ".txt"].includes(type) ||
      /[\\/:\p{Cc}]/u.test(name) ||
      name.length > 180
    )
      throw new Problem(415, "Use a simple PDF, TXT or MD filename.");
    const doc = sha(bytes),
      job = randomUUID(),
      db = this.db;
    const old = db.prepare("SELECT * FROM docs WHERE id=?").get(doc);
    if (
      old &&
      (old.status === "indexing" ||
        (old.status === "ready" && old.config === this.config))
    )
      return { doc, duplicate: true };
    if (this.pending >= 6) throw new Problem(429, "Queue full");
    this.transaction(() => {
      db.prepare(
        "INSERT OR REPLACE INTO docs(id,name,type,status,config) VALUES(?,?,?,'indexing',?)",
      ).run(doc, name, type, this.config);
      db.prepare("INSERT INTO jobs VALUES(?,?,'indexing')").run(job, doc);
    });
    this.invalidate();
    this.pending++;
    this.tail = this.tail
      .then(async () => {
        let error = "Invalid document or encoding.";
        try {
          const pages = await parse(bytes, type);
          error = "Empty document. Image-only PDF files require OCR.";
          if (!pages.some((s) => s.trim())) throw Error();
          error =
            "Document exceeds extraction limits or chunk settings invalid.";
          if (pages.join("").length > 2000000) throw Error();
          const chunks = split(
            doc,
            name,
            pages,
            Number(env.CHUNK_WORDS || 160),
            Number(env.OVERLAP || 24),
            env.STRATEGY,
          );
          if (chunks.length > 5000) throw Error();
          error =
            "Embedding or storage failed. Check provider and upload again.";
          const vectors = await this.embeddings.embed(
            chunks.map((c) => c.text),
          );
          this.transaction(() => {
            const insert = db.prepare("INSERT INTO chunks VALUES(?,?,?,?)");
            chunks.forEach((c, i) =>
              insert.run(
                c.id,
                doc,
                JSON.stringify(c),
                new Uint8Array(vectors[i].buffer),
              ),
            );
            db.prepare(
              "UPDATE docs SET status='ready',version=? WHERE id=?",
            ).run(++this.generation, doc);
            db.prepare("UPDATE jobs SET status='ready' WHERE id=?").run(job);
          });
          this.invalidate();
        } catch {
          this.transaction(() => {
            db.prepare(
              "UPDATE docs SET status='failed',error=? WHERE id=?",
            ).run(error, doc);
            db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(job);
          });
        } finally {
          this.pending--;
        }
      })
      .catch(() => {
        console.error(JSON.stringify({ event: "storage failure", job }));
      });
    return { doc, job };
  }
  transaction(fn: () => void) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      fn();
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  invalidate() {
    this.index = undefined;
    this.cache.clear();
    this.generation++;
  }
  remove(id: string) {
    if (
      !this.db
        .prepare("DELETE FROM docs WHERE id=? AND status!='indexing'")
        .run(id).changes
    )
      throw new Problem(409, "Missing or indexing");
    this.invalidate();
  }
  async search(x: Query) {
    const start = performance.now();
    const key = JSON.stringify([x, this.config, this.generation]);
    const cached = this.cache.get(key);
    if (cached)
      return { ...cached, cached: true, ms: performance.now() - start };
    const rows = () =>
      this.db
        .prepare(
          "SELECT meta,v FROM chunks JOIN docs ON chunks.doc=docs.id WHERE status='ready'",
        )
        .all();
    const idx = (this.index ??= new Index(
      rows().map((r) => ({
        ...JSON.parse(String(r.meta)),
        vector: unit(
          new Float32Array((r.v as Uint8Array).slice().buffer as ArrayBuffer),
        ),
      })),
    ));
    const result = await idx.search(
      x.q,
      x.mode,
      async () => {
        if (
          !idx.chunks.length ||
          this.db
            .prepare("SELECT id FROM docs WHERE status='ready' AND config<>?")
            .get(this.config)
        )
          throw Error();
        return (await this.embeddings.embed([x.q], true))[0];
      },
      Math.max(x.k, x.candidates),
      x.doc,
      x.rerank ? rerank : undefined,
    );
    if (idx !== this.index) throw new Problem(409, "Index changed. Retry.");
    result.hits = result.hits.slice(0, x.k);
    if (!result.warnings.length) {
      if (this.cache.size >= 128)
        this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, result);
    }
    return { ...result, cached: false, ms: performance.now() - start };
  }
}
