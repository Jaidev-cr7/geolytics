"""CLI for validating and importing Colab-exported sentiment model artifacts."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from app.model_registry import ModelImportError, validate_and_stage_model
from app.sentiment import SentimentEngine


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="geolytics-ml-cli")
    sub = parser.add_subparsers(dest="command", required=True)

    imp = sub.add_parser("import-model", help="Validate and stage an exported model ZIP")
    imp.add_argument("zip_path", type=Path, help="Path to geolytics_sentiment_model_<version>.zip")
    imp.add_argument(
        "--artifacts-dir",
        type=Path,
        default=Path(os.getenv("ML_ARTIFACTS_DIR", "/artifacts")),
        help="Target artifacts directory",
    )
    imp.add_argument(
        "--allow-smoke",
        action="store_true",
        help="Allow validating a synthetic smoke-test artifact (never for production activation)",
    )

    args = parser.parse_args(argv)
    if args.command == "import-model":
        try:
            engine = SentimentEngine()
            result = validate_and_stage_model(
                zip_path=args.zip_path,
                artifacts_root=args.artifacts_dir,
                engine=engine,
                allow_smoke=args.allow_smoke,
            )
            print(json.dumps(result, indent=2))
            return 0
        except ModelImportError as exc:
            print(json.dumps({"error": str(exc)}), file=sys.stderr)
            return 2
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
