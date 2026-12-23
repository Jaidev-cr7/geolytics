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
from app.evaluation import (
    compute_calibration_metrics,
    compute_paired_bootstrap_comparison,
    evaluate_predictions,
)
from app.main import app, sentiment_engine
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


def test_evaluation_metrics_confusion_matrix_slices_and_calibration() -> None:
    items = [
        {"id": "1", "text": "a", "target_brand": "Acme", "brand": "Acme", "aspect": "PRICING", "true_label": "POSITIVE"},
        {"id": "2", "text": "b", "target_brand": "Acme", "brand": "Acme", "aspect": "PRICING", "true_label": "NEGATIVE"},
        {"id": "3", "text": "c", "target_brand": "Beta", "brand": "Beta", "aspect": "SUPPORT", "true_label": "NEUTRAL"},
        {"id": "4", "text": "d", "target_brand": "Beta", "brand": "Beta", "aspect": "SUPPORT", "true_label": "MIXED"},
        {"id": "5", "text": "e", "target_brand": "Acme", "brand": "Acme", "aspect": "FEATURES", "true_label": "POSITIVE"},
    ]
    preds = [
        {"label": "POSITIVE", "probabilities": {"POSITIVE": 0.9, "NEGATIVE": 0.05, "NEUTRAL": 0.03, "MIXED": 0.02}, "confidence": 0.9},
        {"label": "NEGATIVE", "probabilities": {"POSITIVE": 0.05, "NEGATIVE": 0.85, "NEUTRAL": 0.05, "MIXED": 0.05}, "confidence": 0.85},
        {"label": "NEUTRAL", "probabilities": {"POSITIVE": 0.1, "NEGATIVE": 0.1, "NEUTRAL": 0.75, "MIXED": 0.05}, "confidence": 0.75},
        {"label": "POSITIVE", "probabilities": {"POSITIVE": 0.6, "NEGATIVE": 0.1, "NEUTRAL": 0.1, "MIXED": 0.2}, "confidence": 0.6},
        {"label": "POSITIVE", "probabilities": {"POSITIVE": 0.95, "NEGATIVE": 0.02, "NEUTRAL": 0.02, "MIXED": 0.01}, "confidence": 0.95},
    ]

    report = evaluate_predictions(
        items,
        preds,
        model_info={"name": "test-model", "version": "1.0.0", "kind": "CUSTOM"},
        n_bootstrap=300,
        seed=42,
    )
    report_repeat = evaluate_predictions(
        items,
        preds,
        model_info={"name": "test-model", "version": "1.0.0", "kind": "CUSTOM"},
        n_bootstrap=300,
        seed=42,
    )

    assert report == report_repeat  # strictly deterministic with seed
    assert report["n_items"] == 5
    assert report["accuracy"] == 0.8
    assert report["accuracy_ci_95"]["lower_95"] <= report["accuracy"] <= report["accuracy_ci_95"]["upper_95"]
    assert 0.0 <= report["macro_f1"] <= 1.0
    assert report["macro_f1_ci_95"]["lower_95"] <= report["macro_f1_ci_95"]["upper_95"]

    # 4x4 confusion matrix checks
    assert report["confusion_matrix"]["POSITIVE"]["POSITIVE"] == 2
    assert report["confusion_matrix"]["MIXED"]["POSITIVE"] == 1
    assert report["confusion_matrix"]["MIXED"]["MIXED"] == 0
    assert report["per_class"]["POSITIVE"]["support"] == 2
    assert report["per_class"]["MIXED"]["f1"] == 0.0

    # Brand & aspect slice errors
    assert report["brand_errors"]["Acme"]["count"] == 3
    assert report["brand_errors"]["Acme"]["errors"] == 0
    assert report["brand_errors"]["Beta"]["errors"] == 1
    assert report["aspect_errors"]["SUPPORT"]["errors"] == 1
    assert report["aspect_errors"]["PRICING"]["accuracy"] == 1.0

    # Calibration checks (10 bins, ECE & Brier in valid ranges)
    cal = report["calibration"]
    assert cal["n_bins"] == 10
    assert 0.0 <= cal["ece"] <= 1.0
    assert 0.0 <= cal["brier_score"] <= 2.0
    assert sum(b["count"] for b in cal["bins"]) == 5


def test_perfect_calibration_and_paired_bootstrap_significance() -> None:
    import numpy as np

    # Perfect calibrated probabilities -> ECE=0, Brier=0
    y_true = np.array([0, 1, 2, 3] * 10, dtype=np.int64)
    y_pred_perfect = y_true.copy()
    probs = np.eye(4, dtype=np.float64)[y_true]
    cal = compute_calibration_metrics(probs, y_true, y_pred_perfect, n_bins=10)
    assert cal["ece"] == 0.0
    assert cal["brier_score"] == 0.0

    # Baseline gets half wrong -> paired bootstrap CI lower bound > 0
    y_pred_weak = y_true.copy()
    y_pred_weak[::2] = (y_pred_weak[::2] + 1) % 4
    paired = compute_paired_bootstrap_comparison(
        y_true, y_pred_perfect, y_pred_weak, n_bootstrap=500, seed=7
    )
    assert paired["custom_macro_f1"] == 1.0
    assert paired["baseline_macro_f1"] < 0.6
    assert paired["ci_diff_lower"] > 0.0
    assert paired["significant_improvement"] is True

    # Identical predictions -> not significant
    paired_tie = compute_paired_bootstrap_comparison(
        y_true, y_pred_perfect, y_pred_perfect, n_bootstrap=300, seed=7
    )
    assert paired_tie["mean_diff"] == 0.0
    assert paired_tie["significant_improvement"] is False


