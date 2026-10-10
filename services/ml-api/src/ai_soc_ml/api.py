"""Internal HTTP API for the existing, offline Isolation Forest artifact."""

from __future__ import annotations

from collections.abc import Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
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
    prediction: PredictionDetails


PredictorLoader = Callable[[str | Path], BaselinePredictor]


def create_app(
    model_path: str | Path = MODEL_ARTIFACT_PATH,
    predictor_loader: PredictorLoader | None = None,
) -> FastAPI:
    """Build the service and load its trusted artifact exactly once at startup."""

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        loader = predictor_loader or BaselinePredictor.load
        try:
            application.state.predictor = loader(model_path)
        except Exception as error:
            raise RuntimeError(
                "The configured Isolation Forest artifact is missing or invalid."
            ) from error
        yield

    application = FastAPI(
        title="AI-SOC ML API",
        version="1.0.0",
        lifespan=lifespan,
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
    def health() -> dict[str, str]:
        return {
            "status": "ok",
            "service": "ai-soc-ml",
            "model": MODEL_ID,
            "preprocessing": PREPROCESSING_VERSION,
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
            prediction=PredictionDetails(
                anomaly=prediction["label"] == "anomaly",
                score=prediction["anomaly_score"],
                threshold=prediction["threshold"],
            ),
        )

    return application


app = create_app()
