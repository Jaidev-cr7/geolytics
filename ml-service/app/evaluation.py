"""Independent Gold Set evaluation metrics, calibration, slice errors, and paired bootstrap."""

from __future__ import annotations

from collections import defaultdict
from typing import Any

import numpy as np

from app.sentiment import CANONICAL_LABELS

LABEL2ID: dict[str, int] = {lbl: idx for idx, lbl in enumerate(CANONICAL_LABELS)}
NUM_CLASSES = len(CANONICAL_LABELS)


def _normalize_label(label: str) -> str:
    norm = str(label).strip().upper()
    if norm not in LABEL2ID:
        raise ValueError(f"Unsupported sentiment label: {label!r}; expected one of {CANONICAL_LABELS}")
    return norm


def _macro_f1_from_indices(y_true: np.ndarray, y_pred: np.ndarray) -> float:
    if len(y_true) == 0:
        return 0.0
    cm = np.bincount(y_true * NUM_CLASSES + y_pred, minlength=NUM_CLASSES * NUM_CLASSES).reshape(
        NUM_CLASSES, NUM_CLASSES
    )
    f1_sum = 0.0
    present = 0
    for c in range(NUM_CLASSES):
        tp = int(cm[c, c])
        fp = int(cm[:, c].sum()) - tp
        fn = int(cm[c, :].sum()) - tp
        if tp + fp + fn > 0:
            present += 1
            denom = 2 * tp + fp + fn
            f1_sum += (2.0 * tp / denom) if denom > 0 else 0.0
    return f1_sum / present if present > 0 else 0.0


def bootstrap_accuracy_and_macro_f1_ci(
    y_true: np.ndarray,
    y_pred: np.ndarray,
    *,
    n_bootstrap: int = 1000,
    seed: int = 42,
) -> tuple[dict[str, float], dict[str, float]]:
    """Computes seeded 95% percentile bootstrap CIs for accuracy and Macro-F1."""
    n = len(y_true)
    if n == 0:
        empty = {"lower_95": 0.0, "upper_95": 0.0}
        return empty, empty

    rng = np.random.default_rng(seed)
    acc_scores = np.empty(n_bootstrap, dtype=np.float64)
    f1_scores = np.empty(n_bootstrap, dtype=np.float64)

    for b in range(n_bootstrap):
        idx = rng.integers(0, n, size=n)
        yt = y_true[idx]
        yp = y_pred[idx]
        acc_scores[b] = float(np.mean(yt == yp))
        f1_scores[b] = _macro_f1_from_indices(yt, yp)

    acc_lo, acc_hi = np.percentile(acc_scores, [2.5, 97.5])
    f1_lo, f1_hi = np.percentile(f1_scores, [2.5, 97.5])
    return (
        {"lower_95": round(float(acc_lo), 4), "upper_95": round(float(acc_hi), 4)},
        {"lower_95": round(float(f1_lo), 4), "upper_95": round(float(f1_hi), 4)},
    )


def compute_calibration_metrics(
    probs: np.ndarray,
    y_true: np.ndarray,
    y_pred: np.ndarray,
    confidences: np.ndarray | None = None,
    *,
    n_bins: int = 10,
) -> dict[str, Any]:
    """Computes Expected Calibration Error (ECE, 10 bins), multiclass Brier score, and reliability bins."""
    n = len(y_true)
    if n == 0:
        return {"ece": 0.0, "brier_score": 0.0, "n_bins": n_bins, "bins": []}

    one_hot = np.zeros((n, NUM_CLASSES), dtype=np.float64)
    one_hot[np.arange(n), y_true] = 1.0
    brier_score = float(np.mean(np.sum((probs - one_hot) ** 2, axis=1)))

    if confidences is None:
        conf = np.max(probs, axis=-1)
    else:
        conf = np.clip(confidences.astype(np.float64), 0.0, 1.0)

    correct = (y_pred == y_true).astype(np.float64)
    bin_edges = np.linspace(0.0, 1.0, n_bins + 1)

    ece = 0.0
    bins: list[dict[str, Any]] = []
    for i in range(n_bins):
        lo = float(bin_edges[i])
        hi = float(bin_edges[i + 1])
        if i == 0:
            mask = (conf >= lo) & (conf <= hi)
        else:
            mask = (conf > lo) & (conf <= hi)
        count = int(np.sum(mask))
        if count == 0:
            continue
        avg_conf = float(np.mean(conf[mask]))
        avg_acc = float(np.mean(correct[mask]))
        ece += (count / n) * abs(avg_acc - avg_conf)
        bins.append(
            {
                "bin_low": round(lo, 4),
                "bin_high": round(hi, 4),
                "count": count,
                "avg_confidence": round(avg_conf, 4),
                "avg_accuracy": round(avg_acc, 4),
            }
        )

    return {
        "ece": round(float(ece), 4),
        "brier_score": round(float(brier_score), 4),
        "n_bins": n_bins,
        "bins": bins,
    }


