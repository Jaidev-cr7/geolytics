# GEOlytics Sentiment Training Package (`geolytics_ml_training`)

This standalone package trains a **brand-aware, aspect-based 4-class DistilBERT sentiment classifier** (`positive`, `negative`, `neutral`, `mixed`) on Google Colab using manually annotated examples exported from GEOlytics.

## Quick Start on Google Colab

1. Export real brand-mention sentences from GEOlytics (**Settings → ML & Annotations → Export CSV**).
2. Manually label 300–800 rows in Google Sheets or Excel (see `dataset/README.md`).
3. Upload `geolytics_ml_training.zip` and your labelled CSV to Google Colab (Runtime → **T4 GPU**).
4. Open `notebooks/geolytics_sentiment_training.ipynb` and run all cells top to bottom.
5. Download the exported `geolytics_sentiment_model_<version>.zip`.
6. Copy the ZIP into `ml-service/artifacts/incoming/` and run:
   ```bash
   docker compose exec ml-service python -m app.cli import-model /artifacts/incoming/geolytics_sentiment_model_<version>.zip
   ```
7. Inspect the held-out test metrics vs. baseline in GEOlytics and activate only if it passes the promotion gate.

## Important Limitations

- **No dataset or trained weights are shipped** in this archive.
- `tests/fixtures/smoke_rows.csv` contains ~24 synthetic rows marked `is_synthetic=true` strictly for verifying the pipeline (`--smoke-test`). `train.py` refuses to package a production artifact if any synthetic row is present.
- With 300–800 labelled examples, minority classes (especially `mixed`) have wide confidence intervals; the custom model may not beat the baseline, which is an honest and reportable result.
