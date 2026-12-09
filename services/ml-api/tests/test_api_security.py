"""Mission 24C (M24A-06) : authentification interne HMAC et documentation désactivée."""

from __future__ import annotations

import json
import time

from fastapi.testclient import TestClient
import pytest

from ai_soc_ml.api import (
    ENABLE_DOCS_ENV,
    NONCE_HEADER,
    SHARED_SECRET_ENV,
    SIGNATURE_HEADER,
    TIMESTAMP_HEADER,
    create_app,
    sign_request,
    sign_response,
)

SECRET = "mission-24c-test-secret-" + "s" * 16
NONCE = "0123456789abcdef0123456789abcdef"
VALID_BODY = json.dumps(
    {
        "contract": "ai-soc-flow-v1",
        "features": {
            "source_port": 1234,
            "destination_port": 443,
            "bytes": 1000,
            "packets": 10,
            "duration_ms": 50,
            "protocol": "tcp",
        },
    }
).encode()


@pytest.fixture(autouse=True)
def _clean_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(SHARED_SECRET_ENV, raising=False)
    monkeypatch.delenv(ENABLE_DOCS_ENV, raising=False)


def signed_headers(body: bytes, *, secret: str = SECRET, timestamp: int | None = None, nonce: str = NONCE) -> dict[str, str]:
    ts = str(int(time.time()) if timestamp is None else timestamp)
    return {
        "content-type": "application/json",
        TIMESTAMP_HEADER: ts,
        NONCE_HEADER: nonce,
        SIGNATURE_HEADER: sign_request(secret, ts, nonce, body),
    }


def test_signatures_match_the_express_reference_vectors() -> None:
    # Mêmes constantes que backend/test/m24c.ml-client.test.ts : les deux implémentations
    # produisent exactement la même signature.
    secret = "vector-secret-" + "x" * 18
    body = b'{"contract":"ai-soc-flow-v1"}'
    assert sign_request(secret, "1765000000", NONCE, body) == "fa233c2c42ed093475ee1dfb93962ff9b52edc5cc3621f67171b052a171a68e1"
    assert sign_response(secret, NONCE, 200, body) == "5fe979e488c6f6a859df5212675acc87e9cdb5502b108266da2c54b1b3607502"


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
def test_documentation_is_disabled_by_default(path: str) -> None:
    with TestClient(create_app()) as client:
        assert client.get(path).status_code == 404


def test_documentation_can_be_enabled_explicitly(monkeypatch: pytest.MonkeyPatch) -> None:
    with TestClient(create_app(enable_docs=True)) as client:
        assert client.get("/openapi.json").status_code == 200
    monkeypatch.setenv(ENABLE_DOCS_ENV, "1")
    with TestClient(create_app()) as client:
        assert client.get("/docs").status_code == 200


def test_without_secret_predict_keeps_working_unsigned_for_local_development() -> None:
    with TestClient(create_app()) as client:
        response = client.post("/predict", content=VALID_BODY, headers={"content-type": "application/json"})
    assert response.status_code == 200
    assert SIGNATURE_HEADER not in response.headers


def test_short_secret_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(RuntimeError, match="at least 32"):
        create_app(shared_secret="trop-court")
    monkeypatch.setenv(SHARED_SECRET_ENV, "trop-court")
    with pytest.raises(RuntimeError, match="at least 32"):
        create_app()


def test_health_stays_public_with_a_secret() -> None:
    with TestClient(create_app(shared_secret=SECRET)) as client:
        assert client.get("/health").status_code == 200


@pytest.mark.parametrize(
    "headers",
    [
        {"content-type": "application/json"},
        signed_headers(VALID_BODY, secret="autre-secret-" + "z" * 24),
        signed_headers(VALID_BODY, timestamp=int(time.time()) - 120),
        signed_headers(VALID_BODY, timestamp=int(time.time()) + 120),
        signed_headers(VALID_BODY, nonce="pas-un-nonce"),
        {**signed_headers(VALID_BODY), SIGNATURE_HEADER: "0" * 64},
    ],
    ids=["sans-signature", "autre-secret", "horodatage-ancien", "horodatage-futur", "nonce-invalide", "signature-fausse"],
)
def test_unauthenticated_predict_is_rejected_with_401(headers: dict[str, str]) -> None:
    with TestClient(create_app(shared_secret=SECRET)) as client:
        response = client.post("/predict", content=VALID_BODY, headers=headers)
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "ML_UNAUTHORIZED"


def test_signature_covers_the_body() -> None:
    tampered = VALID_BODY.replace(b"1000", b"9999")
    with TestClient(create_app(shared_secret=SECRET)) as client:
        response = client.post("/predict", content=tampered, headers=signed_headers(VALID_BODY))
    assert response.status_code == 401


def test_authenticated_predict_is_answered_and_the_response_is_signed_on_the_nonce() -> None:
    with TestClient(create_app(shared_secret=SECRET)) as client:
        response = client.post("/predict", content=VALID_BODY, headers=signed_headers(VALID_BODY))
    assert response.status_code == 200
    assert response.json()["contract"] == "ai-soc-flow-v1"
    assert response.headers[SIGNATURE_HEADER] == sign_response(SECRET, NONCE, 200, response.content)


def test_authenticated_but_invalid_body_keeps_the_422_contract_and_is_signed() -> None:
    body = b'{"contract":"autre"}'
    with TestClient(create_app(shared_secret=SECRET)) as client:
        response = client.post("/predict", content=body, headers=signed_headers(body))
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "INVALID_ML_REQUEST"
    assert response.headers[SIGNATURE_HEADER] == sign_response(SECRET, NONCE, 422, response.content)


def test_secret_is_read_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(SHARED_SECRET_ENV, SECRET)
    with TestClient(create_app()) as client:
        assert client.post("/predict", content=VALID_BODY, headers={"content-type": "application/json"}).status_code == 401
        assert client.post("/predict", content=VALID_BODY, headers=signed_headers(VALID_BODY)).status_code == 200
