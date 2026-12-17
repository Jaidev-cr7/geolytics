"""Brand-aware, aspect-based sentiment inference (pretrained baseline + custom DistilBERT)."""

from __future__ import annotations

import math
import os
import re
from typing import Any

CANONICAL_LABELS = ("POSITIVE", "NEGATIVE", "NEUTRAL", "MIXED")
INPUT_FORMAT_VERSION = 1


def format_sentiment_input(text: str, target_brand: str, aspect: str) -> tuple[str, str]:
    """Canonical input_format_version=1 encoder shared with training preprocessing.py.

    Returns (segment_a, segment_b):
      - segment_a: "{target_brand} | {aspect}"
      - segment_b: text with first case-insensitive occurrence of target_brand wrapped in <t>...</t>
    """
    brand_clean = target_brand.strip()
    aspect_clean = aspect.strip().upper() or "GENERAL"
    segment_a = f"{brand_clean} | {aspect_clean}"

    if brand_clean:
        pattern = re.compile(rf"(?<!\w)({re.escape(brand_clean)})(?!\w)", re.IGNORECASE)
        segment_b = pattern.sub(r"<t>\1</t>", text.strip(), count=1)
    else:
        segment_b = text.strip()
    return segment_a, segment_b


def apply_mixed_rule(
    pos_prob: float,
    neg_prob: float,
    neu_prob: float,
    pos_threshold: float = 0.30,
    neg_threshold: float = 0.30,
) -> tuple[str, dict[str, float], float]:
    """Maps 3-class baseline probabilities into 4 classes using a documented mixed rule.

    If both P(positive) >= pos_threshold and P(negative) >= neg_threshold,
    the prediction is labelled MIXED with probability mass redistributed proportionally.
    """
    total = pos_prob + neg_prob + neu_prob
    if total <= 0:
        return "NEUTRAL", {"POSITIVE": 0.0, "NEGATIVE": 0.0, "NEUTRAL": 1.0, "MIXED": 0.0}, 1.0

    p_pos = pos_prob / total
    p_neg = neg_prob / total
    p_neu = neu_prob / total

    if p_pos >= pos_threshold and p_neg >= neg_threshold:
        p_mix = min(0.95, p_pos + p_neg)
        rem = max(0.0, 1.0 - p_mix)
        probs = {
            "POSITIVE": round(p_pos * rem, 4),
            "NEGATIVE": round(p_neg * rem, 4),
            "NEUTRAL": round(p_neu * rem, 4),
            "MIXED": round(p_mix, 4),
        }
        # Normalize to sum to 1.0
        s = sum(probs.values()) or 1.0
        probs = {k: round(v / s, 4) for k, v in probs.items()}
        return "MIXED", probs, probs["MIXED"]

    probs = {
        "POSITIVE": round(p_pos, 4),
        "NEGATIVE": round(p_neg, 4),
        "NEUTRAL": round(p_neu, 4),
        "MIXED": 0.0,
    }
    best_label = max(("POSITIVE", "NEGATIVE", "NEUTRAL"), key=lambda k: probs[k])
    return best_label, probs, probs[best_label]


