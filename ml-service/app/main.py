"""GEOlytics FastAPI ML service (internal Docker network only)."""

from __future__ import annotations

import json
import logging
import os
import secrets
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.aspects import detect_aspects
from app.embeddings import EmbeddingEngine, classify_intent, cluster_prompts
from app.entities import extract_entities
from app.evaluation import evaluate_predictions
from app.sentiment import SentimentEngine

logger = logging.getLogger(__name__)

app = FastAPI(title="GEOlytics ML Service", version="1.0.0")

sentiment_engine = SentimentEngine()
embedding_engine = EmbeddingEngine()
ARTIFACTS_DIR = Path(os.getenv("ML_ARTIFACTS_DIR", "/artifacts"))
ACTIVE_MODEL_STATE_FILE = ARTIFACTS_DIR / "sentiment" / "active_model.json"


def _resolve_staged_custom_model_dir(name: str, version: str) -> Path:
    if ".." in name or ".." in version or "/" in name or "/" in version or "\\" in name or "\\" in version:
        raise FileNotFoundError("Invalid model name or version")
    sentiment_root = (ARTIFACTS_DIR / "sentiment").resolve()
    safe_dir = f"{name}-{version}"
    target_dir = (sentiment_root / safe_dir).resolve()
    if target_dir.parent != sentiment_root:
        raise FileNotFoundError("Invalid staged model path")
    if not (target_dir / "model" / "model.safetensors").exists():
        raise FileNotFoundError(f"Staged model artifact not found at {target_dir}")
    return target_dir


def _load_staged_custom_model_into(engine: SentimentEngine, name: str, version: str) -> None:
    target_dir = _resolve_staged_custom_model_dir(name, version)
    metadata = json.loads((target_dir / "metadata.json").read_text(encoding="utf-8"))
    label_map_raw = json.loads((target_dir / "label_map.json").read_text(encoding="utf-8"))
    id2label = {int(k): str(v).upper() for k, v in label_map_raw["id2label"].items()}
    temperature = float(metadata.get("calibration_temperature", 1.0))

    engine.load_custom_model(
        model_dir=str(target_dir / "model"),
        name=name,
        version=version,
        label_map=id2label,
        temperature=temperature,
    )


def _load_staged_custom_model(name: str, version: str) -> None:
    _load_staged_custom_model_into(sentiment_engine, name, version)


def _persist_active_model(name: str, version: str) -> None:
    if sentiment_engine.mode == "stub":
        return
    try:
        ACTIVE_MODEL_STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        ACTIVE_MODEL_STATE_FILE.write_text(
            json.dumps({"name": name, "version": version}, indent=2),
            encoding="utf-8",
        )
    except OSError as exc:
        logger.warning("Failed to persist active model state: %s", exc)


def _restore_active_model() -> None:
    if sentiment_engine.mode == "stub" or not ACTIVE_MODEL_STATE_FILE.exists():
        return
    try:
        state = json.loads(ACTIVE_MODEL_STATE_FILE.read_text(encoding="utf-8"))
        name = str(state.get("name", "")).strip()
        version = str(state.get("version", "")).strip()
        if not name or not version:
            return
        if name == "distilbert-baseline" and version == "baseline-v1":
            sentiment_engine.activate_baseline()
            return
        _load_staged_custom_model(name, version)
        logger.info("Restored persisted custom sentiment model %s (%s)", name, version)
    except Exception as exc:
        logger.warning(
            "Failed to restore persisted custom sentiment model; falling back to baseline: %s",
            exc,
        )
        sentiment_engine.activate_baseline()


_restore_active_model()


def verify_internal_token(x_internal_token: str | None = Header(default=None)) -> None:
    expected = os.getenv("ML_SERVICE_TOKEN", "dev_internal_ml_service_token_12345")
    if not x_internal_token or not secrets.compare_digest(x_internal_token, expected):
        raise HTTPException(status_code=401, detail="Invalid internal service token")


class EntitiesRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=50000)
    brands: list[dict[str, Any]] = Field(default_factory=list)


class AspectsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=10000)


