"""Dataset schema, label, duplicate, leakage, and synthetic-row validator."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pandas as pd
from sklearn.metrics import cohen_kappa_score

from src.data_loader import REQUIRED_COLUMNS

ALLOWED_LABELS = ("positive", "negative", "neutral", "mixed")
ALLOWED_ASPECTS = (
    "PRICING",
    "QUALITY",
    "FEATURES",
    "EASE_OF_USE",
    "SUPPORT",
    "RELIABILITY",
    "PERFORMANCE",
    "SECURITY_PRIVACY",
    "INTEGRATIONS",
    "GENERAL",
)


class DatasetValidationError(ValueError):
    """Raised when blocking dataset validation errors are detected."""


def validate_dataset(
    df: pd.DataFrame,
    *,
    allow_synthetic: bool = False,
    min_rows: int = 20,
    report_path: Path | None = None,
) -> dict[str, Any]:
    """Validates a labelled sentiment dataset and writes a JSON report if requested."""
    errors: list[str] = []
    warnings: list[str] = []

    missing_cols = [c for c in REQUIRED_COLUMNS if c not in df.columns]
    if missing_cols:
        errors.append(f"Missing required columns: {missing_cols}")

    if len(df) < min_rows:
        errors.append(f"Dataset has only {len(df)} rows (minimum required: {min_rows})")

    # Synthetic row guard (D11): refuse non-smoke training on synthetic rows
    synthetic_count = 0
    if "is_synthetic" in df.columns:
        synth_mask = df["is_synthetic"].astype(str).str.lower().isin({"true", "1", "yes"})
        synthetic_count = int(synth_mask.sum())
        if synthetic_count > 0 and not allow_synthetic:
            errors.append(
                f"Detected {synthetic_count} synthetic rows (is_synthetic=true). "
                "Synthetic examples cannot be used for production model training."
            )

    if not missing_cols:
        empty_text = int((df["text"].str.len() == 0).sum())
        if empty_text > 0:
            errors.append(f"{empty_text} row(s) have empty text")

        empty_brand = int((df["target_brand"].str.len() == 0).sum())
        if empty_brand > 0:
            errors.append(f"{empty_brand} row(s) have empty target_brand")

        bad_labels = sorted(set(df["label"]) - set(ALLOWED_LABELS))
        if bad_labels:
            errors.append(f"Invalid labels found: {bad_labels} (allowed: {ALLOWED_LABELS})")

        bad_aspects = sorted(set(df["aspect"]) - set(ALLOWED_ASPECTS))
        if bad_aspects:
            warnings.append(f"Non-standard aspects found: {bad_aspects}")

        # Exact duplicate & label conflict detection
        key_cols = ["text", "target_brand", "aspect"]
        dup_groups = df.groupby(key_cols)["label"].nunique()
        conflicts = int((dup_groups > 1).sum())
        if conflicts > 0:
            errors.append(f"{conflicts} identical (text, target_brand, aspect) group(s) have conflicting labels")

        exact_dups = int(df.duplicated(subset=key_cols).sum())
        if exact_dups > 0:
            warnings.append(f"{exact_dups} exact duplicate (text, target_brand, aspect) row(s) found")

        class_counts = df["label"].value_counts().to_dict()
        for lbl in ALLOWED_LABELS:
            cnt = int(class_counts.get(lbl, 0))
            if cnt == 0:
                errors.append(f"Class '{lbl}' has 0 examples")
            elif cnt < 10:
                warnings.append(
                    f"Class '{lbl}' has only {cnt} examples; per-class metrics will have wide confidence intervals"
                )

        group_count = int(df["response_id"].nunique())
        if group_count < 6:
            warnings.append(f"Only {group_count} distinct response_id groups; grouped split may be coarse")
    else:
        class_counts = {}
        group_count = 0

    kappa: float | None = None
    if "annotator_2_label" in df.columns and "label" in df.columns:
        sub = df[df["annotator_2_label"].fillna("").astype(str).str.strip() != ""]
        if len(sub) >= 10:
            kappa = round(
                float(
                    cohen_kappa_score(
                        sub["label"].str.lower(),
                        sub["annotator_2_label"].astype(str).str.strip().str.lower(),
                    )
                ),
                4,
            )

    report = {
        "valid": len(errors) == 0,
        "row_count": int(len(df)),
        "distinct_response_groups": group_count,
        "synthetic_row_count": synthetic_count,
        "class_counts": {k: int(v) for k, v in class_counts.items()},
        "inter_annotator_kappa": kappa,
        "errors": errors,
        "warnings": warnings,
    }

    if report_path is not None:
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")

    if errors:
        raise DatasetValidationError("; ".join(errors))

    return report
