"""Confidence calibration (temperature scaling, ECE, reliability diagram)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from scipy.optimize import minimize_scalar


def softmax_np(logits: np.ndarray, temperature: float = 1.0) -> np.ndarray:
    scaled = logits / max(0.05, float(temperature))
    shifted = scaled - np.max(scaled, axis=-1, keepdims=True)
    exps = np.exp(shifted)
    return exps / np.sum(exps, axis=-1, keepdims=True)


def expected_calibration_error(
    probs: np.ndarray, y_true: np.ndarray, n_bins: int = 15
) -> tuple[float, list[dict[str, float]]]:
    """Computes Expected Calibration Error (ECE) and per-bin stats."""
    confidences = np.max(probs, axis=-1)
    preds = np.argmax(probs, axis=-1)
    correct = (preds == y_true).astype(np.float64)

    bins = np.linspace(0.0, 1.0, n_bins + 1)
    ece = 0.0
    bin_stats: list[dict[str, float]] = []
    n = len(y_true) or 1

    for i in range(n_bins):
        lo, hi = bins[i], bins[i + 1]
        mask = (confidences > lo) & (confidences <= hi) if i > 0 else (confidences >= lo) & (confidences <= hi)
        count = int(np.sum(mask))
        if count == 0:
            continue
        avg_conf = float(np.mean(confidences[mask]))
        avg_acc = float(np.mean(correct[mask]))
        ece += (count / n) * abs(avg_acc - avg_conf)
        bin_stats.append(
            {
                "bin_low": round(float(lo), 4),
                "bin_high": round(float(hi), 4),
                "count": count,
                "avg_confidence": round(avg_conf, 4),
                "avg_accuracy": round(avg_acc, 4),
            }
        )

    return round(float(ece), 4), bin_stats


def fit_temperature(val_logits: np.ndarray, val_labels: np.ndarray) -> float:
    """Finds optimal scalar temperature T > 0 minimizing NLL on validation logits."""
    def nll(t: float) -> float:
        probs = softmax_np(val_logits, temperature=t)
        p_true = np.clip(probs[np.arange(len(val_labels)), val_labels], 1e-12, 1.0)
        return float(-np.mean(np.log(p_true)))

    res = minimize_scalar(nll, bounds=(0.1, 10.0), method="bounded")
    return round(float(res.x), 4)


def save_reliability_diagram(
    before_stats: list[dict[str, float]],
    after_stats: list[dict[str, float]],
    ece_before: float,
    ece_after: float,
    output_path: Path,
) -> None:
    fig, ax = plt.subplots(figsize=(6, 5))
    ax.plot([0, 1], [0, 1], "k--", label="Perfect calibration")
    if before_stats:
        ax.plot(
            [b["avg_confidence"] for b in before_stats],
            [b["avg_accuracy"] for b in before_stats],
            marker="o",
            label=f"Before T-scaling (ECE={ece_before:.3f})",
        )
    if after_stats:
        ax.plot(
            [b["avg_confidence"] for b in after_stats],
            [b["avg_accuracy"] for b in after_stats],
            marker="s",
            label=f"After T-scaling (ECE={ece_after:.3f})",
        )
    ax.set_xlabel("Confidence")
    ax.set_ylabel("Accuracy")
    ax.set_title("Reliability Diagram (Test Split)")
    ax.legend()
    ax.grid(True, alpha=0.3)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    fig.tight_layout()
    fig.savefig(output_path, dpi=150)
    plt.close(fig)


def run_calibration(
    val_logits: np.ndarray,
    val_labels: np.ndarray,
    test_logits: np.ndarray,
    test_labels: np.ndarray,
    diagram_path: Path,
) -> dict[str, Any]:
    temp = fit_temperature(val_logits, val_labels)
    probs_before = softmax_np(test_logits, temperature=1.0)
    probs_after = softmax_np(test_logits, temperature=temp)
    ece_before, stats_before = expected_calibration_error(probs_before, test_labels)
    ece_after, stats_after = expected_calibration_error(probs_after, test_labels)
    save_reliability_diagram(stats_before, stats_after, ece_before, ece_after, diagram_path)
    return {
        "temperature": temp,
        "ece_before": ece_before,
        "ece_after": ece_after,
    }
