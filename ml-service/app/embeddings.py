"""Sentence embeddings (all-MiniLM-L6-v2), intent classification, and topic clustering."""

from __future__ import annotations

import os
import re
from typing import Any

import numpy as np


class EmbeddingEngine:
    """Computes 384-d L2-normalized prompt embeddings using all-MiniLM-L6-v2."""

    def __init__(self) -> None:
        self.mode = os.getenv("ML_MODE", "live")
        self.model_name = os.getenv("HF_EMBEDDING_MODEL", "sentence-transformers/all-MiniLM-L6-v2")
        self._model: Any = None

    def _ensure_loaded(self) -> None:
        if self._model is not None or self.mode == "stub":
            return
        from sentence_transformers import SentenceTransformer

        self._model = SentenceTransformer(self.model_name, device="cpu")

    def encode(self, texts: list[str]) -> list[list[float]]:
        if not texts:
            return []
        if self.mode == "stub":
            return [self._stub_vector(t) for t in texts]
        self._ensure_loaded()
        vecs = self._model.encode(texts, normalize_embeddings=True, show_progress_bar=False)
        return [v.astype(float).tolist() for v in vecs]

    @staticmethod
    def _stub_vector(text: str) -> list[float]:
        vec = np.zeros(384, dtype=np.float64)
        lower = text.lower()
        for idx, ch in enumerate(lower):
            vec[(ord(ch) * 31 + idx * 7) % 384] += 1.0
        norm = float(np.linalg.norm(vec)) or 1.0
        return (vec / norm).tolist()


def classify_intent(text: str) -> dict[str, Any]:
    """Keyword-first intent classifier with deterministic confidence."""
    lower = text.lower()
    if re.search(r"\b(vs\.?|versus|compare|comparison|alternative|alternatives)\b", lower):
        return {"intent": "COMPARISON", "confidence": 0.86}
    if re.search(r"\b(best|top|recommended|review|reviews|leading)\b", lower):
        return {"intent": "COMMERCIAL_INVESTIGATION", "confidence": 0.83}
    if re.search(r"\b(buy|price|pricing|discount|coupon|subscribe|demo|trial)\b", lower):
        return {"intent": "TRANSACTIONAL", "confidence": 0.81}
    if re.search(r"\b(near me|local|in my city)\b", lower):
        return {"intent": "LOCAL", "confidence": 0.78}
    if re.search(r"\b(login|official site|homepage|support page)\b", lower):
        return {"intent": "NAVIGATIONAL", "confidence": 0.80}
    return {"intent": "INFORMATIONAL", "confidence": 0.72}


def cluster_prompts(
    prompt_ids: list[str],
    texts: list[str],
    embeddings: list[list[float]],
    min_prompts: int = 20,
) -> dict[str, Any]:
    """Clusters prompts via HDBSCAN with agglomerative fallback.

    Returns insufficient_data=True when fewer than `min_prompts` prompts exist.
    """
    n = len(prompt_ids)
    if n < min_prompts:
        return {
            "insufficient_data": True,
            "min_required": min_prompts,
            "n_prompts": n,
            "algorithm": None,
            "clusters": [],
            "noise_prompt_ids": prompt_ids,
        }

    mat = np.asarray(embeddings, dtype=np.float64)
    min_cluster_size = max(3, round(0.05 * n))

    algorithm = "hdbscan"
    labels: np.ndarray
    try:
        import hdbscan

        clusterer = hdbscan.HDBSCAN(
            min_cluster_size=min_cluster_size,
            min_samples=2,
            metric="euclidean",
            cluster_selection_method="eom",
        )
        labels = clusterer.fit_predict(mat)
    except Exception:
        labels = np.full(n, -1, dtype=int)

    unique_clusters = [c for c in set(labels.tolist()) if c >= 0]
    noise_ratio = float(np.mean(labels == -1))

    if len(unique_clusters) < 2 or noise_ratio > 0.5:
        from sklearn.cluster import AgglomerativeClustering

        algorithm = "agglomerative_fallback"
        agg = AgglomerativeClustering(
            n_clusters=None,
            metric="cosine",
            linkage="average",
            distance_threshold=0.55,
        )
        labels = agg.fit_predict(mat)

    from sklearn.feature_extraction.text import TfidfVectorizer

    clusters_map: dict[int, list[int]] = {}
    noise_ids: list[str] = []
    for idx, lbl in enumerate(labels.tolist()):
        if lbl < 0:
            noise_ids.append(prompt_ids[idx])
        else:
            clusters_map.setdefault(lbl, []).append(idx)

    clusters_out: list[dict[str, Any]] = []
    for cid, indices in sorted(clusters_map.items()):
        cluster_texts = [texts[i] for i in indices]
        keywords: list[str] = []
        try:
            vec = TfidfVectorizer(stop_words="english", ngram_range=(1, 2), max_features=10)
            tfidf = vec.fit_transform(cluster_texts)
            scores = np.asarray(tfidf.sum(axis=0)).ravel()
            terms = vec.get_feature_names_out()
            top_idx = np.argsort(scores)[::-1][:3]
            keywords = [str(terms[i]) for i in top_idx]
        except ValueError:
            keywords = ["general"]
        clusters_out.append(
            {
                "cluster_id": int(cid),
                "suggested_name": " / ".join(keywords) if keywords else f"Topic {cid + 1}",
                "keywords": keywords,
                "prompt_ids": [prompt_ids[i] for i in indices],
            }
        )

    return {
        "insufficient_data": False,
        "n_prompts": n,
        "algorithm": algorithm,
        "noise_ratio": round(len(noise_ids) / n, 4),
        "clusters": clusters_out,
        "noise_prompt_ids": noise_ids,
    }
