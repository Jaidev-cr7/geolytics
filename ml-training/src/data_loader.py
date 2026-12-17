"""Dataset loader for CSV and Excel annotation files."""

from __future__ import annotations

from pathlib import Path

import pandas as pd

REQUIRED_COLUMNS = [
    "text",
    "target_brand",
    "aspect",
    "label",
    "response_id",
    "provider",
    "prompt_id",
]


def load_dataset(paths: str | Path | list[str | Path]) -> pd.DataFrame:
    """Loads one or more CSV/XLSX files, normalizes columns, and drops `skip` rows."""
    path_list = [Path(paths)] if isinstance(paths, (str, Path)) else [Path(p) for p in paths]
    frames: list[pd.DataFrame] = []
    for p in path_list:
        if not p.exists():
            raise FileNotFoundError(f"Dataset file not found: {p}")
        if p.suffix.lower() in {".xlsx", ".xls"}:
            df = pd.read_excel(p)
        else:
            df = pd.read_csv(p)
        df.columns = [str(c).strip().lower() for c in df.columns]
        frames.append(df)

    combined = pd.concat(frames, ignore_index=True)
    for col in ("text", "target_brand", "aspect", "label", "response_id", "provider", "prompt_id"):
        if col in combined.columns:
            combined[col] = combined[col].fillna("").astype(str).str.strip()

    if "label" in combined.columns:
        combined["label"] = combined["label"].str.lower()
        combined = combined[combined["label"] != "skip"].reset_index(drop=True)

    if "aspect" in combined.columns:
        combined["aspect"] = combined["aspect"].str.upper().replace("", "GENERAL")

    return combined
