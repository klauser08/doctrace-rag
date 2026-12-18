import React, { useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import type { Hit } from "../src/rank.ts";
import "./style.css";
type Doc = {
  id: string;
  name: string;
  status: string;
  error: string;
  config: string;
};
type Result = {
  hits: Hit[];
  sources: (Hit & { label: string })[];
  generation: string;
  answer: string;
  ms: number;
  totalMs: number;
  warnings: string[];
  fallback: boolean;
  mode: string;
  usage?: { totalTokenCount: number };
};
type Report = {
  version: string;
  docs: number;
  queries: number;
  model: string;
  size: number;
  k: number;
  n: number;
  overlap: number;
  runs: {
    method: string;
    latency: { p95: number };
    metrics: Record<string, number>;
    details: {
      id: string;
      metrics: { recall: number } | null;
      ids: string[];
      expected: string[];
    }[];
  }[];
};
async function get(
  path: string,
  body?: object,
  method = body ? "POST" : "GET",
) {
  const file = body instanceof FormData;
  const r = await fetch("/api/" + path, {
    method,
    headers: file || !body ? {} : { "Content-Type": "application/json" },
    body: file ? body : JSON.stringify(body),
  });
  if (r.status === 204) return;
  const value = await r.json();
  if (!r.ok) throw Error(value.error);
  return value;
}
const tabs = ["Ask", "Documents", "Retrieval inspector", "Evaluation"];
function App() {
  const [tab, T] = useState(0),
    [docs, D] = useState<Doc[]>([]),
    [health, H] = useState({ model: "", remoteGeneration: false, config: "" }),
    [err, E] = useState(""),
    [busy, B] = useState(false),
    [q, Q] = useState(""),
    [mode, M] = useState("hybrid"),
    [k, K] = useState(5),
    [doc, F] = useState(""),
    [rerank, R] = useState(false),
    [results, A] = useState<Result[]>([]),
    [reports, L] = useState<{ id: string }[]>([]),
    [report, P] = useState<Report>(),
    [offset, O] = useState(0);
  async function run(f: () => Promise<void>) {
    B(true);
    E("");
    try {
      await f();
    } catch (e) {
      E(String(e));
    } finally {
      B(false);
    }
  }
  const refresh = async () => D(await get("documents?offset=" + offset));
  useEffect(() => {
    run(async () => {
      H(await get("health"));
      await refresh();
      const list = await get("evaluations");
      L(list);
      if (list.length) P(await get("evaluations/" + list[0].id));
    });
  }, [offset, tab]);
  useEffect(() => {
    if (docs.some((x) => x.status === "indexing")) {
      const t = setTimeout(() => refresh().catch((e) => E(String(e))), 1200);
      return () => clearTimeout(t);
    }
  }, [docs]);
  const a = results[0];
  const submit = () =>
    run(async () => {
      A([]);
      A(
        await Promise.all(
          (tab === 0 ? [mode] : ["keyword", "vector", "hybrid"]).map((mode) =>
            get(tab ? "search" : "ask", {
              q,
              k,
              doc: doc || undefined,
              mode,
              rerank: !tab && rerank,
            }),
          ),
        ),
      );
    });
  return (
    <>
      <header>
        <strong>◈ DocTrace</strong>
        <nav>
          {tabs.map((t, i) => (
            <button
              key={t}
              aria-current={i === tab}
              disabled={busy}
              onClick={() => {
                T(i);
                A([]);
              }}
            >
              {t}
            </button>
          ))}
        </nav>
        <small>● Local library</small>
      </header>
      <main>
        <small>
          {health.model.split(":")[0] === "hash"
            ? "Hash vectors · offline demo"
            : health.model.split(":").slice(0, 2).join(" · ")}{" "}
          ·{" "}
          {health.remoteGeneration
            ? "Gemini generation enabled"
            : "Extractive answers"}
        </small>
        <h1>
          {
            [
              "Ask your library",
              "Documents",
              "Compare rankings",
              "Evaluation runs",
            ][tab]
          }
        </h1>
        {err && <p role="alert">{err}</p>}
        {busy && <progress />}
        {tab === 1 ? (
          <>
            <label className="upload">
              Add a document · PDF, TXT or MD up to 5 MB
              <input
                type="file"
                accept=".pdf,.txt,.md"
                disabled={busy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file)
                    run(async () => {
                      const body = new FormData();
                      body.append("file", file);
                      const res = await get("documents", body);
                      if (res.duplicate) E("Already in library");
                      await refresh();
                    });
                  e.target.value = "";
                }}
              />
            </label>
            {docs.map((d) => (
              <article key={d.id} className="row">
                <b>{d.name}</b>
                <span>
                  {d.status} {d.error}{" "}
                  {d.config !== health.config && "Reupload to rebuild vectors"}
                </span>
                <button
                  disabled={d.status === "indexing"}
                  onClick={() =>
                    confirm("Delete " + d.name + "?") &&
                    run(async () => {
                      await get("documents/" + d.id, undefined, "DELETE");
                      F("");
                      await refresh();
                    })
                  }
                >
                  Delete
                </button>
              </article>
            ))}
            <button disabled={!offset} onClick={() => O(offset - 100)}>
              Previous
            </button>
            <button
              disabled={docs.length < 100}
              onClick={() => O(offset + 100)}
            >
              Next
            </button>
          </>
        ) : tab === 3 ? (
          report ? (
            <>
              <select
                aria-label="Run"
                onChange={(e) =>
                  run(async () => P(await get("evaluations/" + e.target.value)))
                }
              >
                {reports.map((x) => (
                  <option key={x.id}>{x.id}</option>
                ))}
              </select>
              <p>
                {report.version} · {report.docs} documents · {report.queries}{" "}
                questions · {report.size} words / {report.overlap} overlap ·{" "}
                {report.n} candidates · K = {report.k}
              </p>
              <small>{report.model}</small>
              <article>
                <table>
                  <thead>
                    <tr>
                      {[
                        "Method",
                        "Hit",
                        "Precision",
                        "Recall",
                        "MRR",
                        "nDCG",
                        "p95 ms",
                      ].map((t) => (
                        <th key={t}>{t}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {report.runs.map((r) => (
                      <tr key={r.method}>
                        <th>{r.method}</th>
                        {Object.entries(r.metrics).map(([key, x]) => (
                          <td key={key}>
                            {x.toFixed(3)}
                            {key === "recall" && (
                              <meter aria-label="Recall" value={x} />
                            )}
                          </td>
                        ))}
                        <td>{r.latency.p95.toFixed(3)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </article>
              <h2>Missed evidence</h2>
              {report.runs.map((r) => (
                <details key={r.method}>
                  <summary>{r.method}</summary>
                  {r.details
                    .filter((d) => d.metrics && d.metrics.recall < 1)
                    .map((d) => (
                      <p key={d.id}>
                        Query {d.id} · expected {d.expected.join(", ")} · found{" "}
                        {d.ids.join(", ")}
                      </p>
                    ))}
                </details>
              ))}
            </>
          ) : (
            <p>Run npm run eval:smoke and reopen Evaluation.</p>
          )
        ) : (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              <div className="row">
                <input
                  required
                  maxLength={1000}
                  value={q}
                  placeholder="What does E_POOL_17 mean?"
                  aria-label="Question"
                  onChange={(e) => Q(e.target.value)}
                />
                <button className="go" disabled={busy}>
                  {tab ? "Compare" : "Ask"} ↗
                </button>
              </div>
              <div className="controls">
                {!tab && (
                  <select
                    aria-label="Mode"
                    value={mode}
                    onChange={(e) => M(e.target.value)}
                  >
                    <option value="hybrid">Hybrid RRF</option>
                    <option value="keyword">BM25</option>
                    <option value="vector">Vector</option>
                  </select>
                )}
                <select
                  aria-label="Document"
                  value={doc}
                  onChange={(e) => F(e.target.value)}
                >
                  <option value="">All documents</option>
                  {docs
                    .filter((d) => d.status === "ready")
                    .map((d) => (
                      <option value={d.id} key={d.id}>
                        {d.name}
                      </option>
                    ))}
                </select>
                <label>
                  Top K{" "}
                  <input
                    type="number"
                    min="1"
                    max="20"
                    required
                    value={k}
                    onChange={(e) => K(+e.target.value)}
                  />
                </label>
                {!tab && (
                  <label>
                    <input
                      type="checkbox"
                      checked={rerank}
                      onChange={() => R(!rerank)}
                    />{" "}
                    Lexical rerank
                  </label>
                )}
              </div>
            </form>
            {!docs.length && (
              <p>Add files under Documents or run npm run ingest.</p>
            )}
            {a && !tab && a.answer && (
              <article>
                <small>
                  {a.generation} · {a.ms.toFixed(2)} ms retrieval ·{" "}
                  {a.totalMs.toFixed(2)} ms total{" "}
                  {a.usage && a.usage.totalTokenCount + " tokens"}{" "}
                  {a.fallback && " · Gemini unavailable or invalid"}{" "}
                  {a.warnings}
                </small>
                <p>
                  {a.answer.split(/(\[S\d+\])/).map((s, i) =>
                    a.sources.some((h) => "[" + h.label + "]" === s) ? (
                      <a key={i} href={"#" + s.slice(1, -1)}>
                        {s}
                      </a>
                    ) : (
                      s
                    ),
                  )}
                </p>
              </article>
            )}
            <div className="grid">
              {results.map((r, i) => (
                <section key={i}>
                  <h2>
                    {tab ? r.mode : "Evidence"} · {r.ms.toFixed(2)} ms
                  </h2>
                  {r.warnings}
                  {!r.hits.length && "No matches"}
                  {r.hits.map((h, j) => {
                    const label = r.sources?.find((x) => x.id === h.id)?.label;
                    return (
                      <article key={h.id} id={label}>
                        <b>
                          {label || j + 1} · {h.name}
                        </b>
                        <p>{h.text}</p>
                        <small>
                          p{h.page} · {h.heading} · chunk {h.pos + 1}
                          <br />
                          {h.lexRank &&
                            "BM25 #" +
                              h.lexRank +
                              " " +
                              h.bm25?.toFixed(3)}{" "}
                          {h.vectorRank &&
                            "Vector #" +
                              h.vectorRank +
                              " " +
                              h.cosine?.toFixed(3)}{" "}
                          {h.fused && "RRF " + h.fused.toFixed(4)}
                        </small>
                      </article>
                    );
                  })}
                </section>
              ))}
            </div>
          </>
        )}
      </main>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
