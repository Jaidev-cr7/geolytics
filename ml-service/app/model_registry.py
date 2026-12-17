"""Safe model artifact import, checksum/safetensors verification, and staging registry."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import tempfile
import zipfile
from pathlib import Path
from typing import Any

from app.sentiment import CANONICAL_LABELS, INPUT_FORMAT_VERSION, SentimentEngine

ALLOWED_ARCHITECTURES = {"DistilBertForSequenceClassification"}
REQUIRED_ARTIFACT_FILES = (
    "label_map.json",
    "metadata.json",
    "metrics.json",
    "checksums.txt",
    "model/config.json",
    "model/model.safetensors",
)

CANARY_INPUTS = [
    {"text": "AcmeCloud has excellent reporting and fast support.", "target_brand": "AcmeCloud", "aspect": "FEATURES"},
    {"text": "AcmeCloud pricing is way too expensive for small teams.", "target_brand": "AcmeCloud", "aspect": "PRICING"},
    {"text": "AcmeCloud is a cloud software company founded in 2020.", "target_brand": "AcmeCloud", "aspect": "GENERAL"},
    {"text": "AcmeCloud is great for analytics, though pricing is steep.", "target_brand": "AcmeCloud", "aspect": "PRICING"},
    {"text": "RivalPM offers intuitive workflows and reliable uptime.", "target_brand": "RivalPM", "aspect": "EASE_OF_USE"},
    {"text": "RivalPM lacks key enterprise security certifications.", "target_brand": "RivalPM", "aspect": "SECURITY_PRIVACY"},
    {"text": "Users compare AcmeCloud and RivalPM for remote teams.", "target_brand": "RivalPM", "aspect": "GENERAL"},
    {"text": "Support is responsive but the UI feels clunky.", "target_brand": "AcmeCloud", "aspect": "SUPPORT"},
]


class ModelImportError(ValueError):
    """Raised when an imported model artifact fails security or contract validation."""


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def safe_extract_zip(zip_path: Path, dest_dir: Path) -> None:
    """Extracts a ZIP archive while blocking ZipSlip / path-traversal entries."""
    dest_resolved = dest_dir.resolve()
    with zipfile.ZipFile(zip_path, "r") as zf:
        for member in zf.infolist():
            member_path = (dest_dir / member.filename).resolve()
            if not str(member_path).startswith(str(dest_resolved) + os.sep) and member_path != dest_resolved:
                raise ModelImportError(f"Unsafe path traversal entry in ZIP: {member.filename}")
            if member.filename.endswith(".bin") or member.filename.endswith(".pt") or member.filename.endswith(".pkl"):
                raise ModelImportError(
                    f"Pickle weight file '{member.filename}' is forbidden; export safetensors only"
                )
        zf.extractall(dest_dir)


def verify_checksums(root: Path) -> None:
    checksums_path = root / "checksums.txt"
    if not checksums_path.exists():
        raise ModelImportError("Missing checksums.txt")
    lines = [ln.strip() for ln in checksums_path.read_text(encoding="utf-8").splitlines() if ln.strip()]
    if not lines:
        raise ModelImportError("checksums.txt is empty")
    for line in lines:
        parts = line.split(None, 1)
        if len(parts) != 2:
            raise ModelImportError(f"Malformed checksums.txt line: {line}")
        expected_hash, rel_path = parts[0].strip(), parts[1].strip()
        target = (root / rel_path).resolve()
        if not str(target).startswith(str(root.resolve()) + os.sep) or not target.exists():
            raise ModelImportError(f"Checksum target missing or invalid: {rel_path}")
        actual = sha256_file(target)
        if actual != expected_hash:
            raise ModelImportError(
                f"Checksum mismatch for {rel_path}: expected {expected_hash}, got {actual}"
            )


def validate_and_stage_model(
    zip_path: Path,
    artifacts_root: Path,
    engine: SentimentEngine | None = None,
    allow_smoke: bool = False,
) -> dict[str, Any]:
    """Validates an exported Colab model ZIP and stages it under artifacts_root/sentiment/."""
    if not zip_path.exists():
        raise ModelImportError(f"Artifact ZIP not found: {zip_path}")

    with tempfile.TemporaryDirectory(prefix="geo_import_") as tmp:
        tmp_dir = Path(tmp)
        safe_extract_zip(zip_path, tmp_dir)

        for req in REQUIRED_ARTIFACT_FILES:
            if not (tmp_dir / req).exists():
                raise ModelImportError(f"Missing required artifact file: {req}")

        verify_checksums(tmp_dir)

        metadata = json.loads((tmp_dir / "metadata.json").read_text(encoding="utf-8"))
        metrics = json.loads((tmp_dir / "metrics.json").read_text(encoding="utf-8"))
        label_map_raw = json.loads((tmp_dir / "label_map.json").read_text(encoding="utf-8"))
        model_config = json.loads((tmp_dir / "model" / "config.json").read_text(encoding="utf-8"))

        if metadata.get("is_smoke_artifact") and not allow_smoke:
            raise ModelImportError(
                "Refusing to stage synthetic smoke-test artifact without explicit allow_smoke=True"
            )

        if int(metadata.get("input_format_version", -1)) != INPUT_FORMAT_VERSION:
            raise ModelImportError(
                f"Unsupported input_format_version: {metadata.get('input_format_version')}"
            )

        architectures = set(model_config.get("architectures") or [])
        if not architectures.intersection(ALLOWED_ARCHITECTURES):
            raise ModelImportError(
                f"Model architecture {architectures} is not in allow-list {ALLOWED_ARCHITECTURES}"
            )

        id2label = {int(k): str(v).upper() for k, v in label_map_raw.get("id2label", {}).items()}
        if set(id2label.values()) != set(CANONICAL_LABELS):
            raise ModelImportError(
                f"Invalid label_map values {set(id2label.values())}; expected {set(CANONICAL_LABELS)}"
            )

        name = str(metadata.get("model_name") or "geolytics-sentiment").strip()
        version = str(metadata.get("model_version") or "v1").strip()
        safe_dir_name = f"{name}-{version}".replace("/", "_")
        target_dir = artifacts_root / "sentiment" / safe_dir_name
        target_dir.parent.mkdir(parents=True, exist_ok=True)
        if target_dir.exists():
            shutil.rmtree(target_dir)
        shutil.copytree(tmp_dir, target_dir)

        # Canary smoke test
        canary_results: list[dict[str, Any]] = []
        if engine is not None:
            test_engine = SentimentEngine()
            test_engine.mode = engine.mode
            temperature = float(metadata.get("calibration_temperature", 1.0))
            test_engine.load_custom_model(
                model_dir=str(target_dir / "model"),
                name=name,
                version=version,
                label_map=id2label,
                temperature=temperature,
            )
            canary_results = test_engine.predict(CANARY_INPUTS)
            if len(canary_results) != len(CANARY_INPUTS):
                raise ModelImportError("Canary smoke test returned unexpected output length")
            for res in canary_results:
                prob_sum = sum(res["probabilities"].values())
                if not (0.98 <= prob_sum <= 1.02):
                    raise ModelImportError(f"Canary probabilities do not sum to 1: {prob_sum}")

        return {
            "name": name,
            "version": version,
            "status": "STAGED",
            "artifact_path": str(target_dir),
            "artifact_sha256": sha256_file(zip_path),
            "label_map": id2label,
            "input_format_version": INPUT_FORMAT_VERSION,
            "metadata": metadata,
            "metrics": metrics,
            "canary_count": len(canary_results),
        }
