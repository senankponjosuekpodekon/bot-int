"""bot-int RAG microservice — FastAPI + LangChain + pgvector.

Roles:
  POST /ingest  — semantic chunking + Ollama embeddings → knowledge_chunks
  POST /search  — hybrid search (vector cosine + FTS) with RRF fusion
  POST /embed   — raw embeddings passthrough (debug/utility)
  GET  /health  — liveness + DB check
"""
import hmac
import os
import logging
from contextlib import asynccontextmanager

import asyncpg
import httpx
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
from langchain_text_splitters import RecursiveCharacterTextSplitter

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("rag")

DATABASE_URL = os.environ["DATABASE_URL"]
OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://localhost:11434").rstrip("/")
OLLAMA_EMBED_MODEL = os.environ.get("OLLAMA_EMBED_MODEL", "llama3.1:latest")
# OpenAI-compatible embeddings take priority when configured (e.g. Jina).
EMBED_BASE_URL = os.environ.get("OPENAI_EMBED_BASE_URL", "").rstrip("/")
EMBED_API_KEY = os.environ.get("OPENAI_EMBED_API_KEY", "")
EMBED_MODEL = os.environ.get("OPENAI_EMBED_MODEL", "")
CF_ID = os.environ.get("OLLAMA_CF_ACCESS_CLIENT_ID", "")
CF_SECRET = os.environ.get("OLLAMA_CF_ACCESS_CLIENT_SECRET", "")
CHUNK_SIZE = int(os.environ.get("CHUNK_SIZE", "1000"))
CHUNK_OVERLAP = int(os.environ.get("CHUNK_OVERLAP", "200"))
EMBEDDING_DIMS = int(os.environ.get("EMBEDDING_DIMS", "1536"))
MAX_K = int(os.environ.get("MAX_SEARCH_RESULTS", "6"))
RERANK_MODEL = os.environ.get("JINA_RERANK_MODEL", "jina-reranker-v2-base-multilingual")
RERANK_CANDIDATES = int(os.environ.get("RERANK_CANDIDATES", "12"))
SIM_THRESHOLD = float(os.environ.get("KNOWLEDGE_SIMILARITY_THRESHOLD", "0.2"))
MAX_CONTENT_CHARS = int(os.environ.get("MAX_INGEST_CHARS", str(2_000_000)))
MAX_CHUNKS = int(os.environ.get("MAX_INGEST_CHUNKS", "1500"))
MAX_EMBED_TEXTS = int(os.environ.get("MAX_EMBED_TEXTS", "64"))

# Shared secret between the API and this service. The service has direct access to every tenant's
# knowledge, so it must never be reachable without it. Fail closed: with no token configured every
# protected endpoint answers 503 (set RAG_ALLOW_UNAUTHENTICATED=true only for local development).
INTERNAL_TOKEN = os.environ.get("RAG_INTERNAL_TOKEN", "")
ALLOW_UNAUTHENTICATED = os.environ.get("RAG_ALLOW_UNAUTHENTICATED", "").lower() == "true"

splitter = RecursiveCharacterTextSplitter(
    chunk_size=CHUNK_SIZE,
    chunk_overlap=CHUNK_OVERLAP,
    separators=["\n\n", "\n", ". ", "? ", "! ", ", ", " ", ""],
)

_headers = {}
if CF_ID and CF_SECRET:
    _headers = {"CF-Access-Client-Id": CF_ID, "CF-Access-Client-Secret": CF_SECRET}
if EMBED_API_KEY:
    _headers["Authorization"] = f"Bearer {EMBED_API_KEY}"

if not INTERNAL_TOKEN:
    log.warning(
        "RAG_INTERNAL_TOKEN is not set: %s",
        "UNAUTHENTICATED mode enabled (RAG_ALLOW_UNAUTHENTICATED=true)" if ALLOW_UNAUTHENTICATED
        else "all protected endpoints will refuse requests (503)",
    )


