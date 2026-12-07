from __future__ import annotations

import hashlib
from pathlib import Path
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from ai_soc_ml.api import MODEL_ARTIFACT_PATH, create_app
from ai_soc_ml.predictor import BaselinePredictor

VALID_REQUEST = {
    "contract": "ai-soc-flow-v1",
    "features": {
        "source_port": 443,
        "destination_port": 52341,
        "bytes": 12_500,
        "packets": 80,
        "duration_ms": 1_500,
        "protocol": "tcp",
    },
}


def _file_sha256(path: Path) -> str:
    """Empreinte recalculée indépendamment du service, depuis le fichier lui-même."""
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_health_reports_service_model_and_preprocessing() -> None:
    with TestClient(create_app()) as client:
        response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "service": "ai-soc-ml",
        "model": "isolation-forest-v1",
        "preprocessing": "ai-soc-flow-v1",
        "model_sha256": _file_sha256(MODEL_ARTIFACT_PATH),
    }
    assert "mnt/" not in response.text


def test_predict_returns_stable_contract_model_score_and_threshold() -> None:
    with TestClient(create_app()) as client:
        response = client.post("/predict", json=VALID_REQUEST)

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"contract", "model", "model_name", "model_version", "model_sha256", "prediction"}
    assert body["contract"] == "ai-soc-flow-v1"
    assert body["model"] == "isolation-forest-v1"
    assert body["model_name"] == "isolation-forest"
    assert body["model_version"] == "v1"
    assert body["model_sha256"] == _file_sha256(MODEL_ARTIFACT_PATH)
    assert set(body["prediction"]) == {"anomaly", "score", "threshold"}
    assert isinstance(body["prediction"]["anomaly"], bool)
    assert isinstance(body["prediction"]["score"], float)
    assert isinstance(body["prediction"]["threshold"], float)


def test_predict_rejects_unknown_contract() -> None:
    payload = {**VALID_REQUEST, "contract": "ai-soc-flow-v2"}

    with TestClient(create_app()) as client:
        response = client.post("/predict", json=payload)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "INVALID_ML_REQUEST"


@pytest.mark.parametrize(
    "extra",
    [
        {"features": {**VALID_REQUEST["features"], "source_ip": "192.0.2.10"}},
        {"mongoQuery": {"$where": "return true"}},
        {"features": {**VALID_REQUEST["features"], "$where": "return true"}},
    ],
)
def test_predict_rejects_unknown_features_and_mongo_queries(extra: dict[str, object]) -> None:
    payload = {**VALID_REQUEST, **extra}

    with TestClient(create_app()) as client:
        response = client.post("/predict", json=payload)

    assert response.status_code == 422


def test_predict_rejects_wrong_feature_type() -> None:
    payload = {
        **VALID_REQUEST,
        "features": {**VALID_REQUEST["features"], "source_port": "443"},
    }

    with TestClient(create_app()) as client:
        response = client.post("/predict", json=payload)

    assert response.status_code == 422


def test_protocol_is_trimmed_and_case_normalized_by_existing_preprocessing() -> None:
    normalized = {**VALID_REQUEST, "features": {**VALID_REQUEST["features"], "protocol": "tcp"}}
    padded = {**VALID_REQUEST, "features": {**VALID_REQUEST["features"], "protocol": " TCP "}}

    with TestClient(create_app()) as client:
        first = client.post("/predict", json=normalized)
        second = client.post("/predict", json=padded)

    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()


def test_missing_numeric_features_are_accepted_by_existing_preprocessing() -> None:
    payload = {"contract": "ai-soc-flow-v1", "features": {"protocol": "tcp"}}

    with TestClient(create_app()) as client:
        response = client.post("/predict", json=payload)

    assert response.status_code == 200
    assert set(response.json()["prediction"]) == {"anomaly", "score", "threshold"}


def test_predictor_is_loaded_once_and_reused_for_requests() -> None:
    loader = Mock(wraps=BaselinePredictor.load)

    with TestClient(create_app(predictor_loader=loader)) as client:
        first = client.post("/predict", json=VALID_REQUEST)
        second = client.post("/predict", json=VALID_REQUEST)

    assert first.status_code == second.status_code == 200
    loader.assert_called_once_with(MODEL_ARTIFACT_PATH)


@pytest.mark.parametrize("artifact_state", ["missing", "invalid"])
def test_missing_or_invalid_artifact_fails_startup_without_training(
    tmp_path: Path, artifact_state: str
) -> None:
    model_path = tmp_path / "model.joblib"
    if artifact_state == "invalid":
        model_path.write_bytes(b"not a joblib artifact")

    with pytest.raises(RuntimeError, match="artifact is missing or invalid"):
        with TestClient(create_app(model_path=model_path)):
            pass

    if artifact_state == "invalid":
        assert model_path.read_bytes() == b"not a joblib artifact"


def test_model_sha256_is_computed_from_the_loaded_artifact_file(tmp_path: Path) -> None:
    """Mission 25B : l'empreinte suit le fichier chargé, pas une valeur écrite en dur."""
    copied = tmp_path / "copie.joblib"
    copied.write_bytes(MODEL_ARTIFACT_PATH.read_bytes())

    with TestClient(create_app(model_path=copied)) as client:
        health = client.get("/health").json()
        predicted = client.post("/predict", json=VALID_REQUEST).json()

    assert health["model_sha256"] == predicted["model_sha256"] == _file_sha256(copied)


def test_artifact_modified_during_loading_fails_startup(tmp_path: Path) -> None:
    """Si le fichier change pendant le chargement, l'empreinte ne serait pas fiable : refus."""
    model_path = tmp_path / "model.joblib"
    model_path.write_bytes(b"version initiale")

    def loader_that_sees_a_change(path: str | Path) -> BaselinePredictor:
        Path(path).write_bytes(b"version remplacee")
        return Mock(spec=BaselinePredictor)

    with pytest.raises(RuntimeError, match="changed while it was being loaded"):
        with TestClient(create_app(model_path=model_path, predictor_loader=loader_that_sees_a_change)):
            pass
