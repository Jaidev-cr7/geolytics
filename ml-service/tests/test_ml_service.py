"""Comprehensive unit & contract tests for GEOlytics FastAPI ml-service."""

from __future__ import annotations

import json
import os
import zipfile
from pathlib import Path

os.environ["ML_MODE"] = "stub"
os.environ["ML_SERVICE_TOKEN"] = "test_internal_token_123456"

import pytest
from fastapi.testclient import TestClient

from app.aspects import detect_aspects
from app.embeddings import cluster_prompts
from app.entities import extract_entities
from app.main import app
from app.model_registry import ModelImportError, validate_and_stage_model
from app.sentiment import apply_mixed_rule, format_sentiment_input

client = TestClient(app)
AUTH_HEADERS = {"X-Internal-Token": "test_internal_token_123456"}


def test_entity_extraction_exact_alias_fuzzy_and_longest_match() -> None:
    text = "Notion AI is faster than Notion, while AcmeClod has strong reporting."
    brands = [
        {
            "brand_id": "b1",
            "name": "Notion",
            "aliases": [{"alias_id": "a1", "alias": "Notion AI", "case_sensitive": False, "is_ambiguous": False}],
        },
        {"brand_id": "b2", "name": "AcmeCloud", "aliases": []},
    ]
    mentions = extract_entities(text, brands)
    matched = [(m["matched_text"], m["match_type"]) for m in mentions]
    assert ("Notion AI", "ALIAS") in matched
    assert ("Notion", "EXACT") in matched
    # "AcmeClod" fuzzy matches "AcmeCloud" (ratio ~94 >= 90)
    assert any(m["brand_id"] == "b2" and m["match_type"] == "FUZZY" for m in mentions)


def test_aspect_detection_and_mixed_rule() -> None:
    assert "PRICING" in detect_aspects("The pricing is too expensive for small teams.")
    assert detect_aspects("The company was founded in 2018.") == ["GENERAL"]

    lbl, probs, _ = apply_mixed_rule(0.45, 0.40, 0.15, 0.30, 0.30)
    assert lbl == "MIXED"
    assert abs(sum(probs.values()) - 1.0) < 0.02


def test_canonical_formatting_parity() -> None:
    seg_a, seg_b = format_sentiment_input(
        "AcmeCloud pricing is expensive compared to RivalPM.",
        "AcmeCloud",
        "pricing",
    )
    assert seg_a == "AcmeCloud | PRICING"
    assert seg_b == "<t>AcmeCloud</t> pricing is expensive compared to RivalPM."


def test_clustering_insufficient_data_gate() -> None:
    res = cluster_prompts(["p1", "p2"], ["text 1", "text 2"], [[0.1] * 384, [0.2] * 384], min_prompts=20)
    assert res["insufficient_data"] is True
    assert res["clusters"] == []


def test_model_import_rejects_pickle_bin_and_path_traversal(tmp_path: Path) -> None:
    # 1. Pickle .bin rejection
    bad_bin_zip = tmp_path / "bad_bin.zip"
    with zipfile.ZipFile(bad_bin_zip, "w") as zf:
        zf.writestr("model/pytorch_model.bin", b"malicious")
    with pytest.raises(ModelImportError, match="forbidden"):
        validate_and_stage_model(bad_bin_zip, tmp_path / "artifacts")

    # 2. Path traversal rejection
    bad_zip = tmp_path / "traversal.zip"
    with zipfile.ZipFile(bad_zip, "w") as zf:
        zf.writestr("../escape.txt", b"escape")
    with pytest.raises(ModelImportError, match="traversal"):
        validate_and_stage_model(bad_zip, tmp_path / "artifacts")


def test_fastapi_endpoints_and_internal_token_auth() -> None:
    assert client.get("/health").status_code == 200
    assert client.post("/v1/aspects/detect", json={"text": "pricing"}).status_code == 401

    r = client.post("/v1/aspects/detect", json={"text": "great pricing"}, headers=AUTH_HEADERS)
    assert r.status_code == 200
    assert "PRICING" in r.json()["aspects"]

    r2 = client.post(
        "/v1/sentiment/predict",
        json={"items": [{"text": "AcmeCloud has excellent features.", "target_brand": "AcmeCloud", "aspect": "FEATURES"}]},
        headers=AUTH_HEADERS,
    )
    assert r2.status_code == 200
    assert r2.json()["predictions"][0]["label"] == "POSITIVE"

    r3 = client.post("/v1/embeddings", json={"texts": ["best crm tools"]}, headers=AUTH_HEADERS)
    assert r3.status_code == 200
    assert len(r3.json()["embeddings"][0]) == 384
