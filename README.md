# DocTrace — Evaluated Hybrid RAG Platform

Search technical documents locally, inspect why a passage ranked, and evaluate retrieval independently from generation. TypeScript on Node 24, Express, Zod, built-in SQLite, React and Vite. Single-user loopback application.

## Run

Use Node 24.22 or later in the 24.x line and npm 11. From a Git checkout at the repository root run

```sh
npm ci --ignore-scripts
npm run ingest
npm run eval:smoke
npm run build
npm start
```

Open http://127.0.0.1:3210. For development use `npm run dev` instead of building and starting. Run ingestion CLI with the server stopped. Only one Store process should own job recovery. The evaluation CLI writes its own results table. Reopen Evaluation after running it.

* Start with **Documents** to add UTF-8 TXT, Markdown or text PDFs up to 5 MB. A blank PDF needs OCR. Upload the same bytes to retry a failed job. Use `npm run ingest -- path/to/guide.pdf` for a local file.
* Ask **E_POOL_17** after sample ingestion. Follow the citation to the passage. Try **How can I prevent submitting the same event twice?** in Retrieval inspector with local embeddings. The inspector compares unreranked modes. Read any fallback notices.
* In a fresh checkout the default hash provider is an offline lexical smoke test. For learned search set `EMBEDDING_PROVIDER=local` in .env **before ingestion**. First use downloads pinned quantized MiniLM weights. Allow extra time for download with TIMEOUT_MS=90000. Reingest original files after model or chunk setting changes. Until every ready document matches, searches degrade to BM25. The app keeps extracted chunks and cannot rebuild arbitrary layouts without original files.
* See [.env.example](.env.example). BATCH_SIZE controls embedding batches. STRATEGY accepts fixed, paragraph, section or sentence. CHUNK_WORDS and OVERLAP count whitespace words. RAG_CONTEXT_BUDGET counts UTF-16 code units of serialized evidence. RAG_TOP_K and RAG_RERANKER_ENABLED supply API defaults, the UI passes explicit settings. REQUEST_MS sets the response deadline (90000 by default).
* **Remote data boundary** — leave Gemini settings blank for offline answers. Setting GEMINI_API_KEY and GEMINI_GENERATION_MODEL sends questions and evidence to Google and may incur charges. Selecting the gemini embedding provider also sends chunks and searches, requiring GEMINI_EMBEDDING_MODEL with support for 384 dimensions. Verify model access in your account. Enable TASK_TYPE only for compatible models and bump MODEL_REVISION when changing remote weights. No paid model is required. No live Gemini results are reported.

## Retrieval results

[Full BEIR SciFact test run](benchmarks/results/scifact-test-local-160-24-20-10.json) at 2c8eebb. All 5,183 abstracts and 300 test queries, 9,997 chunks, 20 candidates per method, K = 10. Latency measures warm ranking with query vectors ready on a Core Ultra 5 225H, excluding HTTP, encoding and answer generation.

Method | Recall@10 | MRR@10 | nDCG@10 | p95 ms
---|---:|---:|---:|---:
BM25 | .7573 | .5970 | .6322 | 6.18
MiniLM | .8000 | .5988 | .6438 | 6.80
Hybrid RRF | .8266 | .6370 | .6804 | 13.06
Hybrid + lexical coverage | .7673 | .5740 | .6162 | 14.14

Hybrid gained 6.92 recall percentage points over BM25 and cost more latency. Reranking stays opt-in. These comparisons apply to this implementation and split. [Evaluation methods and failure cases](docs/evaluation.md) include development checks, timing boundaries and dataset attribution.

```sh
npm run fetch
npm run warm
npm run eval:scifact
npm run benchmark
```

Fetch verifies the public archive. Run warm once with a fresh benchmark cache to time first-pass encoding. Benchmark runs six configurations on the small Harbor fixture. The CLI replaces matching result files and database rows. JSON includes per-query document IDs and machine configuration, CSV contains per-query metrics, Markdown summarizes. No external model API credentials are needed.

## Architecture and verification

[Architecture, routes and limitations](docs/architecture.md) · [Ask screenshot](docs/ask.png) · [Evaluation screenshot](docs/evaluation.png)

```sh
npm run typecheck
npm run lint
npm test
npm run build
npm run smoke
```

Smoke uses installed Edge headlessly on an isolated library and updates screenshots. Set BROWSER=chrome to use installed Chrome. CI excludes browser and model downloads. Vite uses Rollup's WASM distribution for portability on Windows.

## Licensing and references

[MIT](LICENSE) covers original code. Third-party dependencies retain their licenses. The locked tree includes MIT, Apache, BSD, ISC, Blue Oak and LGPL components including platform-specific libvips packages. Review bundled notices before binary redistribution. No model or benchmark corpus is redistributed. MiniLM's [model card](https://huggingface.co/Xenova/all-MiniLM-L6-v2) lists Apache-2.0. See dataset terms below in the evaluation notes.

Design references include [rag-pipeline-ts](https://github.com/ConnorMeador/rag-pipeline-ts), [retrieval-lab](https://github.com/trichains/retrieval-lab), [RAG Techniques](https://github.com/NirDiamant/RAG_Techniques), [Transformers.js](https://github.com/huggingface/transformers.js) and [Google Gen AI](https://github.com/googleapis/js-genai). Retrieval and metrics are implemented here.
