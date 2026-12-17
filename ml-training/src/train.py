"""End-to-end DistilBERT fine-tuning script with class weights, early stopping, and export."""

from __future__ import annotations

import argparse
from pathlib import Path
from typing import Any

import numpy as np
import torch
from torch import nn
from torch.utils.data import DataLoader, Dataset
from transformers import (
    AutoModelForSequenceClassification,
    AutoTokenizer,
    DistilBertConfig,
    DistilBertForSequenceClassification,
    DistilBertTokenizer,
    get_linear_schedule_with_warmup,
)

from src.calibration import run_calibration, softmax_np
from src.config import TrainingConfig, load_config
from src.data_loader import load_dataset
from src.dataset_validation import validate_dataset
from src.evaluate import evaluate_predictions, paired_bootstrap_diff, save_error_analysis
from src.export_model import export_model_artifact
from src.inference import ExportedSentimentPredictor
from src.preprocessing import (
    ID2LABEL,
    LABEL2ID,
    compute_class_weights,
    grouped_train_val_test_split,
    prepare_dataframe,
    split_summary,
)
from src.utils import detect_device, set_seed, sha256_file


class SentimentPairDataset(Dataset):
    def __init__(self, seg_a: list[str], seg_b: list[str], labels: list[int], tokenizer: Any, max_len: int) -> None:
        self.encodings = tokenizer(
            seg_a,
            seg_b,
            truncation=True,
            padding="max_length",
            max_length=max_len,
            return_tensors="pt",
        )
        self.labels = torch.tensor(labels, dtype=torch.long)

    def __len__(self) -> int:
        return len(self.labels)

    def __getitem__(self, idx: int) -> dict[str, torch.Tensor]:
        item = {k: v[idx] for k, v in self.encodings.items()}
        item["labels"] = self.labels[idx]
        return item


def predict_logits(model: Any, loader: DataLoader, device: str) -> np.ndarray:
    model.eval()
    all_logits: list[np.ndarray] = []
    with torch.no_grad():
        for batch in loader:
            inputs = {k: v.to(device) for k, v in batch.items() if k != "labels"}
            logits = model(**inputs).logits.detach().cpu().numpy()
            all_logits.append(logits)
    return np.concatenate(all_logits, axis=0)


def build_smoke_tiny_distilbert(work_dir: Path) -> tuple[Any, Any]:
    """Builds a tiny offline DistilBERT architecture for fast CPU `--smoke-test` checks."""
    vocab_tokens = [
        "[PAD]", "[UNK]", "[CLS]", "[SEP]", "[MASK]",
        "<t>", "</t>", "|", "pricing", "features", "general", "support",
        "acmecloud", "rivalpm", "great", "expensive", "good", "bad", "mixed", "neutral",
    ]
    vocab_path = work_dir / "smoke_vocab.txt"
    vocab_path.write_text("\n".join(vocab_tokens) + "\n", encoding="utf-8")

    tokenizer = DistilBertTokenizer(vocab_file=str(vocab_path), do_lower_case=True)
    config = DistilBertConfig(
        vocab_size=len(vocab_tokens),
        dim=32,
        n_layers=1,
        n_heads=2,
        hidden_dim=64,
        num_labels=4,
        id2label={i: ID2LABEL[i] for i in range(4)},
        label2id={k.upper(): v for k, v in LABEL2ID.items()},
    )
    model = DistilBertForSequenceClassification(config)
    return model, tokenizer