class SentimentEngine:
    """Manages pretrained baseline and hot-swappable custom fine-tuned DistilBERT models."""

    def __init__(self) -> None:
        self.mode = os.getenv("ML_MODE", "live")
        self.baseline_model_id = os.getenv(
            "HF_BASELINE_SENTIMENT_MODEL",
            "lxyuan/distilbert-base-multilingual-cased-sentiments-student",
        )
        self.pos_threshold = float(os.getenv("ML_MIXED_POS_THRESHOLD", "0.30"))
        self.neg_threshold = float(os.getenv("ML_MIXED_NEG_THRESHOLD", "0.30"))

        self._baseline_tokenizer: Any = None
        self._baseline_model: Any = None

        self._custom_tokenizer: Any = None
        self._custom_model: Any = None
        self._custom_temperature: float = 1.0
        self._custom_label_map: dict[int, str] = {}
        self.active_info: dict[str, Any] = {
            "name": "distilbert-baseline",
            "version": "baseline-v1",
            "kind": "BASELINE",
            "base_model": self.baseline_model_id,
        }

    def _ensure_baseline_loaded(self) -> None:
        if self._baseline_model is not None or self.mode == "stub":
            return
        from transformers import AutoModelForSequenceClassification, AutoTokenizer

        self._baseline_tokenizer = AutoTokenizer.from_pretrained(
            self.baseline_model_id, trust_remote_code=False
        )
        self._baseline_model = AutoModelForSequenceClassification.from_pretrained(
            self.baseline_model_id, trust_remote_code=False
        )
        self._baseline_model.eval()

    def load_custom_model(
        self,
        model_dir: str,
        name: str,
        version: str,
        label_map: dict[int, str],
        temperature: float = 1.0,
    ) -> None:
        """Hot-swaps a validated safetensors DistilBERT checkpoint into memory."""
        if self.mode == "stub":
            self._custom_label_map = label_map
            self._custom_temperature = temperature
            self.active_info = {
                "name": name,
                "version": version,
                "kind": "CUSTOM",
                "model_dir": model_dir,
            }
            return

        from transformers import AutoModelForSequenceClassification, AutoTokenizer

        tokenizer = AutoTokenizer.from_pretrained(
            model_dir, local_files_only=True, trust_remote_code=False
        )
        model = AutoModelForSequenceClassification.from_pretrained(
            model_dir,
            local_files_only=True,
            use_safetensors=True,
            trust_remote_code=False,
        )
        model.eval()

        # Atomic swap
        self._custom_tokenizer = tokenizer
        self._custom_model = model
        self._custom_label_map = label_map
        self._custom_temperature = max(0.05, float(temperature))
        self.active_info = {
            "name": name,
            "version": version,
            "kind": "CUSTOM",
            "model_dir": model_dir,
        }

    def activate_baseline(self) -> None:
        self._custom_model = None
        self._custom_tokenizer = None
        self.active_info = {
            "name": "distilbert-baseline",
            "version": "baseline-v1",
            "kind": "BASELINE",
            "base_model": self.baseline_model_id,
        }

    def predict(self, items: list[dict[str, str]]) -> list[dict[str, Any]]:
        if not items:
            return []
        if self.mode == "stub":
            return [self._predict_stub(it) for it in items]
        if self.active_info["kind"] == "CUSTOM" and self._custom_model is not None:
            return self._predict_custom(items)
        return self._predict_baseline(items)

    def _predict_baseline(self, items: list[dict[str, str]]) -> list[dict[str, Any]]:
        import torch

        self._ensure_baseline_loaded()
        texts = [it["text"].strip() for it in items]
        enc = self._baseline_tokenizer(
            texts, padding=True, truncation=True, max_length=256, return_tensors="pt"
        )
        with torch.no_grad():
            logits = self._baseline_model(**enc).logits
            probs = torch.softmax(logits, dim=-1).cpu().tolist()

        id2label = {
            int(k): str(v).upper() for k, v in self._baseline_model.config.id2label.items()
        }
        outputs: list[dict[str, Any]] = []
        for row in probs:
            mapped = {"POSITIVE": 0.0, "NEGATIVE": 0.0, "NEUTRAL": 0.0}
            for idx, val in enumerate(row):
                lbl = id2label.get(idx, "NEUTRAL")
                if "POS" in lbl:
                    mapped["POSITIVE"] += float(val)
                elif "NEG" in lbl:
                    mapped["NEGATIVE"] += float(val)
                else:
                    mapped["NEUTRAL"] += float(val)
            label, dist, conf = apply_mixed_rule(
                mapped["POSITIVE"],
                mapped["NEGATIVE"],
                mapped["NEUTRAL"],
                self.pos_threshold,
                self.neg_threshold,
            )
            outputs.append(
                {
                    "label": label,
                    "probabilities": dist,
                    "confidence": conf,
                    "model_name": self.active_info["name"],
                    "model_version": self.active_info["version"],
                }
            )
        return outputs

    def _predict_custom(self, items: list[dict[str, str]]) -> list[dict[str, Any]]:
        import torch

        seg_a: list[str] = []
        seg_b: list[str] = []
        for it in items:
            a, b = format_sentiment_input(it["text"], it["target_brand"], it["aspect"])
            seg_a.append(a)
            seg_b.append(b)

        enc = self._custom_tokenizer(
            seg_a, seg_b, padding=True, truncation=True, max_length=256, return_tensors="pt"
        )
        with torch.no_grad():
            logits = self._custom_model(**enc).logits / self._custom_temperature
            probs = torch.softmax(logits, dim=-1).cpu().tolist()

        outputs: list[dict[str, Any]] = []
        for row in probs:
            dist = {lbl: 0.0 for lbl in CANONICAL_LABELS}
            for idx, val in enumerate(row):
                lbl = self._custom_label_map.get(idx, "NEUTRAL").upper()
                if lbl in dist:
                    dist[lbl] = round(float(val), 4)
            best_label = max(CANONICAL_LABELS, key=lambda k: dist[k])
            outputs.append(
                {
                    "label": best_label,
                    "probabilities": dist,
                    "confidence": dist[best_label],
                    "model_name": self.active_info["name"],
                    "model_version": self.active_info["version"],
                }
            )
        return outputs

    def _predict_stub(self, item: dict[str, str]) -> dict[str, Any]:
        lower = item["text"].lower()
        pos_hits = sum(
            1 for w in ("great", "excellent", "best", "strong", "intuitive", "reliable", "affordable")
            if w in lower
        )
        neg_hits = sum(
            1 for w in ("expensive", "pricier", "poor", "slow", "limited", "clunky", "complex", "weak")
            if w in lower
        )
        if pos_hits > 0 and neg_hits > 0:
            label, dist, conf = apply_mixed_rule(0.45, 0.45, 0.10, self.pos_threshold, self.neg_threshold)
        elif pos_hits > 0:
            label, dist, conf = apply_mixed_rule(0.82, 0.06, 0.12, self.pos_threshold, self.neg_threshold)
        elif neg_hits > 0:
            label, dist, conf = apply_mixed_rule(0.06, 0.82, 0.12, self.pos_threshold, self.neg_threshold)
        else:
            label, dist, conf = apply_mixed_rule(0.12, 0.10, 0.78, self.pos_threshold, self.neg_threshold)

        # Ensure finite probabilities
        for k, v in dist.items():
            if not math.isfinite(v):
                dist[k] = 0.0
        return {
            "label": label,
            "probabilities": dist,
            "confidence": conf,
            "model_name": self.active_info["name"],
            "model_version": self.active_info["version"],
        }