async def require_internal_token(x_internal_token: str | None = Header(default=None)) -> None:
    if not INTERNAL_TOKEN:
        if ALLOW_UNAUTHENTICATED:
            return
        raise HTTPException(503, "service not configured: RAG_INTERNAL_TOKEN is missing")
    if not x_internal_token or not hmac.compare_digest(x_internal_token.encode(), INTERNAL_TOKEN.encode()):
        raise HTTPException(401, "invalid internal token")


pool: asyncpg.Pool | None = None
http: httpx.AsyncClient | None = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    global pool, http
    # statement_cache_size=0: compatible with PgBouncer in transaction-pooling mode
    pool = await asyncpg.create_pool(DATABASE_URL, min_size=1, max_size=5, statement_cache_size=0)
    http = httpx.AsyncClient(timeout=httpx.Timeout(30.0), headers=_headers)
    yield
    await http.aclose()
    await pool.close()


app = FastAPI(title="bot-int RAG", lifespan=lifespan)


class IngestReq(BaseModel):
    documentId: str
    tenantId: str = Field(min_length=1, max_length=64)
    content: str = Field(min_length=1, max_length=MAX_CONTENT_CHARS)


class SearchReq(BaseModel):
    tenantId: str = Field(min_length=1, max_length=64)
    query: str = Field(max_length=2000)
    agentId: str | None = None
    businessId: str | None = None
    k: int = Field(default=MAX_K, ge=1, le=20)


class EmbedReq(BaseModel):
    texts: list[str] = Field(max_length=MAX_EMBED_TEXTS)


async def embed(texts: list[str]) -> list[list[float] | None]:
    out: list[list[float] | None] = []
    for t in texts:
        try:
            if EMBED_BASE_URL:
                r = await http.post(
                    f"{EMBED_BASE_URL}/embeddings",
                    json={"model": EMBED_MODEL, "input": t},
                )
                r.raise_for_status()
                vec = r.json()["data"][0]["embedding"]
            else:
                r = await http.post(
                    f"{OLLAMA_URL}/api/embeddings",
                    json={"model": OLLAMA_EMBED_MODEL, "prompt": t},
                )
                r.raise_for_status()
                vec = r.json()["embedding"]
            if len(vec) != EMBEDDING_DIMS:
                # A wrong-sized vector would fail at INSERT (or poison the index): treat as not embedded.
                log.error("embedding has %d dims, expected %d (check EMBEDDING_DIMS / model)", len(vec), EMBEDDING_DIMS)
                out.append(None)
            else:
                out.append(vec)
        except Exception as e:
            log.warning("embed failed: %s", e)
            out.append(None)
    return out


@app.get("/health")
async def health():
    try:
        await pool.fetchval("SELECT 1")
        db = "ok"
    except Exception:
        db = "error"
    return {"status": "ok" if db == "ok" else "degraded", "database": db}


@app.post("/ingest", dependencies=[Depends(require_internal_token)])
async def ingest(req: IngestReq):
    chunks = splitter.split_text(req.content) or [req.content]
    if len(chunks) > MAX_CHUNKS:
        raise HTTPException(413, f"document too large: {len(chunks)} chunks (max {MAX_CHUNKS})")
    vectors = await embed(chunks)
    async with pool.acquire() as conn:
        async with conn.transaction():
            # The document must belong to the tenant the caller claims: never write chunks for
            # (or wipe the chunks of) another tenant's document.
            owned = await conn.fetchval(
                'SELECT 1 FROM knowledge_documents WHERE id = $1 AND "tenantId" = $2',
                req.documentId, req.tenantId,
            )
            if not owned:
                raise HTTPException(404, "document not found for this tenant")
            await conn.execute('DELETE FROM knowledge_chunks WHERE "documentId" = $1', req.documentId)
            for i, (chunk, vec) in enumerate(zip(chunks, vectors)):
                vec_text = "[" + ",".join(str(x) for x in vec) + "]" if vec else None
                await conn.execute(
                    'INSERT INTO knowledge_chunks ("documentId", content, embedding, "chunkIndex", embedding_vector)'
                    " VALUES ($1, $2, $3, $4, $5::vector)",
                    req.documentId, chunk, str(vec) if vec else None, i, vec_text,
                )
    return {"documentId": req.documentId, "chunks": len(chunks), "embedded": sum(v is not None for v in vectors)}


