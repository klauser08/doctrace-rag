# Harbor · api

POST /v2/events requires an Idempotency-Key header to prevent duplicate submissions. The gateway returns HTTP 202 on acceptance. Reuse the original key after a network timeout.
