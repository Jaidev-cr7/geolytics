# Evaluation & Promotion Gate

`src/evaluate.py` evaluates both the fine-tuned custom model and the pretrained baseline on the **exact same held-out test split** (grouped by `response_id` to prevent data leakage).

## Reported Metrics

- **Macro-F1** (primary metric) with 1,000× bootstrap 95% confidence interval
- **Accuracy** and per-class Precision / Recall / F1
- **Confusion matrices** (`confusion_matrix.png`, `baseline_confusion_matrix.png`)
- **Calibration**: validation-set temperature scaling, Expected Calibration Error (ECE, 15 bins) before/after, and reliability diagram (`reliability_diagram.png`)
- **Paired bootstrap difference** (custom minus baseline macro-F1)

## Promotion Gate

GEOlytics keeps imported models `STAGED`. A custom model passes the automatic promotion gate only when its held-out test macro-F1 exceeds the baseline macro-F1 and the lower 95% CI bound of the paired difference is > 0 (or an Admin records an explicit override justification in `audit_events`).
