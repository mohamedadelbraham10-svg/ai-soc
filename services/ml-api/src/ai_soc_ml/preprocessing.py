"""Preprocessing reproductible de ai-soc-flow-v1, sans dépendance ML."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass

from .schemas import FEATURE_CONTRACT, FlowFeatureContract

PREPROCESSING_VERSION = "ai-soc-flow-v1"
PROTOCOL_CATEGORIES = ("tcp", "udp", "icmp", "icmpv6", "other")
PROTOCOL_VECTOR_CATEGORIES = (*PROTOCOL_CATEGORIES, "unknown", "missing")
NUMERIC_FEATURES = ("source_port", "destination_port", "bytes", "packets", "duration_ms")
MISSING_INDICATOR_FEATURES = tuple(f"{name}__missing" for name in NUMERIC_FEATURES)
PROTOCOL_FEATURES = tuple(f"protocol__{name}" for name in PROTOCOL_VECTOR_CATEGORIES)
FEATURE_NAMES = (*NUMERIC_FEATURES, *MISSING_INDICATOR_FEATURES, *PROTOCOL_FEATURES)


@dataclass(frozen=True)
class ProcessedFeatureVector:
    """Vecteur numérique fixe, avec son ordre de colonnes et sa version."""

    preprocessing_version: str
    feature_names: tuple[str, ...]
    values: tuple[float, ...]


def preprocess_features(
    features: FlowFeatureContract | Mapping[str, object],
) -> ProcessedFeatureVector:
    """Valide le contrat et le transforme en un vecteur de 17 nombres finis."""
    if isinstance(features, Mapping):
        contract = FlowFeatureContract.from_mapping(features)
    elif isinstance(features, FlowFeatureContract):
        contract = FlowFeatureContract.from_mapping(features.to_mapping())
    else:
        raise ValueError("Les features doivent respecter le contrat ai-soc-flow-v1.")

    if contract.contract != FEATURE_CONTRACT:
        raise ValueError(f"Le contrat doit être exactement {FEATURE_CONTRACT}.")

    numeric_values: list[float] = []
    missing_values: list[float] = []
    for name in NUMERIC_FEATURES:
        value = getattr(contract, name)
        if value is None:
            numeric_values.append(0.0)
            missing_values.append(1.0)
        else:
            numeric = float(value)
            numeric_values.append(0.0 if numeric == 0.0 else numeric)
            missing_values.append(0.0)

    protocol = contract.protocol
    if protocol is None:
        protocol_category = "missing"
    else:
        normalized_protocol = protocol.strip().lower()
        protocol_category = normalized_protocol if normalized_protocol in PROTOCOL_CATEGORIES else "unknown"

    protocol_values = [1.0 if category == protocol_category else 0.0 for category in PROTOCOL_VECTOR_CATEGORIES]
    values = (*numeric_values, *missing_values, *protocol_values)
    return ProcessedFeatureVector(
        preprocessing_version=PREPROCESSING_VERSION,
        feature_names=FEATURE_NAMES,
        values=values,
    )


def adapt_network_flow_event(event: Mapping[str, object]) -> FlowFeatureContract:
    """Adapte un événement normalisé sans copier IP, texte libre ou identifiants."""
    if not isinstance(event, Mapping):
        raise ValueError("L'événement normalisé doit être un objet.")
    if event.get("profile") != "network-flow-v1" or event.get("kind") != "network_flow":
        raise ValueError("Seuls les événements du profil network-flow-v1 sont acceptés.")

    source = _nested_object(event, "source")
    flow = _nested_object(event, "flow")
    payload = {
        "contract": FEATURE_CONTRACT,
        "source_port": source.get("port"),
        "destination_port": _nested_object(event, "destination").get("port"),
        "bytes": flow.get("bytes"),
        "packets": flow.get("packets"),
        "duration_ms": flow.get("durationMs"),
        "protocol": event.get("protocol"),
    }
    return FlowFeatureContract.from_mapping(payload)


def _nested_object(event: Mapping[str, object], field_name: str) -> Mapping[str, object]:
    value = event.get(field_name)
    if value is None:
        return {}
    if not isinstance(value, Mapping):
        raise ValueError(f"{field_name} doit être un objet ou être absent.")
    return value
