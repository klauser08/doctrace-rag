import express from "express";
import multer from "multer";
import { rateLimit } from "express-rate-limit";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { answer } from "./answer.ts";
import { Store, Problem } from "./store.ts";
import { env } from "./embed.ts";
const schema = z.object({
  q: z.string().trim().min(1).max(1000),
  mode: z.enum(["keyword", "vector", "hybrid"]).default("hybrid"),
  doc: z.string().length(64).optional(),
  k: z
    .number()
    .int()
    .min(1)
    .max(20)
    .default(Number(env.RAG_TOP_K || 5)),
  rerank: z.boolean().default(env.RAG_RERANKER_ENABLED === "true"),
  candidates: z.number().int().min(1).max(100).default(20),
});
export function api(store = new Store()) {
  const app = express(),
    db = store.db;
  const m = {
    retrievals: 0,
    searchMs: 0,
    answers: 0,
    answerMs: 0,
    chars: 0,
    llmErrors: 0,
    llmCalls: 0,
    tokens: 0,
    fallbacks: 0,
    rerankErrors: 0,
    cacheHits: 0,
  };
  app.disable("x-powered-by");
  app.use(
    "/api",
    (req, res, next) => {
      const requestId = randomUUID();
      res.set({ "X-Request-ID": requestId, "Cache-Control": "no-store" });
      res.on("finish", () =>
        console.info(
          JSON.stringify({
            requestId,
            status: res.statusCode,
            method: req.method,
          }),
        ),
      );
      if (
        !["localhost", "127.0.0.1", "::1"].includes(req.hostname) ||
        (req.headers.origin &&
          req.headers.origin !== "http://" + req.headers.host)
      )
        return res.status(403).json({ error: "Local only" });
      const timer = setTimeout(
        () => {
          if (!res.headersSent) res.status(504).json({ error: "Timed out" });
        },
        Number(env.REQUEST_MS || 90000),
      );
      res.on("close", () => clearTimeout(timer));
      next();
    },
    rateLimit({ limit: 150, windowMs: 60000, message: { error: "Slow down" } }),
    express.json({ limit: "12kb" }),
  );
  app.get("/api/health", (_, r) =>
    r.json({
      model: store.embeddings.p.key,
      remoteGeneration: Boolean(
        env.GEMINI_API_KEY && env.GEMINI_GENERATION_MODEL,
      ),
      config: store.config,
    }),
  );
  app.get("/api/documents", (req, r) =>
    r.json(
      db
        .prepare("SELECT * FROM docs ORDER BY created DESC LIMIT 100 OFFSET ?")
        .all(
          z.coerce
            .number()
            .int()
            .nonnegative()
            .parse(req.query.offset ?? 0),
        ),
    ),
  );
  app.post(
    "/api/documents",
    multer({
      limits: { fileSize: 5000000, files: 1, fields: 0 },
      preservePath: true,
    }).single("file"),
    (req, r) => {
      if (!req.file) throw new Problem(400, "Missing file");
      const result = store.add(req.file.originalname, req.file.buffer);
      r.status(result.duplicate ? 200 : 202).json(result);
    },
  );
  app.delete("/api/documents/:id", (req, r) => {
    store.remove(req.params.id);
    r.sendStatus(204);
  });
  for (const [path, sql] of Object.entries({
    documents: "SELECT * FROM docs WHERE id=?",
    ingestion: "SELECT * FROM jobs WHERE id=?",
    evaluations: "SELECT * FROM runs WHERE id=?",
  })) {
    app.get("/api/" + path + "/:id", (req, r) => {
      const row = db.prepare(sql).get(String(req.params.id));
      if (!row) throw new Problem(404, "Not found");
      r.json(row.result ? JSON.parse(String(row.result)) : row);
    });
  }
  app.get("/api/evaluations", (_, r) =>
    r.json(
      db.prepare("SELECT id FROM runs ORDER BY rowid DESC LIMIT 100").all(),
    ),
  );
  app.post(["/api/search", "/api/ask"], async (req, r) => {
    const start = performance.now(),
      x = schema.parse(req.body),
      result = await store.search(x);
    m.retrievals++;
    m.searchMs += result.ms;
    m.cacheHits += Number(result.cached);
    m.fallbacks += result.warnings.length;
    m.rerankErrors += Number(
      result.warnings.some((w) => w.startsWith("Rerank")),
    );
    const t = performance.now(),
      a = req.path === "/api/ask" ? await answer(x.q, result.hits) : undefined;
    if (a) {
      m.answers++;
      m.chars += a.chars;
      m.answerMs += performance.now() - t;
      m.tokens += a.usage?.totalTokenCount ?? 0;
      m.llmCalls += Number(a.generation === "gemini" || a.fallback);
      if (a.fallback) {
        m.llmErrors++;
        m.fallbacks++;
      }
    }
    if (!r.headersSent)
      r.json({ ...result, ...a, totalMs: performance.now() - start });
  });
  app.get("/api/metrics", (_, r) =>
    r.json({
      ...m,
      llmFailureRate: m.llmErrors / (m.llmCalls || 1),
      avgChars: m.chars / (m.answers || 1),
      embeddingRequests: store.embeddings.requests,
      embeddingHits: store.embeddings.hits,
      ...db
        .prepare(
          "SELECT (SELECT count(*) FROM docs) documents,(SELECT count(*) FROM chunks) chunks,count(*) jobs,count(*) FILTER(WHERE status='ready') successful,count(*) FILTER(WHERE status='failed') failed FROM jobs",
        )
        .get(),
    }),
  );
  const handle: express.ErrorRequestHandler = (e, _req, r, _next) => {
    if (r.headersSent) return;
    const status =
      e instanceof Problem
        ? e.status
        : e.code === "LIMIT_FILE_SIZE" || e.status === 413
          ? 413
          : e instanceof z.ZodError ||
              e instanceof multer.MulterError ||
              e.status === 400
            ? 400
            : 500;
    r.status(status).json({
      error:
        e instanceof Problem
          ? e.message
          : status === 413
            ? "Upload limit 5 MB"
            : status === 400
              ? "Invalid request"
              : "Internal failure",
    });
  };
  app.use(handle);
  return app;
}