@app.post("/search", dependencies=[Depends(require_internal_token)])
async def search(req: SearchReq):
    vec = (await embed([req.query]))[0]
    k = req.k
    # Fail-closed isolation (DECISIONS.md): `shared` no longer crosses businesses. A shared document is
    # visible only to agents of the SAME business (IS NOT DISTINCT FROM keeps legacy business-less
    # tenants working), never to every business of the tenant.
    scope = (
        "((doc.shared = true AND doc.\"businessId\" IS NOT DISTINCT FROM $4::uuid)"
        " OR (doc.scope = 'business' AND doc.\"businessId\" = $4::uuid)"
        " OR (doc.scope = 'agent' AND doc.\"agentId\" = $5::uuid))"
    )
    k_fetch = max(k, RERANK_CANDIDATES) if EMBED_BASE_URL else k
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            f"""
            WITH vec AS (
                SELECT chunk.id, 1 - (chunk.embedding_vector <=> $2::vector) AS score
                FROM knowledge_chunks chunk
                JOIN knowledge_documents doc ON chunk."documentId" = doc.id
                WHERE doc."tenantId" = $1 AND chunk.embedding_vector IS NOT NULL AND {scope}
                  AND 1 - (chunk.embedding_vector <=> $2::vector) >= {SIM_THRESHOLD}
                ORDER BY chunk.embedding_vector <=> $2::vector LIMIT $6
            ),
            fts AS (
                SELECT chunk.id, ts_rank_cd(
                    to_tsvector('simple', chunk.content),
                    plainto_tsquery('simple', $3)) AS score
                FROM knowledge_chunks chunk
                JOIN knowledge_documents doc ON chunk."documentId" = doc.id
                WHERE doc."tenantId" = $1 AND {scope}
                  AND to_tsvector('simple', chunk.content) @@ plainto_tsquery('simple', $3)
                ORDER BY score DESC LIMIT $6
            ),
            fused AS (
                SELECT id,
                       COALESCE(1.0/(60 + v.r), 0) + COALESCE(1.0/(60 + f.r), 0) AS rrf
                FROM (
                    SELECT id, ROW_NUMBER() OVER (ORDER BY score DESC) r FROM vec
                ) v
                FULL OUTER JOIN (
                    SELECT id, ROW_NUMBER() OVER (ORDER BY score DESC) r FROM fts
                ) f USING (id)
            )
            SELECT chunk.content, doc."sourceUrl", doc."createdAt", fused.rrf
            FROM fused
            JOIN knowledge_chunks chunk ON chunk.id = fused.id
            JOIN knowledge_documents doc ON chunk."documentId" = doc.id
            ORDER BY fused.rrf DESC LIMIT $6
            """,
            req.tenantId,
            "[" + ",".join(str(x) for x in vec) + "]" if vec else None,
            req.query, req.businessId or None, req.agentId or None, k_fetch,
        )
    results = [
        {"content": r["content"], "sourceUrl": r["sourceUrl"], "createdAt": str(r["createdAt"]), "score": float(r["rrf"])}
        for r in rows
    ]
    # Cross-encoder rerank via Jina when available (no local model needed).
    if EMBED_BASE_URL and EMBED_API_KEY and len(results) > k:
        try:
            r = await http.post(
                f"{EMBED_BASE_URL}/rerank",
                json={
                    "model": RERANK_MODEL,
                    "query": req.query,
                    "documents": [x["content"] for x in results],
                    "top_n": k,
                },
            )
            r.raise_for_status()
            ranked = r.json().get("results", [])
            results = [
                {**results[item["index"]], "score": item.get("relevance_score", 0)}
                for item in ranked
            ]
        except Exception as e:
            log.warning("rerank failed, keeping RRF order: %s", e)
            results = results[:k]
    return {"results": results}


@app.post("/embed", dependencies=[Depends(require_internal_token)])
async def embed_endpoint(req: EmbedReq):
    vecs = await embed(req.texts)
    if any(v is None for v in vecs):
        raise HTTPException(502, "embedding backend failed for at least one text")
    return {"embeddings": vecs}
