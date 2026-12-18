import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import limit from "p-limit";
import { GoogleGenAI } from "@google/genai";
import { terms, normalize } from "./text.ts";
export const sha = (s: string | Buffer) =>
  createHash("sha256").update(s).digest("hex");
export const env = process.env;
export const gemini = () =>
  new GoogleGenAI({
    apiKey: env.GEMINI_API_KEY,
    httpOptions: {
      timeout: Number(env.TIMEOUT_MS || 30000),
      retryOptions: { attempts: 1 },
    },
  });
export async function retry<T>(
  fn: () => Promise<T>,
  ms = Number(env.TIMEOUT_MS || 30000),
) {
  for (let i = 0; ; i++) {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        fn(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error("timeout")), ms);
        }),
      ]);
    } catch (error) {
      const e = error as { status?: number; headers?: Headers; code?: string };
      if (
        i >= 2 ||
        (![429, 500, 502, 503, 504].includes(e.status ?? 0) &&
          !["ECONNRESET", "ETIMEDOUT"].includes(e.code ?? ""))
      )
        throw error;
      const hint = e.headers?.get?.("retry-after");
      const wait = hint
        ? Number(hint) * 1000 || Date.parse(hint) - Date.now()
        : 0;
      if (wait > ms) throw error;
      await new Promise((r) =>
        setTimeout(r, Math.max(wait || 0, 150 * 2 ** i + Math.random() * 100)),
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
export function unit(values: ArrayLike<number>, dim = 384) {
  const v = Float32Array.from(values),
    n = Math.sqrt(v.reduce((a, x) => a + x * x, 0));
  if (v.length !== dim || !n || !Number.isFinite(n))
    throw Error("invalid vector");
  return v.map((x) => x / n);
}
const model = "Xenova/all-MiniLM-L6-v2",
  revision = "751bff37182d3f1213fa05d7196b954e230abad9";
async function load() {
  const { pipeline, env: settings } = await import("@huggingface/transformers");
  settings.localModelPath = ".cache/models/";
  return pipeline("feature-extraction", model, {
    revision,
    dtype: "q8",
    cache_dir: ".cache/hf",
    session_options: { intraOpNumThreads: 4 },
  });
}
let encoder: ReturnType<typeof load> | undefined;
export interface Provider {
  key: string;
  run: (s: string[], query: boolean) => Promise<number[][]>;
}
export function provider(kind = env.EMBEDDING_PROVIDER || "hash"): Provider {
  if (kind === "local")
    return {
      key: "local:" + model + ":" + revision + ":q8:mean:384",
      async run(s) {
        const p = await (encoder ??= load().catch((e) => {
          encoder = undefined;
          throw e;
        }));
        return (
          await p(s, { pooling: "mean", normalize: true })
        ).tolist() as number[][];
      },
    };
  if (kind === "hash")
    return {
      key: "hash:sha256:1:384",
      async run(s) {
        return s.map((t) => {
          const a = Array(384).fill(0);
          for (const word of terms(t))
            a[parseInt(sha(word).slice(0, 8), 16) % 384]++;
          return a;
        });
      },
    };
  const id = env.GEMINI_EMBEDDING_MODEL;
  if (kind !== "gemini" || !id) throw Error("Configure embedding model");
  return {
    key: ["gemini", id, env.MODEL_REVISION || "1", "384", env.TASK_TYPE].join(
      ":",
    ),
    async run(contents, q) {
      if (!env.GEMINI_API_KEY) throw Error("missing key");
      const ai = gemini();
      await ai.models.get({ model: id });
      const r = await ai.models.embedContent({
        model: id,
        contents,
        config: {
          outputDimensionality: 384,
          ...(env.TASK_TYPE === "true"
            ? { taskType: q ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT" }
            : {}),
        },
      });
      return r.embeddings!.map((e) => e.values!);
    },
  };
}
const serial = limit(1);
export class Embeddings {
  db: DatabaseSync;
  p: Provider;
  hits = 0;
  requests = 0;
  generated = 0;
  constructor(db: DatabaseSync, p = provider()) {
    this.db = db;
    this.p = p;
    db.exec("CREATE TABLE IF NOT EXISTS vectors(k TEXT PRIMARY KEY,v BLOB)");
  }
  embed(inputs: string[], q = false) {
    return serial(async () => {
      const texts = inputs.map(normalize),
        keys = texts.map((t) => sha(JSON.stringify([this.p.key, q, t])));
      const get = this.db.prepare("SELECT v FROM vectors WHERE k=?"),
        put = this.db.prepare("INSERT OR REPLACE INTO vectors VALUES(?,?)");
      const found = new Map<string, Float32Array>(),
        missing = new Map<string, string>();
      keys.forEach((k, i) => {
        const v = get.get(k)?.v as Uint8Array | undefined;
        if (v) {
          found.set(k, unit(new Float32Array(v.slice().buffer as ArrayBuffer)));
          this.hits++;
        } else missing.set(k, texts[i]);
      });
      const entries = [...missing],
        batch = Math.min(64, Math.max(1, parseInt(env.BATCH_SIZE || "8") || 8));
      for (let i = 0; i < entries.length; i += batch) {
        const group = entries.slice(i, i + batch);
        this.requests++;
        const rows = await retry(() =>
          this.p.run(
            group.map((x) => x[1]),
            q,
          ),
        );
        if (rows.length !== group.length) throw Error("incomplete batch");
        rows.forEach((row, j) => {
          const v = unit(row),
            k = group[j][0];
          put.run(k, new Uint8Array(v.buffer));
          found.set(k, v);
          this.generated++;
        });
      }
      return keys.map((k) => found.get(k)!);
    });
  }
}
