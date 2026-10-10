import tempfile
import unittest
from pathlib import Path

import numpy as np

from ai_soc_ml import (
    BaselinePredictor,
    DEMO_DATASET_KIND,
    DEMO_DATASET_NAME,
    FEATURE_CONTRACT,
    FEATURE_NAMES,
    MODEL_PARAMETERS,
    MODEL_VERSION,
    PREPROCESSING_VERSION,
    generate_synthetic_demo_flows,
)
from ai_soc_ml.baseline import feature_matrix, load_artifact, save_artifact, train_artifact


class BaselineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.samples = generate_synthetic_demo_flows()
        cls.artifact = train_artifact(cls.samples)

    def test_demo_dataset_is_explicitly_synthetic_and_unlabelled(self) -> None:
        self.assertEqual(DEMO_DATASET_KIND, "SYNTHETIC/DEMO")
        self.assertEqual(DEMO_DATASET_NAME, "synthetic-demo-ai-soc-flow-v1")
        self.assertEqual(len(self.samples), 256)
        self.assertTrue(all("label" not in sample for sample in self.samples))

    def test_training_uses_contract_preprocessing_and_documented_parameters(self) -> None:
        metadata = self.artifact["metadata"]

        self.assertEqual(metadata["feature_contract_version"], FEATURE_CONTRACT)
        self.assertEqual(metadata["preprocessing_version"], PREPROCESSING_VERSION)
        self.assertEqual(metadata["feature_names"], FEATURE_NAMES)
        self.assertEqual(metadata["feature_count"], 17)
        self.assertEqual(metadata["parameters"], MODEL_PARAMETERS)
        self.assertEqual(metadata["training_dataset"]["sample_count"], len(self.samples))
        self.assertFalse(metadata["training_dataset"]["labels_present"])

    def test_saved_model_loads_and_predicts_with_documented_result_format(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            model_path = save_artifact(
                self.artifact,
                Path(directory) / "isolation_forest_ai-soc-flow-v1_v1.joblib",
            )
            predictor = BaselinePredictor.load(model_path)
            result = predictor.predict(self.samples[0])

        self.assertEqual(
            set(result),
            {"model", "feature_contract_version", "preprocessing_version", "result"},
        )
        self.assertEqual(result["model"], {"name": "isolation-forest", "version": MODEL_VERSION})
        self.assertEqual(result["feature_contract_version"], FEATURE_CONTRACT)
        self.assertEqual(result["preprocessing_version"], PREPROCESSING_VERSION)
        self.assertEqual(
            set(result["result"]),
            {"prediction", "label", "anomaly_score", "threshold"},
        )
        self.assertIn(result["result"]["prediction"], (-1, 1))
        self.assertIn(result["result"]["label"], ("normal", "anomaly"))
        self.assertTrue(np.isfinite(result["result"]["anomaly_score"]))
        self.assertTrue(np.isfinite(result["result"]["threshold"]))

    def test_prediction_is_reproducible_after_save_and_reload(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            model_path = save_artifact(self.artifact, Path(directory) / "model.joblib")
            loaded = load_artifact(model_path)
            first = BaselinePredictor(self.artifact).predict(self.samples[12])
            second = BaselinePredictor(loaded).predict(self.samples[12])

        self.assertEqual(first, second)

    def test_retraining_same_data_and_seed_reproduces_scores(self) -> None:
        first = self.artifact["estimator"]
        second = train_artifact(self.samples)["estimator"]
        matrix = feature_matrix(self.samples)

        np.testing.assert_array_equal(first.predict(matrix), second.predict(matrix))
        np.testing.assert_array_equal(first.decision_function(matrix), second.decision_function(matrix))

    def test_normal_example_and_extreme_example_follow_anomaly_threshold(self) -> None:
        estimator = self.artifact["estimator"]
        normal_sample = next(
            sample
            for sample in self.samples
            if estimator.predict(feature_matrix([sample]))[0] == 1
        )
        predictor = BaselinePredictor(self.artifact)
        normal_result = predictor.predict(normal_sample)["result"]
        anomalous_result = predictor.predict(
            {
                "contract": FEATURE_CONTRACT,
                "source_port": 0,
                "destination_port": 65535,
                "bytes": 2_000_000_000,
                "packets": 2_000_000,
                "duration_ms": 0.000001,
                "protocol": "unknown-protocol-for-demo",
            }
        )["result"]

        self.assertEqual(normal_result["label"], "normal")
        self.assertEqual(anomalous_result["label"], "anomaly")
        self.assertEqual(
            normal_result["anomaly_score"],
            -float(estimator.score_samples(feature_matrix([normal_sample]))[0]),
        )
        self.assertEqual(normal_result["threshold"], -float(estimator.offset_))
        self.assertLessEqual(normal_result["anomaly_score"], normal_result["threshold"])
        self.assertGreater(anomalous_result["anomaly_score"], anomalous_result["threshold"])

    def test_ip_addresses_and_free_text_are_not_accepted_as_features(self) -> None:
        payload = dict(self.samples[0])
        payload["source_ip"] = "192.0.2.10"
        with self.assertRaisesRegex(ValueError, "non autorisé"):
            BaselinePredictor(self.artifact).predict(payload)

        payload = dict(self.samples[0])
        payload["message"] = "free-text-secret"
        with self.assertRaisesRegex(ValueError, "non autorisé"):
            BaselinePredictor(self.artifact).predict(payload)

    def test_training_rejects_too_small_a_dataset(self) -> None:
        with self.assertRaisesRegex(ValueError, "Au moins 16"):
            train_artifact(self.samples[:15])


if __name__ == "__main__":
    unittest.main()