def compute_paired_bootstrap_comparison(
    y_true: np.ndarray,
    y_pred_custom: np.ndarray,
    y_pred_baseline: np.ndarray,
    *,
    n_bootstrap: int = 1000,
    seed: int = 42,
) -> dict[str, Any]:
    """Paired bootstrap test comparing Macro-F1 of custom vs baseline predictions on the same items."""
    n = len(y_true)
    if n == 0:
        return {
            "custom_macro_f1": 0.0,
            "baseline_macro_f1": 0.0,
            "mean_diff": 0.0,
            "ci_diff_lower": 0.0,
            "ci_diff_upper": 0.0,
            "n_paired": 0,
            "n_bootstrap": n_bootstrap,
            "significant_improvement": False,
        }

    custom_f1 = _macro_f1_from_indices(y_true, y_pred_custom)
    baseline_f1 = _macro_f1_from_indices(y_true, y_pred_baseline)

    rng = np.random.default_rng(seed + 1337)
    diffs = np.empty(n_bootstrap, dtype=np.float64)
    for b in range(n_bootstrap):
        idx = rng.integers(0, n, size=n)
        yt = y_true[idx]
        f_c = _macro_f1_from_indices(yt, y_pred_custom[idx])
        f_b = _macro_f1_from_indices(yt, y_pred_baseline[idx])
        diffs[b] = f_c - f_b

    lo, hi = np.percentile(diffs, [2.5, 97.5])
    lo_r = round(float(lo), 4)
    hi_r = round(float(hi), 4)
    return {
        "custom_macro_f1": round(float(custom_f1), 4),
        "baseline_macro_f1": round(float(baseline_f1), 4),
        "mean_diff": round(float(np.mean(diffs)), 4),
        "ci_diff_lower": lo_r,
        "ci_diff_upper": hi_r,
        "n_paired": int(n),
        "n_bootstrap": int(n_bootstrap),
        "significant_improvement": bool(custom_f1 > baseline_f1 and float(lo) > 0.0),
    }


def _compute_slice_errors(
    records: list[dict[str, Any]],
    key_name: str,
    default_key: str,
) -> dict[str, dict[str, Any]]:
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for rec in records:
        k = str(rec.get(key_name) or default_key).strip() or default_key
        grouped[k].append(rec)

    result: dict[str, dict[str, Any]] = {}
    for key in sorted(grouped.keys()):
        rows = grouped[key]
        yt = np.array([LABEL2ID[r["true_label"]] for r in rows], dtype=np.int64)
        yp = np.array([LABEL2ID[r["predicted_label"]] for r in rows], dtype=np.int64)
        correct = int(np.sum(yt == yp))
        count = len(rows)
        result[key] = {
            "count": count,
            "correct": correct,
            "errors": count - correct,
            "accuracy": round(correct / count, 4) if count > 0 else 0.0,
            "macro_f1": round(_macro_f1_from_indices(yt, yp), 4),
        }
    return result


