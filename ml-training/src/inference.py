"""Inference utility for verifying exported safetensors artifacts."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import torch
from transformers import AutoModelForSequenceClassification, AutoTokenizer

from src.preprocessing import format_sentiment_input


class ExportedSentimentPredictor:
    """Loads an exported GEOlytics sentiment artifact for post-export smoke testing."""

    def __init__(self, artifact_dir: str | Path) -> None:
        self.root = Path(artifact_dir)
        self.metadata = json.loads((self.root / "metadata.json").read_text(encoding="utf-8"))
        label_map_raw = json.loads((self.root / "label_map.json").read_text(encoding="utf-8"))
        self.id2label = {int(k): str(v).upper() for k, v in label_map_raw["id2label"].items()}
        self.temperature = float(self.metadata.get("calibration_temperature", 1.0))

        model_dir = self.root / "model"
        self.tokenizer = AutoTokenizer.from_pretrained(
            str(model_dir), local_files_only=True, trust_remote_code=False
        )
        self.model = AutoModelForSequenceClassification.from_pretrained(
            str(model_dir),
            local_files_only=True,
            use_safetensors=True,
            trust_remote_code=False,
        )
        self.model.eval()

    def predict(self, text: str, target_brand: str, aspect: str = "GENERAL") -> dict[str, Any]:
        seg_a, seg_b = format_sentiment_input(text, target_brand, aspect)
        enc = self.tokenizer(
            seg_a, seg_b, truncation=True, max_length=256, return_tensors="pt"
        )
        with torch.no_grad():
            logits = self.model(**enc).logits / max(0.05, self.temperature)
            probs = torch.softmax(logits, dim=-1)[0].cpu().tolist()

        dist = {self.id2label[i]: round(float(p), 4) for i, p in enumerate(probs)}
        best = max(dist, key=lambda k: dist[k])
        return {"label": best, "confidence": dist[best], "probabilities": dist}
