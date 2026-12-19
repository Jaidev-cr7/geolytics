"""GEOlytics FastAPI ML service (internal Docker network only)."""

from __future__ import annotations

import json
import logging
import os
import secrets
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

from app.aspects import detect_aspects
from app.embeddings import EmbeddingEngine, classify_intent, cluster_prompts
from app.entities import extract_entities
from app.sentiment import SentimentEngine

logger = logging.getLogger(__name__)

app = FastAPI(title="GEOlytics ML Service", version="1.0.0")

sentiment_engine = SentimentEngine()
embedding_engine = EmbeddingEngine()
ARTIFACTS_DIR = Path(os.getenv("ML_ARTIFACTS_DIR", "/artifacts"))
ACTIVE_MODEL_STATE_FILE = ARTIFACTS_DIR / "sentiment" / "active_model.json"


def _load_staged_custom_model(name: str, version: str) -> None:
    if ".." in name or ".." in version or "/" in name or "/" in version or "\\" in name or "\\" in version:
        raise FileNotFoundError("Invalid model name or version")
    sentiment_root = (ARTIFACTS_DIR / "sentiment").resolve()
    safe_dir = f"{name}-{version}"
    target_dir = (sentiment_root / safe_dir).resolve()
    if target_dir.parent != sentiment_root:
        raise FileNotFoundError("Invalid staged model path")
    if not (target_dir / "model" / "model.safetensors").exists():
        raise FileNotFoundError(f"Staged model artifact not found at {target_dir}")

    metadata = json.loads((target_dir / "metadata.json").read_text(encoding="utf-8"))
    label_map_raw = json.loads((target_dir / "label_map.json").read_text(encoding="utf-8"))
    id2label = {int(k): str(v).upper() for k, v in label_map_raw["id2label"].items()}
    temperature = float(metadata.get("calibration_temperature", 1.0))

    sentiment_engine.load_custom_model(
        model_dir=str(target_dir / "model"),
        name=name,
        version=version,
        label_map=id2label,
        temperature=temperature,
    )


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
