"""Training configuration loader and validator."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml


@dataclass
class TrainingConfig:
    model_name: str = "geolytics-aspect-sentiment"
    model_version: str = "v1.0.0"
    base_model: str = "distilbert-base-uncased"
    baseline_model: str = "lxyuan/distilbert-base-multilingual-cased-sentiments-student"
    input_format_version: int = 1
    max_length: int = 256
    learning_rate: float = 3e-5
    num_epochs: int = 5
    train_batch_size: int = 16
    eval_batch_size: int = 32
    weight_decay: float = 0.01
    warmup_ratio: float = 0.1
    early_stopping_patience: int = 2
    class_weighting: bool = True
    group_by: str = "response_id"
    train_ratio: float = 0.70
    val_ratio: float = 0.15
    test_ratio: float = 0.15
    seed: int = 42
    calibrate_temperature: bool = True
    mixed_pos_threshold: float = 0.30
    mixed_neg_threshold: float = 0.30
    output_dir: str = "outputs"

    def to_dict(self) -> dict[str, Any]:
        return self.__dict__.copy()


def load_config(path: str | Path, overrides: dict[str, Any] | None = None) -> TrainingConfig:
    raw = yaml.safe_load(Path(path).read_text(encoding="utf-8")) or {}
    if overrides:
        raw.update({k: v for k, v in overrides.items() if v is not None})
    cfg = TrainingConfig(**{k: v for k, v in raw.items() if hasattr(TrainingConfig, k)})
    ratio_sum = cfg.train_ratio + cfg.val_ratio + cfg.test_ratio
    if abs(ratio_sum - 1.0) > 1e-3:
        raise ValueError(f"Split ratios must sum to 1.0 (got {ratio_sum})")
    return cfg
