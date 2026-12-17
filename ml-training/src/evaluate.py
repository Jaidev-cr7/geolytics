"""Evaluation metrics, bootstrap CIs, confusion matrices, and baseline comparison."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from sklearn.metrics import (
    accuracy_score,
    classification_report,
    confusion_matrix,
    f1_score,
    precision_recall_fscore_support,
)

from src.preprocessing import ID2LABEL

LABEL_NAMES = [ID2LABEL[i] for i in range(4)]


def bootstrap_macro_f1_ci(
    y_true: np.ndarray, y_pred: np.ndarray, n_boot: int = 1000, seed: int = 42
) -> dict[str, float]:
    rng = np.random.default_rng(seed)
    n = len(y_true)
    scores: list[float] = []
    for _ in range(n_boot):
        idx = rng.integers(0, n, size=n)
        scores.append(float(f1_score(y_true[idx], y_pred[idx], average="macro", zero_division=0)))
    lo, hi = np.percentile(scores, [2.5, 97.5])
    return {"lower_95": round(float(lo), 4), "upper_95": round(float(hi), 4)}


def paired_bootstrap_diff(
    y_true: np.ndarray,
    y_pred_custom: np.ndarray,
    y_pred_baseline: np.ndarray,
    n_boot: int = 1000,
    seed: int = 42,
) -> dict[str, float]:
    rng = np.random.default_rng(seed)
    n = len(y_true)
    diffs: list[float] = []
    for _ in range(n_boot):
        idx = rng.integers(0, n, size=n)
        f_c = float(f1_score(y_true[idx], y_pred_custom[idx], average="macro", zero_division=0))
        f_b = float(f1_score(y_true[idx], y_pred_baseline[idx], average="macro", zero_division=0))
        diffs.append(f_c - f_b)
    lo, hi = np.percentile(diffs, [2.5, 97.5])
    return {
        "mean_diff": round(float(np.mean(diffs)), 4),
        "ci_diff_lower": round(float(lo), 4),
        "ci_diff_upper": round(float(hi), 4),
    }


def save_confusion_matrix(
    y_true: np.ndarray, y_pred: np.ndarray, title: str, output_path: Path
) -> list[list[int]]:
    cm = confusion_matrix(y_true, y_pred, labels=[0, 1, 2, 3])
    fig, ax = plt.subplots(figsize=(6, 5))
    im = ax.imshow(cm, cmap="Blues")
    fig.colorbar(im, ax=ax)
    ax.set_xticks(range(4))
    ax.set_yticks(range(4))
    ax.set_xticklabels(LABEL_NAMES, rotation=30, ha="right")
    ax.set_yticklabels(LABEL_NAMES)
    ax.set_xlabel("Predicted")
    ax.set_ylabel("True")
    ax.set_title(title)
    for i in range(4):
        for j in range(4):
            ax.text(j, i, str(cm[i, j]), ha="center", va="center", color="black")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    fig.tight_layout()
    fig.savefig(output_path, dpi=150)
    plt.close(fig)
    return cm.tolist()


def evaluate_predictions(
    y_true: np.ndarray,
    y_pred: np.ndarray,
    *,
    cm_path: Path,
    report_path: Path | None = None,
    title: str = "Confusion Matrix",
    seed: int = 42,
) -> dict[str, Any]:
    acc = float(accuracy_score(y_true, y_pred))
    macro_f1 = float(f1_score(y_true, y_pred, average="macro", zero_division=0))
    prec, rec, f1s, support = precision_recall_fscore_support(
        y_true, y_pred, labels=[0, 1, 2, 3], zero_division=0
    )
    per_class = {
        LABEL_NAMES[i]: {
            "precision": round(float(prec[i]), 4),
            "recall": round(float(rec[i]), 4),
            "f1": round(float(f1s[i]), 4),
            "support": int(support[i]),
        }
        for i in range(4)
    }

    cm = save_confusion_matrix(y_true, y_pred, title, cm_path)
    ci = bootstrap_macro_f1_ci(y_true, y_pred, seed=seed)

    if report_path is not None:
        rep_txt = classification_report(
            y_true, y_pred, labels=[0, 1, 2, 3], target_names=LABEL_NAMES, zero_division=0
        )
        report_path.write_text(rep_txt, encoding="utf-8")

    return {
        "n_test": int(len(y_true)),
        "accuracy": round(acc, 4),
        "macro_f1": round(macro_f1, 4),
        "macro_f1_ci_95": ci,
        "per_class": per_class,
        "confusion_matrix": cm,
    }


def save_error_analysis(
    test_df: pd.DataFrame, y_pred: np.ndarray, probs: np.ndarray, output_path: Path
) -> None:
    out = test_df[["text", "target_brand", "aspect", "label", "response_id"]].copy()
    out["predicted_label"] = [LABEL_NAMES[int(i)].lower() for i in y_pred]
    out["confidence"] = [round(float(np.max(row)), 4) for row in probs]
    out["correct"] = out["label"].str.lower() == out["predicted_label"]
    out.to_csv(output_path, index=False)
