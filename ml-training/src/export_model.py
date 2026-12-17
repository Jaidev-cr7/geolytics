"""Exports safetensors model, metadata, metrics, checksums, and downloadable ZIP."""

from __future__ import annotations

import json
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from src.preprocessing import ID2LABEL, INPUT_FORMAT_VERSION, LABEL2ID
from src.utils import sha256_file


def export_model_artifact(
    *,
    model: Any,
    tokenizer: Any,
    export_dir: Path,
    model_name: str,
    model_version: str,
    base_model: str,
    dataset_sha256: str,
    split_info: dict[str, Any],
    hyperparams: dict[str, Any],
    metrics: dict[str, Any],
    baseline_metrics: dict[str, Any] | None,
    baseline_comparison: dict[str, Any] | None,
    calibration: dict[str, Any],
    validation_report: dict[str, Any],
    is_smoke_artifact: bool = False,
) -> Path:
    """Writes all required artifact files in safetensors format and packages a ZIP."""
    export_dir.mkdir(parents=True, exist_ok=True)
    model_dir = export_dir / "model"
    model_dir.mkdir(parents=True, exist_ok=True)

    # Save strictly as safetensors (never pickle .bin)
    model.save_pretrained(model_dir, safe_serialization=True)
    tokenizer.save_pretrained(model_dir)

    label_map = {
        "id2label": {str(k): v for k, v in ID2LABEL.items()},
        "label2id": {k.upper(): v for k, v in LABEL2ID.items()},
    }
    (export_dir / "label_map.json").write_text(json.dumps(label_map, indent=2), encoding="utf-8")
    (export_dir / "metrics.json").write_text(json.dumps(metrics, indent=2), encoding="utf-8")
    (export_dir / "calibration.json").write_text(json.dumps(calibration, indent=2), encoding="utf-8")
    (export_dir / "validation_report.json").write_text(
        json.dumps(validation_report, indent=2), encoding="utf-8"
    )
    if baseline_metrics is not None:
        (export_dir / "baseline_metrics.json").write_text(
            json.dumps(baseline_metrics, indent=2), encoding="utf-8"
        )

    metadata = {
        "model_name": model_name,
        "model_version": model_version,
        "base_model": base_model,
        "input_format_version": INPUT_FORMAT_VERSION,
        "dataset_sha256": dataset_sha256,
        "split_summary": split_info,
        "hyperparameters": hyperparams,
        "calibration_temperature": calibration.get("temperature", 1.0),
        "baseline_comparison": baseline_comparison,
        "is_smoke_artifact": is_smoke_artifact,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    (export_dir / "metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")

    # Compute SHA-256 checksums for every file except checksums.txt itself
    checksum_lines: list[str] = []
    for file_path in sorted(export_dir.rglob("*")):
        if not file_path.is_file() or file_path.name == "checksums.txt":
            continue
        rel = file_path.relative_to(export_dir).as_posix()
        checksum_lines.append(f"{sha256_file(file_path)}  {rel}")
    (export_dir / "checksums.txt").write_text("\n".join(checksum_lines) + "\n", encoding="utf-8")

    zip_path = export_dir.parent / f"geolytics_sentiment_model_{model_version}.zip"
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_path in sorted(export_dir.rglob("*")):
            if file_path.is_file():
                zf.write(file_path, arcname=file_path.relative_to(export_dir).as_posix())

    return zip_path