def evaluate_predictions(
    items: list[dict[str, Any]],
    predictions: list[dict[str, Any]],
    *,
    model_info: dict[str, Any],
    baseline_predictions: list[dict[str, Any]] | None = None,
    n_bootstrap: int = 1000,
    seed: int = 42,
) -> dict[str, Any]:
    """Computes complete Gold Set evaluation report from items and model predictions."""
    if len(items) != len(predictions):
        raise ValueError(
            f"Length mismatch: got {len(items)} items and {len(predictions)} predictions"
        )

    n = len(items)
    y_true_list: list[int] = []
    y_pred_list: list[int] = []
    probs_matrix = np.zeros((n, NUM_CLASSES), dtype=np.float64)
    confidences = np.zeros(n, dtype=np.float64)
    pred_records: list[dict[str, Any]] = []

    for i, (item, pred) in enumerate(zip(items, predictions)):
        true_lbl = _normalize_label(item["true_label"])
        pred_lbl = _normalize_label(pred["label"])
        y_true_list.append(LABEL2ID[true_lbl])
        y_pred_list.append(LABEL2ID[pred_lbl])

        raw_probs = pred.get("probabilities") or {}
        row_probs: dict[str, float] = {}
        for c_idx, lbl in enumerate(CANONICAL_LABELS):
            val = float(raw_probs.get(lbl, 0.0))
            if not np.isfinite(val) or val < 0.0:
                val = 0.0
            probs_matrix[i, c_idx] = val
            row_probs[lbl] = round(val, 4)

        row_sum = float(np.sum(probs_matrix[i]))
        if row_sum > 0.0:
            probs_matrix[i] = probs_matrix[i] / row_sum
        else:
            probs_matrix[i, LABEL2ID[pred_lbl]] = 1.0
            row_probs[pred_lbl] = 1.0

        conf = float(pred.get("confidence", probs_matrix[i, LABEL2ID[pred_lbl]]))
        if not np.isfinite(conf):
            conf = float(probs_matrix[i, LABEL2ID[pred_lbl]])
        conf = max(0.0, min(1.0, conf))
        confidences[i] = conf

        brand = item.get("brand") or item.get("target_brand") or "UNKNOWN"
        aspect = str(item.get("aspect") or "GENERAL").strip().upper() or "GENERAL"

        pred_records.append(
            {
                "id": str(item["id"]),
                "true_label": true_lbl,
                "predicted_label": pred_lbl,
                "probabilities": row_probs,
                "confidence": round(conf, 4),
                "correct": true_lbl == pred_lbl,
                "brand": str(brand),
                "aspect": aspect,
                "stratum": item.get("stratum"),
            }
        )

    y_true = np.array(y_true_list, dtype=np.int64)
    y_pred = np.array(y_pred_list, dtype=np.int64)

    accuracy = float(np.mean(y_true == y_pred)) if n > 0 else 0.0
    macro_f1 = _macro_f1_from_indices(y_true, y_pred)
    acc_ci, f1_ci = bootstrap_accuracy_and_macro_f1_ci(
        y_true, y_pred, n_bootstrap=n_bootstrap, seed=seed
    )

    # 4x4 labeled confusion matrix & per-class metrics
    cm_arr = (
        np.bincount(y_true * NUM_CLASSES + y_pred, minlength=NUM_CLASSES * NUM_CLASSES).reshape(
            NUM_CLASSES, NUM_CLASSES
        )
        if n > 0
        else np.zeros((NUM_CLASSES, NUM_CLASSES), dtype=np.int64)
    )

    confusion_matrix: dict[str, dict[str, int]] = {}
    per_class: dict[str, dict[str, Any]] = {}
    for r_idx, true_lbl in enumerate(CANONICAL_LABELS):
        confusion_matrix[true_lbl] = {
            pred_lbl: int(cm_arr[r_idx, c_idx])
            for c_idx, pred_lbl in enumerate(CANONICAL_LABELS)
        }
        tp = int(cm_arr[r_idx, r_idx])
        fp = int(cm_arr[:, r_idx].sum()) - tp
        fn = int(cm_arr[r_idx, :].sum()) - tp
        support = tp + fn
        precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        recall = tp / support if support > 0 else 0.0
        f1 = (2.0 * precision * recall / (precision + recall)) if (precision + recall) > 0 else 0.0
        per_class[true_lbl] = {
            "precision": round(precision, 4),
            "recall": round(recall, 4),
            "f1": round(f1, 4),
            "support": int(support),
        }

    brand_errors = _compute_slice_errors(pred_records, "brand", "UNKNOWN")
    aspect_errors = _compute_slice_errors(pred_records, "aspect", "GENERAL")
    calibration = compute_calibration_metrics(
        probs_matrix, y_true, y_pred, confidences, n_bins=10
    )

    paired_comparison: dict[str, Any] | None = None
    if baseline_predictions:
        base_by_id: dict[str, str] = {}
        for bp in baseline_predictions:
            bp_id = str(bp["id"])
            bp_lbl = bp.get("predicted_label") or bp.get("label")
            if bp_lbl is not None:
                base_by_id[bp_id] = _normalize_label(str(bp_lbl))

        paired_true: list[int] = []
        paired_custom: list[int] = []
        paired_base: list[int] = []
        for rec in pred_records:
            b_lbl = base_by_id.get(rec["id"])
            if b_lbl is not None:
                paired_true.append(LABEL2ID[rec["true_label"]])
                paired_custom.append(LABEL2ID[rec["predicted_label"]])
                paired_base.append(LABEL2ID[b_lbl])

        if paired_true:
            paired_comparison = compute_paired_bootstrap_comparison(
                np.array(paired_true, dtype=np.int64),
                np.array(paired_custom, dtype=np.int64),
                np.array(paired_base, dtype=np.int64),
                n_bootstrap=n_bootstrap,
                seed=seed,
            )

    return {
        "model": {
            "name": str(model_info.get("name", "unknown")),
            "version": str(model_info.get("version", "unknown")),
            "kind": str(model_info.get("kind", "UNKNOWN")),
        },
        "n_items": n,
        "accuracy": round(accuracy, 4),
        "accuracy_ci_95": acc_ci,
        "macro_f1": round(macro_f1, 4),
        "macro_f1_ci_95": f1_ci,
        "per_class": per_class,
        "confusion_matrix": confusion_matrix,
        "brand_errors": brand_errors,
        "aspect_errors": aspect_errors,
        "calibration": calibration,
        "paired_baseline_comparison": paired_comparison,
        "predictions": pred_records,
    }
