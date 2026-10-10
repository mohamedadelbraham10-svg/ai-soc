"""Train and report the versioned offline Isolation Forest demo baseline."""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Any

import numpy as np

PACKAGE_ROOT = Path(__file__).resolve().parents[1]
REPOSITORY_ROOT = PACKAGE_ROOT.parents[1]
sys.path.insert(0, str(PACKAGE_ROOT / "src"))

from ai_soc_ml.baseline import (  # noqa: E402
    MODEL_NAME,
    MODEL_PARAMETERS,
    MODEL_VERSION,
    RANDOM_STATE,
    feature_matrix,
    load_artifact,
    save_artifact,
    train_artifact,
)
from ai_soc_ml.predictor import BaselinePredictor  # noqa: E402
from ai_soc_ml.preprocessing import FEATURE_NAMES, PREPROCESSING_VERSION  # noqa: E402
from ai_soc_ml.schemas import FEATURE_CONTRACT  # noqa: E402
from ai_soc_ml.synthetic_demo import (  # noqa: E402
    DEMO_DATASET_KIND,
    DEMO_DATASET_NAME,
    DEMO_DATASET_SEED,
    generate_synthetic_demo_flows,
)


def _score_distribution(scores: np.ndarray) -> dict[str, float]:
    return {
        "minimum": float(np.min(scores)),
        "p50": float(np.percentile(scores, 50)),
        "mean": float(np.mean(scores)),
        "p95": float(np.percentile(scores, 95)),
        "maximum": float(np.max(scores)),
    }


