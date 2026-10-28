"""Training and evaluation primitives for the isolated CIC-IDS2017 experiment."""

from __future__ import annotations

from collections.abc import Sequence
from fractions import Fraction
import hashlib
from typing import Any

import numpy as np
from sklearn.ensemble import IsolationForest
from sklearn.metrics import average_precision_score

from ...preprocessing import FEATURE_NAMES, PREPROCESSING_VERSION, preprocess_features
from .dataset import CicFlowRecord

DEFAULT_MAX_FPR = 0.05
EXPERIMENT_PARAMETERS: dict[str, int | float | str | bool] = {
    "n_estimators": 100,
    "max_samples": "auto",
    "contamination": "auto",
    "max_features": 1.0,
    "bootstrap": False,
    "n_jobs": 1,
    "random_state": 42,
}


def feature_matrix(records: Sequence[CicFlowRecord]) -> np.ndarray:
    """Build only the existing contract's 17 features; labels and timestamps are inaccessible here."""
    if not records:
        raise ValueError("La partition ne peut pas être vide.")
    vectors = []
    for record in records:
        processed = preprocess_features(record.features)
        if processed.preprocessing_version != PREPROCESSING_VERSION or processed.feature_names != FEATURE_NAMES:
            raise ValueError("Contrat ou ordre des features incompatible.")
        vectors.append(processed.values)
    matrix = np.asarray(vectors, dtype=np.float64)
    if matrix.ndim != 2 or matrix.shape[1] != 17 or not np.isfinite(matrix).all():
        raise ValueError("La matrice CIC doit contenir 17 features finies.")
    return matrix


def feature_fingerprints(records: Sequence[CicFlowRecord]) -> list[str]:
    """Return the exact model-vector fingerprint aligned with each input record."""
    if not records:
        return []
    matrix = feature_matrix(records)
    return [
        hashlib.sha256(np.asarray(vector, dtype="<f8").tobytes()).hexdigest()
        for vector in matrix
    ]


def feature_collision_report(
    partitions: dict[str, Sequence[CicFlowRecord]],
) -> dict[str, Any]:
    """Report exact collisions of the model's deterministic 17-value vectors."""
    grouped: dict[str, dict[str, Any]] = {}
    for partition, records in partitions.items():
        if not records:
            continue
        fingerprints = feature_fingerprints(records)
        for record, fingerprint in zip(records, fingerprints, strict=True):
            group = grouped.setdefault(
                fingerprint,
                {
                    "partitions": {},
                    "labels": set(),
                    "rows_without_label": 0,
                },
            )
            partition_rows = group["partitions"].setdefault(partition, 0)
            group["partitions"][partition] = partition_rows + 1
            labels = set(record.label_conflict_labels)
            if record.label:
                labels.add(record.label)
            group["labels"].update(labels)
            if record.label is None and not record.label_conflict:
                group["rows_without_label"] += 1

    collisions = []
    for fingerprint, group in grouped.items():
        total = sum(group["partitions"].values())
        if total < 2:
            continue
        partitions_present = sorted(group["partitions"])
        labels = sorted(group["labels"])
        collisions.append(
            {
                "vector_sha256": fingerprint,
                "rows_by_partition": group["partitions"],
                "partitions": partitions_present,
                "labels": labels,
                "rows_without_label": group["rows_without_label"],
                "contradictory_labels": len(labels) > 1,
            }
        )

    collisions.sort(key=lambda item: item["vector_sha256"])
    inter_partition = [group for group in collisions if len(group["partitions"]) > 1]
    pairs: dict[str, int] = {}
    for group in inter_partition:
        names = group["partitions"]
        for index, first in enumerate(names):
            for second in names[index + 1:]:
                pair = f"{first}__{second}"
                pairs[pair] = pairs.get(pair, 0) + 1
    return {
        "vector_definition": "SHA-256 of the 17 float64 values produced by the shared deterministic ai-soc-flow-v1 preprocessing from the six mapped flow features",
        "includes_labels_or_metadata": False,
        "collision_group_count": len(collisions),
        "duplicate_vector_rows_count": sum(
            sum(group["rows_by_partition"].values()) - 1 for group in collisions
        ),
        "intra_partition_group_count": sum(
            any(count > 1 for count in group["rows_by_partition"].values())
            for group in collisions
        ),
        "inter_partition_group_count": len(inter_partition),
        "contradictory_label_group_count": sum(
            group["contradictory_labels"] for group in collisions
        ),
        "inter_partition_pair_group_counts": pairs,
        "scientific_note": "Exact vector collisions are reported for review; they do not by themselves prove information leakage.",
        "groups": collisions,
    }


def train_experimental_model(train_records: Sequence[CicFlowRecord]) -> IsolationForest:
    """Fit on the train feature matrix only; no label parameter is accepted."""
    estimator = IsolationForest(**EXPERIMENT_PARAMETERS)
    estimator.fit(feature_matrix(train_records))
    return estimator