class SentimentItem(BaseModel):
    text: str = Field(..., min_length=1, max_length=5000)
    target_brand: str = Field(default="", max_length=200)
    aspect: str = Field(default="GENERAL", max_length=60)


class SentimentRequest(BaseModel):
    items: list[SentimentItem] = Field(..., max_length=64)
    model_version: str | None = None


class EmbeddingsRequest(BaseModel):
    texts: list[str] = Field(..., max_length=128)


class IntentRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)


class ClusterRequest(BaseModel):
    prompt_ids: list[str]
    texts: list[str]
    embeddings: list[list[float]]


class ActivateModelRequest(BaseModel):
    name: str
    version: str


class EvaluationItem(BaseModel):
    id: str = Field(..., min_length=1, max_length=200)
    text: str = Field(..., min_length=1, max_length=5000)
    target_brand: str = Field(default="", max_length=200)
    aspect: str = Field(default="GENERAL", max_length=60)
    true_label: str = Field(..., min_length=1, max_length=20)
    brand: str | None = Field(default=None, max_length=200)
    stratum: str | None = Field(default=None, max_length=300)


class BaselinePredictionItem(BaseModel):
    id: str = Field(..., min_length=1, max_length=200)
    predicted_label: str = Field(..., min_length=1, max_length=20)
    probabilities: dict[str, float] | None = None
    confidence: float | None = None


class EvaluateRequest(BaseModel):
    model_config = ConfigDict(protected_namespaces=())
    items: list[EvaluationItem] = Field(..., min_length=1, max_length=2000)
    model_name: str | None = None
    model_version: str | None = None
    model_kind: str | None = None
    baseline_predictions: list[BaselinePredictionItem] | None = None
    n_bootstrap: int = Field(default=1000, ge=100, le=5000)
    seed: int = Field(default=42)


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "mode": sentiment_engine.mode,
        "active_sentiment": sentiment_engine.active_info,
    }


@app.get("/models", dependencies=[Depends(verify_internal_token)])
def list_models() -> dict[str, Any]:
    staged: list[dict[str, Any]] = []
    sent_dir = ARTIFACTS_DIR / "sentiment"
    if sent_dir.exists():
        for child in sorted(sent_dir.iterdir()):
            meta_file = child / "metadata.json"
            if meta_file.exists():
                staged.append(json.loads(meta_file.read_text(encoding="utf-8")))
    return {
        "active_sentiment": sentiment_engine.active_info,
        "embedding_model": embedding_engine.model_name,
        "staged_artifacts": staged,
    }


@app.post("/v1/entities/extract", dependencies=[Depends(verify_internal_token)])
def api_extract_entities(req: EntitiesRequest) -> dict[str, Any]:
    return {"mentions": extract_entities(req.text, req.brands)}


@app.post("/v1/aspects/detect", dependencies=[Depends(verify_internal_token)])
def api_detect_aspects(req: AspectsRequest) -> dict[str, Any]:
    return {"aspects": detect_aspects(req.text)}


@app.post("/v1/sentiment/predict", dependencies=[Depends(verify_internal_token)])
def api_predict_sentiment(req: SentimentRequest) -> dict[str, Any]:
    items = [it.model_dump() for it in req.items]
    return {"predictions": sentiment_engine.predict(items)}


@app.post("/v1/embeddings", dependencies=[Depends(verify_internal_token)])
def api_embeddings(req: EmbeddingsRequest) -> dict[str, Any]:
    return {
        "model": embedding_engine.model_name,
        "embeddings": embedding_engine.encode(req.texts),
    }


@app.post("/v1/intent/classify", dependencies=[Depends(verify_internal_token)])
def api_intent(req: IntentRequest) -> dict[str, Any]:
    return classify_intent(req.text)


@app.post("/v1/clusters", dependencies=[Depends(verify_internal_token)])
def api_clusters(req: ClusterRequest) -> dict[str, Any]:
    return cluster_prompts(req.prompt_ids, req.texts, req.embeddings)


