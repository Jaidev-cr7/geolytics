"""Unit tests for canonical preprocessing and leakage-free grouped splitting."""

from pathlib import Path

from src.data_loader import load_dataset
from src.preprocessing import (
    format_sentiment_input,
    grouped_train_val_test_split,
    prepare_dataframe,
)

SMOKE_CSV = Path(__file__).parent / "fixtures" / "smoke_rows.csv"


def test_canonical_input_formatting_matches_contract() -> None:
    seg_a, seg_b = format_sentiment_input(
        "AcmeCloud pricing is expensive compared to RivalPM.",
        "AcmeCloud",
        "pricing",
    )
    assert seg_a == "AcmeCloud | PRICING"
    assert seg_b == "<t>AcmeCloud</t> pricing is expensive compared to RivalPM."


def test_grouped_split_has_zero_response_id_leakage() -> None:
    df = prepare_dataframe(load_dataset(SMOKE_CSV))
    train_df, val_df, test_df = grouped_train_val_test_split(df, group_col="response_id", seed=42)
    assert len(train_df) > 0 and len(val_df) > 0 and len(test_df) > 0
    g_tr = set(train_df["response_id"])
    g_va = set(val_df["response_id"])
    g_te = set(test_df["response_id"])
    assert g_tr.isdisjoint(g_va)
    assert g_tr.isdisjoint(g_te)
    assert g_va.isdisjoint(g_te)