def test_v1_evaluate_endpoint_preserves_active_model_and_validates_inputs() -> None:
    # Requires internal token
    assert client.post("/v1/evaluate", json={"items": []}).status_code == 401

    # Record current active model before evaluation
    active_before = dict(sentiment_engine.active_info)

    gold_items = [
        {"id": "g1", "text": "AcmeCloud has excellent features and great reliability.", "target_brand": "AcmeCloud", "aspect": "FEATURES", "true_label": "POSITIVE", "brand": "AcmeCloud", "stratum": "b1|POSITIVE|AI_RESPONSE|gemini"},
        {"id": "g2", "text": "AcmeCloud pricing is expensive and slow.", "target_brand": "AcmeCloud", "aspect": "PRICING", "true_label": "NEGATIVE", "brand": "AcmeCloud", "stratum": "b1|NEGATIVE|AI_RESPONSE|gemini"},
        {"id": "g3", "text": "AcmeCloud was founded in 2018.", "target_brand": "AcmeCloud", "aspect": "GENERAL", "true_label": "NEUTRAL", "brand": "AcmeCloud", "stratum": "b1|NEUTRAL|AI_RESPONSE|gemini"},
        {"id": "g4", "text": "AcmeCloud is intuitive and reliable but expensive.", "target_brand": "AcmeCloud", "aspect": "PRICING", "true_label": "MIXED", "brand": "AcmeCloud", "stratum": "b1|MIXED|AI_RESPONSE|gemini"},
    ]
    baseline_preds = [
        {"id": "g1", "predicted_label": "NEUTRAL"},
        {"id": "g2", "predicted_label": "NEUTRAL"},
        {"id": "g3", "predicted_label": "NEUTRAL"},
        {"id": "g4", "predicted_label": "NEUTRAL"},
    ]

    resp = client.post(
        "/v1/evaluate",
        json={
            "items": gold_items,
            "model_name": "geolytics-aspect-sentiment",
            "model_version": "1.0.0",
            "model_kind": "CUSTOM",
            "baseline_predictions": baseline_preds,
            "n_bootstrap": 300,
            "seed": 42,
        },
        headers=AUTH_HEADERS,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["model"]["name"] == "geolytics-aspect-sentiment"
    assert body["model"]["version"] == "1.0.0"
    assert body["n_items"] == 4
    assert body["accuracy"] == 1.0
    assert body["macro_f1"] == 1.0
    assert body["paired_baseline_comparison"] is not None
    assert body["paired_baseline_comparison"]["custom_macro_f1"] == 1.0
    assert body["paired_baseline_comparison"]["n_paired"] == 4
    assert set(body["confusion_matrix"].keys()) == {"POSITIVE", "NEGATIVE", "NEUTRAL", "MIXED"}
    assert "AcmeCloud" in body["brand_errors"]
    assert "PRICING" in body["aspect_errors"]
    assert body["calibration"]["n_bins"] == 10

    # Active model state MUST NOT have been mutated by /v1/evaluate
    assert sentiment_engine.active_info == active_before

    # Reject path traversal in model_name
    bad_path = client.post(
        "/v1/evaluate",
        json={"items": gold_items[:1], "model_name": "../escape", "model_version": "1.0.0"},
        headers=AUTH_HEADERS,
    )
    assert bad_path.status_code == 400

    # Reject unsupported true_label
    bad_label = client.post(
        "/v1/evaluate",
        json={"items": [{**gold_items[0], "true_label": "INVALID_LABEL"}]},
        headers=AUTH_HEADERS,
    )
    assert bad_label.status_code == 400


def test_comparative_target_marker_isolation():
    """Verifies target-conditioned formatting wraps ONLY the requested brand in comparative text."""
    text = "Alpha offers excellent customer support, while Beta has poor reliability."
    sa_a, sb_a = format_sentiment_input(text, "Alpha", "SUPPORT")
    sa_b, sb_b = format_sentiment_input(text, "Beta", "RELIABILITY")

    assert sa_a == "Alpha | SUPPORT"
    assert sb_a == "<t>Alpha</t> offers excellent customer support, while Beta has poor reliability."
    assert "<t>Beta</t>" not in sb_a

    assert sa_b == "Beta | RELIABILITY"
    assert sb_b == "Alpha offers excellent customer support, while <t>Beta</t> has poor reliability."
    assert "<t>Alpha</t>" not in sb_b