@app.post("/v1/models/activate", dependencies=[Depends(verify_internal_token)])
def api_activate_model(req: ActivateModelRequest) -> dict[str, Any]:
    if req.name == "distilbert-baseline" and req.version == "baseline-v1":
        sentiment_engine.activate_baseline()
        _persist_active_model(req.name, req.version)
        return {"status": "activated", "active_sentiment": sentiment_engine.active_info}

    try:
        _load_staged_custom_model(req.name, req.version)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Staged model artifact not found")

    _persist_active_model(req.name, req.version)
    return {"status": "activated", "active_sentiment": sentiment_engine.active_info}


def _predict_in_batches(
    predict_fn: Any, items: list[dict[str, str]], batch_size: int = 32
) -> list[dict[str, Any]]:
    preds: list[dict[str, Any]] = []
    for start in range(0, len(items), batch_size):
        preds.extend(predict_fn(items[start : start + batch_size]))
    return preds


@app.post("/v1/evaluate", dependencies=[Depends(verify_internal_token)])
def api_evaluate(req: EvaluateRequest) -> dict[str, Any]:
    """Evaluates active or specified model on Gold Set items WITHOUT mutating active model state."""
    raw_items = [it.model_dump() for it in req.items]
    infer_items = [
        {
            "text": it["text"],
            "target_brand": it["target_brand"],
            "aspect": it["aspect"],
        }
        for it in raw_items
    ]

    model_name = req.model_name.strip() if req.model_name else None
    model_version = req.model_version.strip() if req.model_version else None
    model_kind = req.model_kind.strip().upper() if req.model_kind else None

    if model_name and (".." in model_name or "/" in model_name or "\\" in model_name):
        raise HTTPException(status_code=400, detail="Invalid model_name")
    if model_version and (".." in model_version or "/" in model_version or "\\" in model_version):
        raise HTTPException(status_code=400, detail="Invalid model_version")

    active_info = dict(sentiment_engine.active_info)
    is_baseline_req = (
        model_kind == "BASELINE"
        or (model_name == "distilbert-baseline" and (model_version in (None, "baseline-v1")))
    )

    if not model_name and not model_version and not is_baseline_req:
        # Evaluate currently active model
        predictions = _predict_in_batches(sentiment_engine.predict, infer_items)
        eval_model_info = active_info
    elif is_baseline_req:
        # Evaluate baseline WITHOUT altering sentiment_engine.active_info or custom model
        eval_model_info = {
            "name": model_name or "distilbert-baseline",
            "version": model_version or "baseline-v1",
            "kind": "BASELINE",
        }
        if sentiment_engine.mode == "stub":
            predictions = [sentiment_engine._predict_stub(it) for it in infer_items]
        else:
            predictions = _predict_in_batches(sentiment_engine._predict_baseline, infer_items)
    elif model_name == active_info.get("name") and (
        model_version is None or model_version == active_info.get("version")
    ):
        # Requested model is already the active model
        predictions = _predict_in_batches(sentiment_engine.predict, infer_items)
        eval_model_info = active_info
    else:
        # Evaluate a staged custom model in an ephemeral SentimentEngine so active_info is untouched
        if not model_name or not model_version:
            raise HTTPException(
                status_code=400,
                detail="Both model_name and model_version are required to evaluate a non-active model",
            )
        if sentiment_engine.mode == "stub":
            eval_model_info = {
                "name": model_name,
                "version": model_version,
                "kind": model_kind or "CUSTOM",
            }
            predictions = [sentiment_engine._predict_stub(it) for it in infer_items]
        else:
            temp_engine = SentimentEngine()
            try:
                _load_staged_custom_model_into(temp_engine, model_name, model_version)
            except FileNotFoundError:
                raise HTTPException(status_code=404, detail="Staged model artifact not found")
            predictions = _predict_in_batches(temp_engine.predict, infer_items)
            eval_model_info = dict(temp_engine.active_info)

    baseline_preds = (
        [bp.model_dump() for bp in req.baseline_predictions]
        if req.baseline_predictions
        else None
    )

    try:
        return evaluate_predictions(
            raw_items,
            predictions,
            model_info=eval_model_info,
            baseline_predictions=baseline_preds,
            n_bootstrap=req.n_bootstrap,
            seed=req.seed,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