def run_training_pipeline(
    dataset_path: Path,
    config: TrainingConfig,
    *,
    smoke_test: bool = False,
) -> Path:
    set_seed(config.seed)
    device = "cpu" if smoke_test else detect_device()

    run_dir = Path(config.output_dir) / (
        f"{config.model_name}_{config.model_version}_smoke"
        if smoke_test
        else f"{config.model_name}_{config.model_version}"
    )
    run_dir.mkdir(parents=True, exist_ok=True)

    df_raw = load_dataset(dataset_path)
    val_report = validate_dataset(
        df_raw,
        allow_synthetic=smoke_test,
        min_rows=12 if smoke_test else 30,
        report_path=run_dir / "validation_report.json",
    )

    df = prepare_dataframe(df_raw)
    train_df, val_df, test_df = grouped_train_val_test_split(
        df, group_col=config.group_by, seed=config.seed
    )
    s_info = split_summary(train_df, val_df, test_df)

    if smoke_test:
        model, tokenizer = build_smoke_tiny_distilbert(run_dir)
        max_len = 64
        epochs = 1
        batch_size = 4
    else:
        tokenizer = AutoTokenizer.from_pretrained(config.base_model, trust_remote_code=False)
        model = AutoModelForSequenceClassification.from_pretrained(
            config.base_model,
            num_labels=4,
            id2label={i: ID2LABEL[i] for i in range(4)},
            label2id={k.upper(): v for k, v in LABEL2ID.items()},
            trust_remote_code=False,
        )
        max_len = config.max_length
        epochs = config.num_epochs
        batch_size = config.train_batch_size

    model.to(device)

    train_ds = SentimentPairDataset(
        train_df["segment_a"].tolist(), train_df["segment_b"].tolist(), train_df["label_id"].tolist(), tokenizer, max_len
    )
    val_ds = SentimentPairDataset(
        val_df["segment_a"].tolist(), val_df["segment_b"].tolist(), val_df["label_id"].tolist(), tokenizer, max_len
    )
    test_ds = SentimentPairDataset(
        test_df["segment_a"].tolist(), test_df["segment_b"].tolist(), test_df["label_id"].tolist(), tokenizer, max_len
    )

    train_loader = DataLoader(train_ds, batch_size=batch_size, shuffle=True)
    val_loader = DataLoader(val_ds, batch_size=config.eval_batch_size)
    test_loader = DataLoader(test_ds, batch_size=config.eval_batch_size)

    class_weights = (
        torch.tensor(compute_class_weights(train_df["label_id"].to_numpy()), dtype=torch.float, device=device)
        if config.class_weighting
        else None
    )
    criterion = nn.CrossEntropyLoss(weight=class_weights)
    optimizer = torch.optim.AdamW(
        model.parameters(), lr=config.learning_rate, weight_decay=config.weight_decay
    )
    total_steps = max(1, len(train_loader) * epochs)
    scheduler = get_linear_schedule_with_warmup(
        optimizer, int(total_steps * config.warmup_ratio), total_steps
    )

    best_val_f1 = -1.0
    best_state: dict[str, torch.Tensor] | None = None
    patience_left = config.early_stopping_patience

    from sklearn.metrics import f1_score

    for _epoch in range(epochs):
        model.train()
        for batch in train_loader:
            optimizer.zero_grad()
            labels = batch["labels"].to(device)
            inputs = {k: v.to(device) for k, v in batch.items() if k != "labels"}
            logits = model(**inputs).logits
            loss = criterion(logits, labels)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
            scheduler.step()

        val_logits_ep = predict_logits(model, val_loader, device)
        val_preds_ep = np.argmax(val_logits_ep, axis=-1)
        val_f1 = float(f1_score(val_df["label_id"].to_numpy(), val_preds_ep, average="macro", zero_division=0))
        if val_f1 >= best_val_f1:
            best_val_f1 = val_f1
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
            patience_left = config.early_stopping_patience
        else:
            patience_left -= 1
            if patience_left <= 0:
                break

    if best_state is not None:
        model.load_state_dict(best_state)

    val_logits = predict_logits(model, val_loader, device)
    test_logits = predict_logits(model, test_loader, device)
    y_val = val_df["label_id"].to_numpy()
    y_test = test_df["label_id"].to_numpy()

    calibration = run_calibration(
        val_logits, y_val, test_logits, y_test, run_dir / "reliability_diagram.png"
    )
    test_probs = softmax_np(test_logits, temperature=calibration["temperature"])
    test_preds = np.argmax(test_probs, axis=-1)

    metrics = evaluate_predictions(
        y_test,
        test_preds,
        cm_path=run_dir / "confusion_matrix.png",
        report_path=run_dir / "classification_report.txt",
        title="Custom DistilBERT Confusion Matrix",
        seed=config.seed,
    )
    save_error_analysis(test_df, test_preds, test_probs, run_dir / "test_predictions.csv")

    # Baseline comparison on same test split (majority class in smoke_test; pretrained baseline in Colab)
    baseline_metrics: dict[str, Any] | None = None
    baseline_comparison: dict[str, Any] | None = None
    if smoke_test:
        majority_label = int(train_df["label_id"].mode().iloc[0])
        base_preds = np.full_like(y_test, majority_label)
        baseline_metrics = evaluate_predictions(
            y_test,
            base_preds,
            cm_path=run_dir / "baseline_confusion_matrix.png",
            title="Smoke Majority Baseline Confusion Matrix",
            seed=config.seed,
        )
        diff = paired_bootstrap_diff(y_test, test_preds, base_preds, seed=config.seed)
        baseline_comparison = {
            "custom_macro_f1": metrics["macro_f1"],
            "baseline_macro_f1": baseline_metrics["macro_f1"],
            **diff,
        }

    zip_path = export_model_artifact(
        model=model,
        tokenizer=tokenizer,
        export_dir=run_dir,
        model_name=config.model_name,
        model_version=f"{config.model_version}-smoke" if smoke_test else config.model_version,
        base_model="tiny-smoke-distilbert" if smoke_test else config.base_model,
        dataset_sha256=sha256_file(dataset_path),
        split_info=s_info,
        hyperparams=config.to_dict(),
        metrics=metrics,
        baseline_metrics=baseline_metrics,
        baseline_comparison=baseline_comparison,
        calibration=calibration,
        validation_report=val_report,
        is_smoke_artifact=smoke_test,
    )

    # Post-export inference verification
    predictor = ExportedSentimentPredictor(run_dir)
    sample = test_df.iloc[0]
    pred_out = predictor.predict(sample["text"], sample["target_brand"], sample["aspect"])
    assert abs(sum(pred_out["probabilities"].values()) - 1.0) < 0.02

    return zip_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="GEOlytics DistilBERT aspect-sentiment trainer")
    parser.add_argument("--dataset", type=Path, required=True, help="Path to labelled CSV/XLSX")
    parser.add_argument(
        "--config", type=Path, default=Path("configs/training_config.yaml"), help="YAML config path"
    )
    parser.add_argument(
        "--smoke-test",
        action="store_true",
        help="Run fast offline CPU smoke test on clearly marked synthetic smoke rows",
    )
    args = parser.parse_args(argv)
    cfg = load_config(args.config)
    zip_path = run_training_pipeline(args.dataset, cfg, smoke_test=args.smoke_test)
    print(f"Exported model artifact: {zip_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