def _verify_scores(
    samples: list[dict[str, object]], artifact: dict[str, Any]
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Check all fit-set predictions and anomaly scores before artifact writing."""
    matrix = feature_matrix(samples)
    estimator = artifact["estimator"]
    predictions = np.asarray(estimator.predict(matrix))
    raw_scores = np.asarray(estimator.score_samples(matrix), dtype=np.float64)
    anomaly_scores = -raw_scores

    expected_shape = (len(samples),)
    if predictions.shape != expected_shape or anomaly_scores.shape != expected_shape:
        raise RuntimeError("Échec de validation des scores : dimensions inattendues.")
    if not np.isin(predictions, (-1, 1)).all():
        raise RuntimeError("Échec de validation des scores : prédiction Isolation Forest invalide.")
    if not np.isfinite(anomaly_scores).all():
        raise RuntimeError("Échec de validation des scores : score non fini.")
    return matrix, predictions, anomaly_scores


def _verify_threshold(
    artifact: dict[str, Any], predictions: np.ndarray, anomaly_scores: np.ndarray
) -> float:
    """Verify threshold metadata and its normal/anomaly decision rule."""
    estimator = artifact["estimator"]
    threshold = float(artifact["metadata"]["threshold"])
    expected_threshold = -float(estimator.offset_)
    if not np.isfinite(threshold) or not np.isfinite(expected_threshold):
        raise RuntimeError("Échec de validation du seuil : seuil non fini.")
    if not np.isclose(threshold, expected_threshold, rtol=0.0, atol=1e-12):
        raise RuntimeError("Échec de validation du seuil : la métadonnée ne correspond pas à -offset_.")

    threshold_predictions = np.where(anomaly_scores > threshold, -1, 1)
    if not np.array_equal(predictions, threshold_predictions):
        raise RuntimeError("Échec de validation du seuil : prédiction et règle de seuil divergent.")
    return threshold


def _verify_reproducibility(
    samples: list[dict[str, object]],
    matrix: np.ndarray,
    predictions: np.ndarray,
    anomaly_scores: np.ndarray,
    threshold: float,
) -> None:
    """Refit with the same data/config and require matching predictions and scores."""
    repeated_artifact = train_artifact(samples)
    repeated_estimator = repeated_artifact["estimator"]
    repeated_predictions = np.asarray(repeated_estimator.predict(matrix))
    repeated_scores = -np.asarray(repeated_estimator.score_samples(matrix), dtype=np.float64)
    repeated_threshold = float(repeated_artifact["metadata"]["threshold"])

    if not np.array_equal(predictions, repeated_predictions):
        raise RuntimeError("Échec de reproductibilité : les prédictions d'un second entraînement divergent.")
    if not np.array_equal(anomaly_scores, repeated_scores):
        raise RuntimeError("Échec de reproductibilité : les scores d'un second entraînement divergent.")
    if not np.isclose(threshold, repeated_threshold, rtol=0.0, atol=1e-12):
        raise RuntimeError("Échec de reproductibilité : les seuils d'un second entraînement divergent.")


def _verify_reloaded_artifact(
    staged_path: Path,
    expected_artifact: dict[str, Any],
    samples: list[dict[str, object]],
    predictions: np.ndarray,
    anomaly_scores: np.ndarray,
    threshold: float,
) -> int:
    """Reload the staged artifact and compare every public prediction result."""
    reloaded_artifact = load_artifact(staged_path)
    if reloaded_artifact["metadata"] != expected_artifact["metadata"]:
        raise RuntimeError("Échec de validation après rechargement : les métadonnées ont changé.")
    predictor = BaselinePredictor(reloaded_artifact)

    for index, sample in enumerate(samples):
        prediction = predictor.predict(sample)
        result = prediction["result"]
        expected_label = "anomaly" if predictions[index] == -1 else "normal"
        if prediction["feature_contract_version"] != FEATURE_CONTRACT:
            raise RuntimeError("Échec après rechargement : version de contrat inattendue.")
        if prediction["preprocessing_version"] != PREPROCESSING_VERSION:
            raise RuntimeError("Échec après rechargement : version de preprocessing inattendue.")
        if result["prediction"] != int(predictions[index]) or result["label"] != expected_label:
            raise RuntimeError(f"Échec après rechargement : prédiction divergente à l'échantillon {index}.")
        if result["anomaly_score"] != float(anomaly_scores[index]):
            raise RuntimeError(f"Échec après rechargement : score divergent à l'échantillon {index}.")
        if result["threshold"] != threshold:
            raise RuntimeError(f"Échec après rechargement : seuil divergent à l'échantillon {index}.")
    return len(samples)


def _report(
    samples: list[dict[str, object]],
    model_path: Path,
    predictions: np.ndarray,
    anomaly_scores: np.ndarray,
    threshold: float,
    reloaded_samples_verified: int,
) -> dict[str, Any]:
    anomaly_count = int(np.count_nonzero(predictions == -1))
    try:
        artifact_location = str(model_path.relative_to(REPOSITORY_ROOT))
    except ValueError:
        artifact_location = str(model_path)
    return {
        "model": {"name": MODEL_NAME, "version": MODEL_VERSION},
        "model_artifact": artifact_location,
        "feature_contract_version": FEATURE_CONTRACT,
        "preprocessing_version": PREPROCESSING_VERSION,
        "features": list(FEATURE_NAMES),
        "dataset": {
            "name": DEMO_DATASET_NAME,
            "kind": DEMO_DATASET_KIND,
            "seed": DEMO_DATASET_SEED,
            "sample_count": len(samples),
            "labels_present": False,
            "source": "Deterministic in-code generator; no MongoDB or production/development event collection is read.",
        },
        "parameters": MODEL_PARAMETERS,
        "random_state": RANDOM_STATE,
        "score": {
            "name": "anomaly_score",
            "definition": "-IsolationForest.score_samples(X); higher values are more atypical.",
            "threshold": threshold,
            "classification_rule": "anomaly iff anomaly_score > threshold; otherwise normal",
            "training_distribution": _score_distribution(anomaly_scores),
        },
        "offline_evaluation": {
            "samples_scored": len(samples),
            "anomalies": anomaly_count,
            "anomaly_proportion": anomaly_count / len(samples),
            "supervised_metrics_computed": False,
        },
        "reproducibility": {
            "same_data_and_configuration_match": True,
            "same_preprocessing_and_feature_order": True,
            "saved_model_reload_matches": True,
            "reloaded_samples_verified": reloaded_samples_verified,
            "single_worker": True,
        },
        "interpretation": "Model signal only; an anomaly is not a confirmed attack.",
    }


def _save_validate_and_publish(
    artifact: dict[str, Any],
    samples: list[dict[str, object]],
    predictions: np.ndarray,
    anomaly_scores: np.ndarray,
    threshold: float,
    destination: Path,
) -> str:
    """Publish atomically only after staged save, reload, and prediction checks."""
    target = destination.resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(
        prefix=f".{target.name}.", suffix=".tmp", dir=target.parent
    )
    os.close(descriptor)
    staged_path = Path(temporary_name)

    try:
        save_artifact(artifact, staged_path)
        reloaded_count = _verify_reloaded_artifact(
            staged_path, artifact, samples, predictions, anomaly_scores, threshold
        )
        report = _report(
            samples,
            target,
            predictions,
            anomaly_scores,
            threshold,
            reloaded_count,
        )
        report_json = json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True)
        os.replace(staged_path, target)
        return report_json
    except Exception as error:
        raise RuntimeError(f"Artifact final non publié; validation ou sauvegarde échouée : {error}") from error
    finally:
        staged_path.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    default_model_path = PACKAGE_ROOT / "models" / "isolation_forest_ai-soc-flow-v1_v1.joblib"
    parser.add_argument(
        "--output",
        type=Path,
        default=default_model_path,
        help=f"Chemin local de sortie (défaut : {default_model_path})",
    )
    args = parser.parse_args()

    samples = generate_synthetic_demo_flows()
    # train_artifact applies the existing preprocessing before estimator.fit.
    artifact = train_artifact(samples)
    matrix, predictions, anomaly_scores = _verify_scores(samples, artifact)
    threshold = _verify_threshold(artifact, predictions, anomaly_scores)
    _verify_reproducibility(samples, matrix, predictions, anomaly_scores, threshold)
    report_json = _save_validate_and_publish(
        artifact,
        samples,
        predictions,
        anomaly_scores,
        threshold,
        args.output,
    )
    print(report_json)


if __name__ == "__main__":
    main()
