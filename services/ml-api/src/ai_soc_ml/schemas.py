"""Schéma strict du contrat d'entrée ai-soc-flow-v1."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
import math

FEATURE_CONTRACT = "ai-soc-flow-v1"
FEATURE_FIELDS = (
    "source_port",
    "destination_port",
    "bytes",
    "packets",
    "duration_ms",
    "protocol",
)
ALLOWED_CONTRACT_FIELDS = frozenset(("contract", *FEATURE_FIELDS))


def _as_finite_float(value: int | float, field_name: str) -> float:
    try:
        converted = float(value)
    except (OverflowError, ValueError) as error:
        raise ValueError(f"{field_name} doit être représentable comme un nombre fini.") from error
    if not math.isfinite(converted):
        raise ValueError(f"{field_name} doit être un nombre fini.")
    return converted


def _optional_integer(
    value: object,
    field_name: str,
    *,
    minimum: int,
    maximum: int | None = None,
) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{field_name} doit être un entier ou null.")
    if value < minimum or (maximum is not None and value > maximum):
        if maximum is None:
            raise ValueError(f"{field_name} doit être supérieur ou égal à {minimum}.")
        raise ValueError(f"{field_name} doit être compris entre {minimum} et {maximum}.")
    _as_finite_float(value, field_name)
    return value


def _optional_duration(value: object) -> float | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("duration_ms doit être un nombre ou null.")
    converted = _as_finite_float(value, "duration_ms")
    if converted < 0:
        raise ValueError("duration_ms doit être supérieur ou égal à 0.")
    return converted


@dataclass(frozen=True)
class FlowFeatureContract:
    """Les six features brutes autorisées par ai-soc-flow-v1."""

    source_port: int | None = None
    destination_port: int | None = None
    bytes: int | None = None
    packets: int | None = None
    duration_ms: float | None = None
    protocol: str | None = None

    contract: str = FEATURE_CONTRACT

    @classmethod
    def from_mapping(cls, payload: Mapping[str, object]) -> FlowFeatureContract:
        if not isinstance(payload, Mapping):
            raise ValueError("Le contrat ML doit être un objet à clés textuelles.")

        unexpected = set(payload.keys()) - ALLOWED_CONTRACT_FIELDS
        if unexpected:
            names = ", ".join(sorted(repr(key) for key in unexpected))
            raise ValueError(f"Champ(s) non autorisé(s) dans le contrat ML : {names}.")

        if payload.get("contract") != FEATURE_CONTRACT:
            raise ValueError(f"Le contrat doit être exactement {FEATURE_CONTRACT}.")

        protocol = payload.get("protocol")
        if protocol is not None and not isinstance(protocol, str):
            raise ValueError("protocol doit être une chaîne ou null.")

        return cls(
            source_port=_optional_integer(payload.get("source_port"), "source_port", minimum=0, maximum=65535),
            destination_port=_optional_integer(
                payload.get("destination_port"), "destination_port", minimum=0, maximum=65535
            ),
            bytes=_optional_integer(payload.get("bytes"), "bytes", minimum=0),
            packets=_optional_integer(payload.get("packets"), "packets", minimum=0),
            duration_ms=_optional_duration(payload.get("duration_ms")),
            protocol=protocol,
        )

    def to_mapping(self) -> dict[str, str | int | float | None]:
        """Sérialise seulement le contrat versionné et ses six features."""
        return {
            "contract": self.contract,
            "source_port": self.source_port,
            "destination_port": self.destination_port,
            "bytes": self.bytes,
            "packets": self.packets,
            "duration_ms": self.duration_ms,
            "protocol": self.protocol,
        }
