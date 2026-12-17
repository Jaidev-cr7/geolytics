"""Canonical input formatting (input_format_version=1) and leakage-free grouped splits."""

from __future__ import annotations

import re
from typing import Any

import numpy as np
import pandas as pd
from sklearn.model_selection import StratifiedGroupKFold

LABEL2ID = {"positive": 0, "negative": 1, "neutral": 2, "mixed": 3}
ID2LABEL = {v: k.upper() for k, v in LABEL2ID.items()}
INPUT_FORMAT_VERSION = 1


def format_sentiment_input(text: str, target_brand: str, aspect: str) -> tuple[str, str]:
    """Canonical input_format_version=1 encoder (identical to ml-service/app/sentiment.py)."""
    brand_clean = target_brand.strip()
    aspect_clean = aspect.strip().upper() or "GENERAL"
    segment_a = f"{brand_clean} | {aspect_clean}"
    if brand_clean:
        pattern = re.compile(rf"(?<!\w)({re.escape(brand_clean)})(?!\w)", re.IGNORECASE)
        segment_b = pattern.sub(r"<t>\1</t>", text.strip(), count=1)
    else:
        segment_b = text.strip()
    return segment_a, segment_b


def prepare_dataframe(df: pd.DataFrame) -> pd.DataFrame:
    """Adds canonical segment_a, segment_b, and numeric label_id columns."""
    out = df.copy()
    pairs = [
        format_sentiment_input(row["text"], row["target_brand"], row["aspect"])
        for _, row in out.iterrows()
    ]
    out["segment_a"] = [p[0] for p in pairs]
    out["segment_b"] = [p[1] for p in pairs]
    out["label_id"] = out["label"].str.lower().map(LABEL2ID).astype(int)
    return out


def grouped_train_val_test_split(
    df: pd.DataFrame,
    *,
    group_col: str = "response_id",
    seed: int = 42,
) -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """Creates leakage-resistant grouped train/val/test splits (~70/15/15).

    Guarantees no `group_col` (default `response_id`) appears in more than one split.
    """
    n_groups = int(df[group_col].nunique())
    if n_groups < 3:
        raise ValueError(f"Need at least 3 distinct '{group_col}' groups to split (got {n_groups})")

    y = df["label_id"].to_numpy()
    groups = df[group_col].astype(str).to_numpy()

    # First split off ~15% test using StratifiedGroupKFold (n_splits=min(6, n_groups))
    n_splits_test = min(6, n_groups)
    sgkf_test = StratifiedGroupKFold(n_splits=n_splits_test, shuffle=True, random_state=seed)
    train_val_idx, test_idx = next(sgkf_test.split(df, y, groups))

    train_val_df = df.iloc[train_val_idx].reset_index(drop=True)
    test_df = df.iloc[test_idx].reset_index(drop=True)

    # Split remaining ~85% into train (~70%) and val (~15%)
    n_groups_tv = int(train_val_df[group_col].nunique())
    n_splits_val = min(5, max(2, n_groups_tv))
    sgkf_val = StratifiedGroupKFold(n_splits=n_splits_val, shuffle=True, random_state=seed + 1)
    tr_idx, val_idx = next(
        sgkf_val.split(
            train_val_df,
            train_val_df["label_id"].to_numpy(),
            train_val_df[group_col].astype(str).to_numpy(),
        )
    )

    train_df = train_val_df.iloc[tr_idx].reset_index(drop=True)
    val_df = train_val_df.iloc[val_idx].reset_index(drop=True)

    # Hard assertion against group leakage
    g_tr = set(train_df[group_col].astype(str))
    g_va = set(val_df[group_col].astype(str))
    g_te = set(test_df[group_col].astype(str))
    assert g_tr.isdisjoint(g_va), "Group leakage between train and val"
    assert g_tr.isdisjoint(g_te), "Group leakage between train and test"
    assert g_va.isdisjoint(g_te), "Group leakage between val and test"

    return train_df, val_df, test_df


def compute_class_weights(label_ids: np.ndarray, num_classes: int = 4) -> list[float]:
    """Inverse-frequency class weights normalized to mean 1.0."""
    counts = np.bincount(label_ids, minlength=num_classes).astype(np.float64)
    counts = np.maximum(counts, 1.0)
    inv = len(label_ids) / (num_classes * counts)
    inv = inv / np.mean(inv)
    return [round(float(x), 4) for x in inv]


def split_summary(
    train_df: pd.DataFrame, val_df: pd.DataFrame, test_df: pd.DataFrame
) -> dict[str, Any]:
    return {
        "train_rows": int(len(train_df)),
        "val_rows": int(len(val_df)),
        "test_rows": int(len(test_df)),
        "train_classes": train_df["label"].value_counts().to_dict(),
        "val_classes": val_df["label"].value_counts().to_dict(),
        "test_classes": test_df["label"].value_counts().to_dict(),
    }
