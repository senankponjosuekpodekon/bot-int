"""Run: DATABASE_URL=postgresql://x pytest apps/rag  (needs requirements.txt + pytest)."""
import asyncio
import os

import pytest

os.environ.setdefault("DATABASE_URL", "postgresql://u:p@localhost/db")
os.environ["RAG_INTERNAL_TOKEN"] = "s3cret"

import main  # noqa: E402
from fastapi import HTTPException  # noqa: E402
from pydantic import ValidationError  # noqa: E402


def run(coro):
    return asyncio.run(coro)


def test_rejects_missing_or_wrong_token():
    for bad in (None, "", "wrong"):
        with pytest.raises(HTTPException) as e:
            run(main.require_internal_token(bad))
        assert e.value.status_code == 401


def test_accepts_correct_token():
    assert run(main.require_internal_token("s3cret")) is None


def test_fails_closed_when_unconfigured(monkeypatch):
    monkeypatch.setattr(main, "INTERNAL_TOKEN", "")
    monkeypatch.setattr(main, "ALLOW_UNAUTHENTICATED", False)
    with pytest.raises(HTTPException) as e:
        run(main.require_internal_token("anything"))
    assert e.value.status_code == 503


def test_unauthenticated_requires_explicit_opt_in(monkeypatch):
    monkeypatch.setattr(main, "INTERNAL_TOKEN", "")
    monkeypatch.setattr(main, "ALLOW_UNAUTHENTICATED", True)
    assert run(main.require_internal_token(None)) is None


def test_search_request_bounds():
    for bad in ({"k": 0}, {"k": -3}, {"k": 21}, {"query": "x" * 2001}):
        with pytest.raises(ValidationError):
            main.SearchReq(tenantId="t", **{"query": "q", **bad})
    assert main.SearchReq(tenantId="t", query="q", k=5).k == 5


def test_ingest_requires_tenant_and_caps_size():
    with pytest.raises(ValidationError):
        main.IngestReq(documentId="d", content="x")  # tenantId missing
    with pytest.raises(ValidationError):
        main.IngestReq(documentId="d", tenantId="t", content="x" * (main.MAX_CONTENT_CHARS + 1))


def test_embed_request_cap():
    with pytest.raises(ValidationError):
        main.EmbedReq(texts=["a"] * (main.MAX_EMBED_TEXTS + 1))


def test_wrong_dimension_vector_is_not_embedded(monkeypatch):
    class R:
        def raise_for_status(self): ...
        def json(self): return {"embedding": [0.1] * 3}

    class H:
        async def post(self, *a, **k): return R()

    monkeypatch.setattr(main, "http", H())
    monkeypatch.setattr(main, "EMBED_BASE_URL", "")
    assert run(main.embed(["hello"])) == [None]