def score_records(estimator: IsolationForest, records: Sequence[CicFlowRecord]) -> np.ndarray:
    """Return higher-is-more-anomalous scores, without accessing labels or timestamps."""
    return -estimator.score_samples(feature_matrix(records))


def _confusion_counts(actual: Sequence[bool], predicted: Sequence[bool]) -> dict[str, int]:
    if len(actual) != len(predicted):
        raise ValueError("Les tailles des labels et prédictions doivent correspondre.")
    tp = sum(truth and guess for truth, guess in zip(actual, predicted, strict=True))
    fp = sum((not truth) and guess for truth, guess in zip(actual, predicted, strict=True))
    fn = sum(truth and (not guess) for truth, guess in zip(actual, predicted, strict=True))
    tn = sum((not truth) and (not guess) for truth, guess in zip(actual, predicted, strict=True))
    return {"tn": tn, "fp": fp, "fn": fn, "tp": tp}


def _metrics(actual: Sequence[bool], predicted: Sequence[bool]) -> dict[str, Any]:
    counts = _confusion_counts(actual, predicted)
    tp, fp, fn, tn = counts["tp"], counts["fp"], counts["fn"], counts["tn"]
    actual_attacks = tp + fn
    actual_benign = tn + fp
    total = actual_benign + actual_attacks
    predicted_attacks = tp + fp
    precision = tp / predicted_attacks if predicted_attacks else None
    recall = tp / actual_attacks if actual_attacks else None
    f1_denominator = 2 * tp + fp + fn
    f1 = 2 * tp / f1_denominator if f1_denominator else None
    return {
        "confusion_matrix": {
            "class_order": ["BENIGN", "attack"],
            "matrix": [[tn, fp], [fn, tp]],
            "actual_benign_predicted_benign": tn,
            "actual_benign_predicted_attack": fp,
            "actual_attack_predicted_benign": fn,
            "actual_attack_predicted_attack": tp,
        },
        "precision": precision,
        "recall": recall,
        "f1": f1,
        "false_positive_rate": fp / actual_benign if actual_benign else None,
        "false_positive_count": fp,
        "average_precision": None,
        "support_benign": actual_benign,
        "support_attack": actual_attacks,
        "total_evaluable": total,
        "attack_prevalence": actual_attacks / total if total else None,
    }


def evaluate_at_threshold(
    labels: Sequence[bool],
    scores: Sequence[float],
    threshold: float,
) -> dict[str, Any]:
    """Evaluate a frozen threshold; higher anomaly scores are classified as attacks."""
    score_array = np.asarray(scores, dtype=np.float64)
    if len(labels) != len(score_array) or not np.isfinite(score_array).all():
        raise ValueError("Scores non finis ou tailles de données incompatibles.")
    predictions = score_array > threshold
    result = _metrics(labels, predictions.tolist())
    if result["support_benign"] and result["support_attack"]:
        result["average_precision"] = float(average_precision_score(labels, score_array))
    return result


def threshold_candidates(labels: Sequence[bool], scores: Sequence[float]) -> list[dict[str, Any]]:
    """Evaluate every exact validation-score boundary, including the all-positive boundary."""
    score_array = np.asarray(scores, dtype=np.float64)
    if len(labels) != len(score_array) or not len(score_array) or not np.isfinite(score_array).all():
        raise ValueError("Il faut des scores finis et des labels de même taille, non vides.")
    candidates = sorted({float(np.nextafter(score_array.min(), -np.inf)), *(float(value) for value in np.unique(score_array))})
    rows = []
    for threshold in candidates:
        metrics = evaluate_at_threshold(labels, score_array, threshold)
        rows.append({"threshold": threshold, **metrics})
    return rows


def select_threshold(candidates: Sequence[dict[str, Any]], max_fpr: float) -> float:
    """Maximize validation recall under the human-approved FPR budget."""
    if max_fpr is None or not np.isfinite(max_fpr) or not 0.0 <= max_fpr <= DEFAULT_MAX_FPR:
        raise ValueError(f"Le budget max_fpr doit être compris entre 0 et {DEFAULT_MAX_FPR} inclus.")
    budget = Fraction(str(max_fpr))
    eligible = []
    for row in candidates:
        benign = row["support_benign"]
        false_positives = row["false_positive_count"]
        if (
            benign
            and row["recall"] is not None
            and Fraction(false_positives, benign) <= budget
        ):
            eligible.append(row)
    if not eligible:
        raise ValueError("Aucun seuil candidat ne respecte le budget de faux positifs.")
    selected = max(
        eligible,
        key=lambda row: (
            row["recall"],
            -1.0 if row["precision"] is None else row["precision"],
            row["threshold"],
        ),
    )
    return float(selected["threshold"])


def no_alert_baseline(labels: Sequence[bool]) -> dict[str, Any]:
    """Return the fixed baseline that predicts benign for every flow."""
    result = _metrics(labels, [False] * len(labels))
    result["accuracy"] = (
        result["confusion_matrix"]["actual_benign_predicted_benign"] / len(labels) if labels else None
    )
    return result