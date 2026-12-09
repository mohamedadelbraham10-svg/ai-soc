"""Internal HTTP API for the existing, offline Isolation Forest artifact."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
import hashlib
import hmac
import os
from pathlib import Path
import re
import time
from typing import Literal

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field

from .baseline import MODEL_ID
from .predictor import BaselinePredictor
from .preprocessing import PREPROCESSING_VERSION
from .schemas import FEATURE_CONTRACT, FlowFeatureContract

MODEL_ARTIFACT_PATH = (
    Path(__file__).resolve().parents[2]
    / "models"
    / "isolation_forest_ai-soc-flow-v1_v1.joblib"
)


class StrictRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class FlowFeaturesRequest(StrictRequestModel):
    """Only the six raw fields defined by ai-soc-flow-v1; absent means missing."""

    source_port: int | None = Field(default=None, ge=0, le=65_535)
    destination_port: int | None = Field(default=None, ge=0, le=65_535)
    bytes: int | None = Field(default=None, ge=0)
    packets: int | None = Field(default=None, ge=0)
    duration_ms: int | float | None = Field(default=None, ge=0, allow_inf_nan=False)
    protocol: str | None = None


class PredictRequest(StrictRequestModel):
    contract: Literal["ai-soc-flow-v1"]
    features: FlowFeaturesRequest


class PredictionDetails(BaseModel):
    anomaly: bool
    score: float
    threshold: float


class PredictResponse(BaseModel):
    contract: Literal["ai-soc-flow-v1"]
    model: Literal["isolation-forest-v1"]
    model_name: str
    model_version: str
    model_sha256: str
    prediction: PredictionDetails


PredictorLoader = Callable[[str | Path], BaselinePredictor]


def artifact_sha256(path: str | Path) -> str:
    """Empreinte SHA-256 du fichier d'artefact, lu par blocs (aucune écriture)."""
    digest = hashlib.sha256()
    with Path(path).open("rb") as artifact:
        for block in iter(lambda: artifact.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


# Mission 24C (M24A-06) : authentification interne Express <-> FastAPI par HMAC-SHA256.
# Le secret ne circule jamais. La requête est signée (horodatage, nonce, corps) ; la réponse est
# signée sur le nonce reçu, ce qui permet à Express de refuser un service qui n'a pas le secret.
# Format identique à backend/src/modules/analysis/ml-api.client.ts.
SHARED_SECRET_ENV = "AI_SOC_ML_SHARED_SECRET"
ENABLE_DOCS_ENV = "AI_SOC_ML_ENABLE_DOCS"
SIGNATURE_HEADER = "x-ai-soc-signature"
TIMESTAMP_HEADER = "x-ai-soc-timestamp"
NONCE_HEADER = "x-ai-soc-nonce"
MAX_CLOCK_SKEW_SECONDS = 60
_NONCE_PATTERN = re.compile(r"[a-f0-9]{32}")
_SIGNATURE_PATTERN = re.compile(r"[a-f0-9]{64}")
_TIMESTAMP_PATTERN = re.compile(r"[0-9]{1,12}")


def sign_request(secret: str, timestamp: str, nonce: str, body: bytes) -> str:
    message = f"ai-soc-ml-request\n{timestamp}\n{nonce}\n".encode() + body
    return hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()


def sign_response(secret: str, nonce: str, status: int, body: bytes) -> str:
    message = f"ai-soc-ml-response\n{nonce}\n{status}\n".encode() + body
    return hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()


def _resolve_shared_secret(explicit: str | None) -> str | None:
    value = explicit if explicit is not None else os.environ.get(SHARED_SECRET_ENV, "")
    if not value:
        return None
    if len(value) < 32:
        raise RuntimeError(f"{SHARED_SECRET_ENV} must contain at least 32 characters.")
    return value


def _is_authentic_request(secret: str, timestamp: str, nonce: str, signature: str, body: bytes) -> bool:
    if not (
        _TIMESTAMP_PATTERN.fullmatch(timestamp)
        and _NONCE_PATTERN.fullmatch(nonce)
        and _SIGNATURE_PATTERN.fullmatch(signature)
    ):
        return False
    if abs(time.time() - int(timestamp)) > MAX_CLOCK_SKEW_SECONDS:
        return False
    return hmac.compare_digest(sign_request(secret, timestamp, nonce, body), signature)


def create_app(
    model_path: str | Path = MODEL_ARTIFACT_PATH,
    predictor_loader: PredictorLoader | None = None,
    shared_secret: str | None = None,
    enable_docs: bool | None = None,
) -> FastAPI:
    """Build the service and load its trusted artifact exactly once at startup.

    shared_secret / enable_docs default to AI_SOC_ML_SHARED_SECRET and AI_SOC_ML_ENABLE_DOCS=1.
    Without a secret, /predict stays unauthenticated (local development only).
    """
    secret = _resolve_shared_secret(shared_secret)
    docs_enabled = enable_docs if enable_docs is not None else os.environ.get(ENABLE_DOCS_ENV) == "1"

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        loader = predictor_loader or BaselinePredictor.load
        try:
            # Mission 25B : l'empreinte est calculée sur le fichier réellement chargé. Elle est
            # mesurée avant et après le chargement ; si le fichier a changé entre-temps, le
            # service refuse de démarrer plutôt que d'annoncer une empreinte fausse.
            digest_before = artifact_sha256(model_path)
            predictor = loader(model_path)
            digest_after = artifact_sha256(model_path)
        except Exception as error:
            raise RuntimeError(
                "The configured Isolation Forest artifact is missing or invalid."
            ) from error
        if digest_before != digest_after:
            raise RuntimeError("The Isolation Forest artifact changed while it was being loaded.")
        application.state.predictor = predictor
        application.state.model_sha256 = digest_after
        yield

    # Mission 24C : documentation interactive et schéma OpenAPI désactivés par défaut.
    application = FastAPI(
        title="AI-SOC ML API",
        version="1.0.0",
        lifespan=lifespan,
        docs_url="/docs" if docs_enabled else None,
        redoc_url="/redoc" if docs_enabled else None,
        openapi_url="/openapi.json" if docs_enabled else None,
    )

    if secret is not None:

        @application.middleware("http")
        async def authenticate_internal_calls(
            request: Request, call_next: Callable[[Request], Awaitable[Response]]
        ) -> Response:
            # Seul GET /health (état du service) reste public.
            if request.method == "GET" and request.url.path == "/health":
                return await call_next(request)
            nonce = request.headers.get(NONCE_HEADER, "")
            body = await request.body()
            if not _is_authentic_request(
                secret,
                request.headers.get(TIMESTAMP_HEADER, ""),
                nonce,
                request.headers.get(SIGNATURE_HEADER, ""),
                body,
            ):
                return JSONResponse(
                    status_code=401,
                    content={
                        "error": {
                            "code": "ML_UNAUTHORIZED",
                            "message": "Appel interne non authentifié.",
                        }
                    },
                )
            response = await call_next(request)
            payload = b"".join([chunk async for chunk in response.body_iterator])  # type: ignore[attr-defined]
            headers = dict(response.headers)
            headers[SIGNATURE_HEADER] = sign_response(secret, nonce, response.status_code, payload)
            return Response(
                content=payload,
                status_code=response.status_code,
                headers=headers,
                media_type=response.media_type,
            )

    @application.exception_handler(RequestValidationError)
    async def invalid_request_handler(
        _request: Request, _error: RequestValidationError
    ) -> JSONResponse:
        return JSONResponse(
            status_code=422,
            content={
                "error": {
                    "code": "INVALID_ML_REQUEST",
                    "message": "Le corps doit respecter strictement ai-soc-flow-v1.",
                }
            },
        )

    @application.get("/health")
    def health(request: Request) -> dict[str, str]:
        return {
            "status": "ok",
            "service": "ai-soc-ml",
            "model": MODEL_ID,
            "preprocessing": PREPROCESSING_VERSION,
            "model_sha256": request.app.state.model_sha256,
        }

    @application.post("/predict", response_model=PredictResponse)
    def predict(body: PredictRequest, request: Request) -> PredictResponse | JSONResponse:
        feature_payload = {
            "contract": body.contract,
            **body.features.model_dump(),
        }
        try:
            contract = FlowFeatureContract.from_mapping(feature_payload)
            result = request.app.state.predictor.predict(contract.to_mapping())
        except ValueError:
            return JSONResponse(
                status_code=422,
                content={
                    "error": {
                        "code": "INVALID_ML_REQUEST",
                        "message": "Les features ne respectent pas le contrat ai-soc-flow-v1.",
                    }
                },
            )

        prediction = result["result"]
        return PredictResponse(
            contract=FEATURE_CONTRACT,
            model=MODEL_ID,
            model_name=result["model"]["name"],
            model_version=result["model"]["version"],
            model_sha256=request.app.state.model_sha256,
            prediction=PredictionDetails(
                anomaly=prediction["label"] == "anomaly",
                score=prediction["anomaly_score"],
                threshold=prediction["threshold"],
            ),
        )

    return application


app = create_app()
