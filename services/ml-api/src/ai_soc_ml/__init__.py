"""Offline AI-SOC baseline for the ai-soc-flow-v1 contract."""

from .preprocessing import (
    FEATURE_NAMES,
    PREPROCESSING_VERSION,
    PROTOCOL_CATEGORIES,
    ProcessedFeatureVector,
    adapt_network_flow_event,
    preprocess_features,
)
from .schemas import FEATURE_CONTRACT, FlowFeatureContract
from .synthetic_demo import (
    DEMO_DATASET_KIND,
    DEMO_DATASET_NAME,
    DEMO_DATASET_SEED,
    DEMO_SAMPLE_COUNT,
    generate_synthetic_demo_flows,
)

__all__ = [
    "BaselinePredictor",
    "DEMO_DATASET_KIND",
    "DEMO_DATASET_NAME",
    "DEMO_DATASET_SEED",
    "DEMO_SAMPLE_COUNT",
    "FEATURE_CONTRACT",
    "FEATURE_NAMES",
    "MODEL_ID",
    "MODEL_NAME",
    "MODEL_PARAMETERS",
    "MODEL_VERSION",
    "PREPROCESSING_VERSION",
    "PROTOCOL_CATEGORIES",
    "RANDOM_STATE",
    "FlowFeatureContract",
    "ProcessedFeatureVector",
    "adapt_network_flow_event",
    "generate_synthetic_demo_flows",
    "preprocess_features",
]


def __getattr__(name: str):
    """Keep the validated preprocessing usable without importing ML binaries."""
    if name == "BaselinePredictor":
        from .predictor import BaselinePredictor

        return BaselinePredictor
    if name in {"MODEL_ID", "MODEL_NAME", "MODEL_PARAMETERS", "MODEL_VERSION", "RANDOM_STATE"}:
        from . import baseline

        return getattr(baseline, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
