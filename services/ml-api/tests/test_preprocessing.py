import unittest

from ai_soc_ml import (
    FEATURE_NAMES,
    PREPROCESSING_VERSION,
    PROTOCOL_CATEGORIES,
    FlowFeatureContract,
    adapt_network_flow_event,
    preprocess_features,
)
from ai_soc_ml.preprocessing import PROTOCOL_VECTOR_CATEGORIES
from ai_soc_ml.schemas import FEATURE_CONTRACT


def valid_contract(**overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "contract": FEATURE_CONTRACT,
        "source_port": 51514,
        "destination_port": 443,
        "bytes": 1400,
        "packets": 12,
        "duration_ms": 82.5,
        "protocol": "tcp",
    }
    payload.update(overrides)
    return payload


class PreprocessingTests(unittest.TestCase):
    def test_accepts_valid_contract_and_converts_normal_numeric_values(self) -> None:
        vector = preprocess_features(valid_contract())

        self.assertEqual(vector.values[:5], (51514.0, 443.0, 1400.0, 12.0, 82.5))
        self.assertEqual(vector.values[5:10], (0.0,) * 5)
        self.assertEqual(len(vector.values), 17)
        self.assertEqual(vector.feature_names, FEATURE_NAMES)

    def test_missing_numeric_values_are_zero_with_missing_indicators(self) -> None:
        vector = preprocess_features({"contract": FEATURE_CONTRACT})

        self.assertEqual(vector.values[:5], (0.0,) * 5)
        self.assertEqual(vector.values[5:10], (1.0,) * 5)
        self.assertEqual(vector.values[-2:], (0.0, 1.0))

    def test_missing_values_can_be_explicit_nulls(self) -> None:
        vector = preprocess_features(valid_contract(source_port=None, bytes=None, protocol=None))

        self.assertEqual(vector.values[0], 0.0)
        self.assertEqual(vector.values[2], 0.0)
        self.assertEqual(vector.values[5], 1.0)
        self.assertEqual(vector.values[7], 1.0)
        self.assertEqual(vector.values[-1], 1.0)

    def test_known_protocols_use_fixed_one_hot_positions(self) -> None:
        self.assertEqual(PROTOCOL_CATEGORIES, ("tcp", "udp", "icmp", "icmpv6", "other"))
        for index, protocol in enumerate(PROTOCOL_CATEGORIES):
            with self.subTest(protocol=protocol):
                vector = preprocess_features(valid_contract(protocol=protocol))
                self.assertEqual(vector.values[10 + index], 1.0)
                self.assertEqual(sum(vector.values[10:]), 1.0)

    def test_protocol_is_trimmed_and_case_normalized(self) -> None:
        vector = preprocess_features(valid_contract(protocol=" TCP "))

        self.assertEqual(vector.values[10], 1.0)
        self.assertEqual(sum(vector.values[10:]), 1.0)

    def test_unknown_protocol_maps_to_fixed_unknown_category(self) -> None:
        vector = preprocess_features(valid_contract(protocol="custom-protocol"))

        unknown_index = PROTOCOL_VECTOR_CATEGORIES.index("unknown")
        self.assertEqual(vector.values[10 + unknown_index], 1.0)
        self.assertEqual(sum(vector.values[10:]), 1.0)
        self.assertNotIn("custom-protocol", vector.feature_names)
        self.assertNotIn("custom-protocol", vector.values)

    def test_same_input_always_produces_the_same_vector(self) -> None:
        payload = valid_contract(protocol=" UDP ")

        self.assertEqual(preprocess_features(payload), preprocess_features(payload))

    def test_adapter_maps_network_flow_and_excludes_ip_and_text(self) -> None:
        event = {
            "profile": "network-flow-v1",
            "kind": "network_flow",
            "_id": "event-id-secret",
            "importId": "import-id-secret",
            "source": {"ip": "192.0.2.10", "port": 51514},
            "destination": {"ip": "198.51.100.20", "port": 443},
            "flow": {"bytes": 1400, "packets": 12, "durationMs": 82.5},
            "protocol": "tcp",
            "message": "free-text-secret",
        }

        contract = adapt_network_flow_event(event)
        vector = preprocess_features(contract)

        self.assertEqual(contract.source_port, 51514)
        self.assertEqual(contract.destination_port, 443)
        self.assertEqual(contract.bytes, 1400)
        self.assertEqual(contract.packets, 12)
        self.assertEqual(contract.duration_ms, 82.5)
        self.assertEqual(contract.protocol, "tcp")
        self.assertEqual(len(vector.values), 17)
        self.assertTrue(all(isinstance(value, float) for value in vector.values))
        self.assertFalse(any("ip" in name.lower() or "message" in name.lower() for name in vector.feature_names))
        self.assertNotIn("event-id-secret", contract.to_mapping().values())
        self.assertNotIn("free-text-secret", contract.to_mapping().values())

    def test_adapter_rejects_a_different_import_profile(self) -> None:
        with self.assertRaisesRegex(ValueError, "network-flow-v1"):
            adapt_network_flow_event({"profile": "security-event-v1", "kind": "security_event"})

    def test_wrong_contract_and_arbitrary_fields_are_rejected(self) -> None:
        with self.assertRaisesRegex(ValueError, "exactement ai-soc-flow-v1"):
            preprocess_features(valid_contract(contract="ai-soc-flow-v2"))
        with self.assertRaisesRegex(ValueError, "non autorisé"):
            preprocess_features(valid_contract(source_ip="192.0.2.10"))

    def test_preprocessing_version_is_explicit_and_matches_contract(self) -> None:
        vector = preprocess_features(valid_contract())

        self.assertEqual(PREPROCESSING_VERSION, "ai-soc-flow-v1")
        self.assertEqual(vector.preprocessing_version, FEATURE_CONTRACT)

    def test_rejects_invalid_numeric_values(self) -> None:
        invalid_values = (
            {"source_port": True},
            {"source_port": 65536},
            {"bytes": -1},
            {"packets": 1.5},
            {"duration_ms": float("nan")},
            {"duration_ms": -0.1},
        )
        for override in invalid_values:
            with self.subTest(override=override):
                with self.assertRaises(ValueError):
                    FlowFeatureContract.from_mapping(valid_contract(**override))


if __name__ == "__main__":
    unittest.main()
