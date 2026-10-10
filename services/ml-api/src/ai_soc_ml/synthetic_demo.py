"""Deterministic development data, explicitly synthetic and without labels."""

from __future__ import annotations

import random

from .schemas import FEATURE_CONTRACT

DEMO_DATASET_NAME = "synthetic-demo-ai-soc-flow-v1"
DEMO_DATASET_KIND = "SYNTHETIC/DEMO"
DEMO_DATASET_SEED = 20260928
DEMO_SAMPLE_COUNT = 256

_DESTINATION_PORTS = (443, 443, 443, 80, 80, 53, 53, 22, 123, 8080, 25)


def generate_synthetic_demo_flows(
    count: int = DEMO_SAMPLE_COUNT,
    *,
    seed: int = DEMO_DATASET_SEED,
) -> list[dict[str, object]]:
    """Generate deterministic example flow contracts; no real or Mongo data is read."""
    if isinstance(count, bool) or not isinstance(count, int) or count < 1:
        raise ValueError("count doit être un entier strictement positif.")
    if isinstance(seed, bool) or not isinstance(seed, int):
        raise ValueError("seed doit être un entier.")

    rng = random.Random(seed)
    flows: list[dict[str, object]] = []
    for _ in range(count):
        destination_port = rng.choice(_DESTINATION_PORTS)
        if destination_port in (53, 123):
            protocol = "udp"
        elif rng.random() < 0.01:
            protocol = "icmpv6" if rng.random() < 0.5 else "icmp"
        else:
            protocol = "tcp"

        packets = max(1, int(rng.lognormvariate(2.4, 0.65)))
        bytes_count = max(1, int(packets * rng.lognormvariate(6.15, 0.35)))
        duration_ms = round(max(0.1, rng.lognormvariate(3.6, 0.75)), 3)
        flows.append(
            {
                "contract": FEATURE_CONTRACT,
                "source_port": rng.randint(49152, 65535),
                "destination_port": destination_port,
                "bytes": bytes_count,
                "packets": packets,
                "duration_ms": duration_ms,
                "protocol": protocol,
            }
        )
    return flows
