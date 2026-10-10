"""Offline scoring API for the versioned Isolation Forest artifact."""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
from typing import Literal, TypedDict

import numpy as np

from .baseline import MODEL_NAME, MODEL_VERSION, load_artifact
from .preprocessing import PREPROCESSING_VERSION, preprocess_features
from .schemas import FEATURE_CONTRACT


class ModelDescriptor(TypedDict):
    name: str
    version: str


class PredictionDetails(TypedDict):
    prediction: Literal[-1, 1]
    label: Literal["normal", "anomaly"]
    anomaly_score: float
    threshold: float


class PredictionResult(TypedDict):
    model: ModelDescriptor
    feature_contract_version: str
    preprocessing_version: str
    result: PredictionDetails


class BaselinePredictor:
    """Load a trusted local artifact and score strict ai-soc-flow-v1 contracts."""

    def __init__(self, artifact: Mapping[str, object]) -> None:
        self._artifact = artifact
        self._metadata = artifact["metadata"]
        self._estimator = artifact["estimator"]

    @classmethod
    def load(cls, model_path: str | Path) -> BaselinePredictor:
        """Load an artifact saved by the offline training script."""
        return cls(load_artifact(model_path))

    def predict(self, features: Mapping[str, object]) -> PredictionResult:
        """Return a model signal, not an attack confirmation."""
        vector = preprocess_features(features)
        matrix = np.asarray([vector.values], dtype=np.float64)
        prediction = int(self._estimator.predict(matrix)[0])
        anomaly_score = -float(self._estimator.score_samples(matrix)[0])
        threshold = float(self._metadata["threshold"])
        label: Literal["normal", "anomaly"] = "anomaly" if anomaly_score > threshold else "normal"
        if prediction != (-1 if label == "anomaly" else 1):
            raise RuntimeError("La prédiction et le seuil Isolation Forest sont incohérents.")
        return {
            "model": {"name": MODEL_NAME, "version": MODEL_VERSION},
            "feature_contract_version": FEATURE_CONTRACT,
            "preprocessing_version": PREPROCESSING_VERSION,
            "result": {
                "prediction": prediction,
                "label": label,
                "anomaly_score": anomaly_score,
                "threshold": threshold,
            },
        }
