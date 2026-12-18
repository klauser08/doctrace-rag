# Request paths

```mermaid
flowchart LR
 UI[React] --> API[Express + Zod]
 API --> Q[Serial upload queue]
 Q --> P[PDF or UTF-8 pages]
 P --> W[Word windows]
 W --> E[Embedding cache and providers]
 E --> DB[(SQLite)]
 DB --> I[Lazy memory index]
 API --> S[Search]
 S --> E
 S --> I
 I --> B[BM25]
 I --> V[Exact cosine]
 B --> R[RRF]
 V --> R
 R --> C[Optional lexical rerank and context]
 C --> A[Extracts or validated Gemini response]
 A --> UI
 CLI[Evaluation CLI] --> I
 CLI --> DB
```

* src/api.ts and server.ts bind loopback, check host and origin, limit request size and rate, issue request IDs and sanitize errors. GET /api/health, /api/documents?offset=0 (100 per page), /api/documents/:id, /api/ingestion/:job, /api/metrics, /api/evaluations and /api/evaluations/:id. POST /api/documents accepts multipart field file. DELETE /api/documents/:id cascades to chunks. POST /api/search or /api/ask accepts e.g. `{"q":"E_POOL_17","mode":"hybrid","k":5,"candidates":20,"rerank":false}`. Optional doc is a SHA-256 ID. Modes include keyword and vector.
* src/store.ts migrates an empty database to schema 1. docs records checksum, configuration, version, status and filename. jobs tracks attempts. chunks stores JSON metadata and normalized native-endian float32 blobs. vectors is a reusable content-addressed cache. runs stores report snapshots. Six uploads may be outstanding, one indexed at a time. Atomic chunk commit precedes availability. Recovery marks interrupted jobs failed. Reupload replaces stale entries and can temporarily remove availability.
* src/text.ts normalizes NFC and line endings. Offsets are zero-based, end-exclusive within normalized pages. Headings use Markdown ATX syntax. Sentence and paragraph boundaries are preferences with hard word caps. The embedding tokenizer can truncate unusual long sequences.
* src/embed.ts serializes batches, hashes normalized input with provider, task, model, revision and configuration and validates vector size and norm. Bounded retries use jitter on transient statuses. Timeouts release callers but cannot stop all underlying work. No hash substitution. src/rank.ts overlaps waiting for a query vector with lexical work. CPU ranking and SQLite are synchronous. The lazily built index and 128-entry result cache are invalidated on mutation. Keys also include generation and the full parsed query. Answers are never cached.
* src/answer.ts skips repeated and strongly overlapping passages, serializes selected evidence in rank order and validates returned bracket labels. Failed generation falls back to quotes or abstention. A strict majority of distinct non-stop query terms must occur in an extract. This can miss synonyms and accept irrelevant or contradictory text. The model receives explicit untrusted-data instructions. A valid ID proves neither entailment nor resistance to prompt injection. Offline output can quote hostile content verbatim. React renders text.
* Metrics combine persisted job and library counts with process totals. searchMs and answerMs accumulate elapsed milliseconds for completed stages, including cache hits and fallback work. Divide by retrievals and answers respectively. avgChars covers selected context, tokens sums available response usage, and llmFailureRate divides failed generation calls by attempted calls. Fallback counters count events.

## Operational limits

The service has no accounts, tenant isolation, malware scanner or parser sandbox. Local processes can access it. Keep it private. Budget for memory expansion during PDF parsing. Synchronous operations may delay deadlines. Back up library.db after clean shutdown and checkpoint, or use SQLite online backup. Retain originals separately. Copying a live database without its WAL risks data loss. Deletion removes active chunks but job IDs, reusable embedding blobs, WAL pages and backups may remain. No secure erasure guarantee.

For larger deployments add identity and ACL filters before retrieval, isolate parsing and encoding in bounded workers, and measure an ANN index against exact recall before migration. Keep separate index generations for rolling rebuilds.
