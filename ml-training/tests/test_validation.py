"""Unit tests for dataset validation and synthetic-row protection."""

from pathlib import Path

import pandas as pd
import pytest

from src.data_loader import load_dataset
from src.dataset_validation import DatasetValidationError, validate_dataset

SMOKE_CSV = Path(__file__).parent / "fixtures" / "smoke_rows.csv"


def test_validation_rejects_synthetic_rows_by_default() -> None:
    df = load_dataset(SMOKE_CSV)
    with pytest.raises(DatasetValidationError, match="synthetic"):
        validate_dataset(df, allow_synthetic=False, min_rows=12)


def test_validation_passes_smoke_rows_when_allow_synthetic() -> None:
    df = load_dataset(SMOKE_CSV)
    report = validate_dataset(df, allow_synthetic=True, min_rows=12)
    assert report["valid"] is True
    assert report["synthetic_row_count"] == 24


def test_validation_catches_invalid_labels_and_conflicts() -> None:
    df = pd.DataFrame(
        [
            {
                "text": "AcmeCloud is fast",
                "target_brand": "AcmeCloud",
                "aspect": "PERFORMANCE",
                "label": "super_good",
                "response_id": "r1",
                "provider": "openrouter",
                "prompt_id": "p1",
            }
        ]
    )
    with pytest.raises(DatasetValidationError, match="Invalid labels"):
        validate_dataset(df, min_rows=1)
