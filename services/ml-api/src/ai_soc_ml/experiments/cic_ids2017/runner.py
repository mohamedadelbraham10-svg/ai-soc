"""Local-only CIC-IDS2017 experiment orchestration and isolated artifact output."""

from __future__ import annotations

import argparse
import csv
from fractions import Fraction
from importlib.metadata import PackageNotFoundError, version
import json
import math
from pathlib import Path
import platform
import sys
from typing import Any

import joblib
import sklearn

from .dataset import (
    DEFAULT_MAX_EXCLUSION_RATE,
    DatasetValidationError,
    EXPECTED_CIC_FILES,
    EXPECTED_DAYS,
    CicFlowRecord,
    load_cic_csvs,
    partition_by_day,
)
from .evaluation import (
    DEFAULT_MAX_FPR,
    EXPERIMENT_PARAMETERS,
    evaluate_at_threshold,
    feature_fingerprints,
    feature_collision_report,
    score_records,
    select_threshold,
    threshold_candidates,
    train_experimental_model,
    no_alert_baseline,
)

_RECORDED_DISTRIBUTIONS = (
    "scikit-learn",
    "numpy",
    "scipy",
    "joblib",
    "narwhals",
    "threadpoolctl",
    "cloudpickle",
    "fastapi",
    "uvicorn",
    "pytest",
    "httpx2",
)
EXPERIMENTS_DIRECTORY = Path(__file__).resolve().parents[4] / "experiments"
LABEL_CONFLICT_SCOPE_BY_DAY = {
    EXPECTED_DAYS[0]: "train",
    EXPECTED_DAYS[1]: "validation",
    EXPECTED_DAYS[2]: "validation",
    EXPECTED_DAYS[3]: "test",
    EXPECTED_DAYS[4]: "test",
}


def _dependency_versions() -> dict[str, str | None]:
    versions: dict[str, str | None] = {}
    for distribution in _RECORDED_DISTRIBUTIONS:
        try:
            versions[distribution] = version(distribution)
        except PackageNotFoundError:
            versions[distribution] = None
    return versions


def _write_json(path: Path, payload: dict[str, Any]) -> None:
    path.write_text(json.dumps(payload, indent=2, sort_keys=True, allow_nan=False) + "\n", encoding="utf-8")


def _write_candidates(path: Path, rows: list[dict[str, Any]]) -> None:
    if not rows:
        return
    with path.open("w", encoding="utf-8", newline="") as output:
        writer = csv.DictWriter(output, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def _validate_max_fpr(value: float) -> float:
    if value is None or not math.isfinite(value) or not 0.0 <= value <= DEFAULT_MAX_FPR:
        raise ValueError(f"max_fpr doit être compris entre 0 et {DEFAULT_MAX_FPR} inclus.")
    return value


def _parse_max_fpr(value: str) -> float:
    try:
        return _validate_max_fpr(float(value))
    except ValueError as error:
        raise argparse.ArgumentTypeError(str(error)) from error


def _partition_report(partitions: dict[str, list[CicFlowRecord]]) -> dict[str, Any]:
    return {
        name: {
            "rows": len(records),
            "days": sorted({record.timestamp.date().isoformat() for record in records}),
        }
        for name, records in partitions.items()
    }


def _restrict_label_diagnostics_to_development_days(data_report: dict[str, Any]) -> None:
    """Keep test-label-derived ingestion diagnostics out of pre-test reports."""
    development_end = EXPECTED_DAYS[2]

    def is_development_occurrence(occurrence: dict[str, Any]) -> bool:
        expected_day = EXPECTED_CIC_FILES.get(occurrence["file"])
        return expected_day is not None and expected_day <= development_end

    development_duplicate_groups = []
    for group in data_report["duplicate_groups"]:
        occurrences = [
            occurrence
            for occurrence in group["occurrences"]
            if is_development_occurrence(occurrence)
        ]
        if len(occurrences) < 2:
            continue
        labels = sorted(
            {
                occurrence["label"]
                for occurrence in occurrences
                if occurrence["label"] is not None
            }
        )
        development_duplicate_groups.append(
            {
                **group,
                "occurrences": occurrences,
                "labels": labels,
                "label_conflict": len(labels) > 1,
            }
        )

    development_raw_duplicate_groups = []
    for group in data_report["raw_duplicate_groups"]:
        occurrences = [
            occurrence
            for occurrence in group["occurrences"]
            if is_development_occurrence(occurrence)
        ]
        if len(occurrences) >= 2:
            development_raw_duplicate_groups.append(
                {**group, "occurrences": occurrences}
            )

    data_report["duplicate_groups"] = development_duplicate_groups
    data_report["duplicate_group_count"] = len(development_duplicate_groups)
    data_report["duplicate_rows_count"] = sum(
        len(group["occurrences"]) - 1 for group in development_duplicate_groups
    )
    data_report["raw_duplicate_groups"] = development_raw_duplicate_groups
    data_report["raw_duplicate_group_count"] = len(development_raw_duplicate_groups)
    data_report["raw_duplicate_rows_count"] = sum(
        len(group["occurrences"]) - 1 for group in development_raw_duplicate_groups
    )
    data_report["label_conflict_group_count"] = sum(
        group["label_conflict"] for group in development_duplicate_groups
    )
    for file_name, quality in data_report["per_file_quality"].items():
        if EXPECTED_CIC_FILES[file_name] > development_end:
            quality.pop("missing_label_rows", None)
            quality.pop("unknown_label_rows", None)
            quality["label_diagnostics_status"] = "withheld_until_final_test_evaluation"
    data_report["label_diagnostics_scope"] = (
        "Train and validation only before test evaluation; test label diagnostics are withheld."
    )


def _supervised_records(records: list[CicFlowRecord]) -> list[CicFlowRecord]:
    return [record for record in records if record.is_attack is not None and not record.label_conflict]


def _training_records(records: list[CicFlowRecord]) -> list[CicFlowRecord]:
    """Keep the first row for each exact non-Label fingerprint, independent of labels."""
    seen: set[str] = set()
    representatives = []
    for record in records:
        if record.non_label_fingerprint not in seen:
            seen.add(record.non_label_fingerprint)
            representatives.append(record)
    return representatives


def _supervised_summary(records: list[CicFlowRecord]) -> dict[str, Any]:
    evaluable = _supervised_records(records)
    labels = [record.label for record in evaluable if record.label is not None]
    return {
        "rows_evaluable": len(evaluable),
        "rows_with_unambiguous_labels": len(evaluable),
        "rows_without_label": sum(record.label is None and not record.label_conflict for record in records),
        "rows_with_unknown_label": sum(
            record.label is not None and record.is_attack is None and not record.label_conflict
            for record in records
        ),
        "rows_with_label_conflict": sum(record.label_conflict for record in records),
        "rows_missing_labels": sum(record.label is None and not record.label_conflict for record in records),
        "rows_with_conflicting_labels": sum(record.label_conflict for record in records),
        "label_counts": {label: labels.count(label) for label in sorted(set(labels))},
    }


def _sensitivity_partition_report(
    records: list[CicFlowRecord],
    contradictory_fingerprints: set[str],
    *,
    threshold: float | None,
    scores: Any | None,
    scored_records: list[CicFlowRecord] | None,
    metrics_before_filter: dict[str, Any] | None,
    not_evaluated_reason: str | None = None,
) -> dict[str, Any]:
    fingerprints = feature_fingerprints(records)
    if len(fingerprints) != len(records):
        raise RuntimeError("Les empreintes de features ne sont pas alignées avec les lignes.")
    rows = list(zip(records, fingerprints, strict=True))
    evaluable_rows = [
        (record, fingerprint)
        for record, fingerprint in rows
        if record.is_attack is not None and not record.label_conflict
    ]
    expected_evaluable = _supervised_records(records)
    if len(evaluable_rows) != len(expected_evaluable) or any(
        row[0] is not expected for row, expected in zip(evaluable_rows, expected_evaluable, strict=True)
    ):
        raise RuntimeError("La population supervisée n'est pas alignée avec les lignes sources.")
    if scores is not None and len(scores) != len(evaluable_rows):
        raise RuntimeError("Les scores principaux ne sont pas alignés avec les lignes évaluables.")
    if scores is None and scored_records is not None:
        raise RuntimeError("Des lignes scorées sont fournies sans scores correspondants.")
    if scores is not None and (
        scored_records is None
        or len(scored_records) != len(evaluable_rows)
        or any(
            scored is not expected
            for scored, expected in zip(scored_records, expected_evaluable, strict=True)
        )
    ):
        raise RuntimeError("Les scores ne correspondent pas à l'ordre des lignes évaluables.")

    filtered_records = [
        record
        for record, fingerprint in rows
        if fingerprint not in contradictory_fingerprints
    ]
    filtered_evaluable_rows = [
        (record, fingerprint)
        for record, fingerprint in evaluable_rows
        if fingerprint not in contradictory_fingerprints
    ]
    before_summary = _supervised_summary(records)
    after_summary = _supervised_summary(filtered_records)

    def class_counts(
        population: list[CicFlowRecord],
        evaluable: list[CicFlowRecord],
    ) -> dict[str, int | float | None]:
        benign = sum(record.is_attack is False for record in evaluable)
        attack = sum(record.is_attack is True for record in evaluable)
        total = benign + attack
        return {
            "rows_evaluable": total,
            "support_benign": benign,
            "support_attack": attack,
            "attack_prevalence": attack / total if total else None,
            "rows_without_label": sum(
                record.label is None and not record.label_conflict for record in population
            ),
            "rows_with_unknown_label": sum(
                record.label is not None and record.is_attack is None and not record.label_conflict
                for record in population
            ),
            "rows_with_label_conflict": sum(record.label_conflict for record in population),
        }

    before_counts = class_counts(records, expected_evaluable)
    after_evaluable = [record for record, _ in filtered_evaluable_rows]
    after_counts = class_counts(filtered_records, after_evaluable)
    groups_present = {
        fingerprint
        for _, fingerprint in rows
        if fingerprint in contradictory_fingerprints
    }
    occurrence_count = sum(fingerprint in contradictory_fingerprints for _, fingerprint in rows)
    excluded_evaluable_count = len(evaluable_rows) - len(filtered_evaluable_rows)

    metrics_after_filter = None
    metric_note = None
    if scores is None or threshold is None:
        metric_note = not_evaluated_reason or "Aucun score n'est disponible pour cette partition."
    else:
        filtered_scores = [
            score
            for (_, fingerprint), score in zip(evaluable_rows, scores, strict=True)
            if fingerprint not in contradictory_fingerprints
        ]
        filtered_labels = [
            bool(record.is_attack)
            for record, _ in filtered_evaluable_rows
        ]
        if len(filtered_scores) != len(filtered_labels):
            raise RuntimeError("Les scores et labels filtrés ne sont pas alignés.")
        metrics_after_filter = evaluate_at_threshold(
            filtered_labels,
            filtered_scores,
            threshold,
        )

    return {
        "contradictory_groups_present": len(groups_present),
        "occurrences_in_contradictory_groups": occurrence_count,
        "supervised_occurrences_excluded": excluded_evaluable_count,
        "before_filter": {
            **before_counts,
            "label_eligibility_counts": before_summary,
            "metrics": metrics_before_filter,
            "metrics_status": (
                "not_evaluated"
                if metrics_before_filter is None
                else "calculated"
            ),
            "undefined_metrics": (
                sorted(key for key, value in metrics_before_filter.items() if value is None)
                if metrics_before_filter is not None
                else []
            ),
        },
        "after_filter": {
            **after_counts,
            "label_eligibility_counts": after_summary,
            "metrics": metrics_after_filter,
            "metrics_status": (
                "not_evaluated" if metrics_after_filter is None else "calculated"
            ),
            "undefined_metrics": (
                sorted(key for key, value in metrics_after_filter.items() if value is None)
                if metrics_after_filter is not None
                else []
            ),
        },
        "metrics_note": metric_note,
    }


def _contradictory_feature_fingerprints(
    records: list[CicFlowRecord],
) -> set[str]:
    fingerprints = feature_fingerprints(records)
    labels_by_fingerprint: dict[str, set[str]] = {}
    for record, fingerprint in zip(records, fingerprints, strict=True):
        labels = labels_by_fingerprint.setdefault(fingerprint, set())
        labels.update(record.label_conflict_labels)
        if record.label is not None:
            labels.add(record.label)
    return {
        fingerprint
        for fingerprint, labels in labels_by_fingerprint.items()
        if len(labels) > 1
    }


def _collision_sensitivity_report(
    train_records: list[CicFlowRecord],
    validation_records: list[CicFlowRecord],
    collision_report: dict[str, Any],
    *,
    validation_scores: Any,
    threshold: float,
    validation_metrics: dict[str, Any],
) -> dict[str, Any]:
    contradictory_fingerprints_by_partition = {
        "train": _contradictory_feature_fingerprints(train_records),
        "validation": _contradictory_feature_fingerprints(validation_records),
    }
    validation_scored_records = _supervised_records(validation_records)
    return {
        "purpose": "Secondary validation-only descriptive sensitivity analysis; it does not replace the primary evaluation or select a model or threshold.",
        "group_definition": "Exact SHA-256 of the 17 float64 values produced by shared preprocessing; a group is contradictory when it contains more than one distinct non-missing normalized label.",
        "identification_scope_note": "Contradictory groups are identified independently within train and validation; labels never cross partition boundaries, and test records and labels are excluded.",
        "exclusion_rule": "All occurrences of identified contradictory feature-vector groups are excluded only from secondary train and validation summaries and validation metrics. Source records, labels, partitions, and unsupervised fit data are unchanged.",
        "threshold_policy": "Reuse the threshold selected exclusively on the primary validation population; no recalibration is performed.",
        "contradictory_group_count_by_partition": {
            name: len(fingerprints)
            for name, fingerprints in contradictory_fingerprints_by_partition.items()
        },
        "cross_partition_collision_diagnostic_count": sum(
            group["contradictory_labels"] and len(group["partitions"]) > 1
            for group in collision_report["groups"]
        ),
        "partitions": {
            "train": _sensitivity_partition_report(
                train_records,
                contradictory_fingerprints_by_partition["train"],
                threshold=None,
                scores=None,
                scored_records=None,
                metrics_before_filter=None,
                not_evaluated_reason="Non calculées pour le train ; aucun score d'entraînement n'est produit.",
            ),
            "validation": _sensitivity_partition_report(
                validation_records,
                contradictory_fingerprints_by_partition["validation"],
                threshold=threshold,
                scores=validation_scores,
                scored_records=validation_scored_records,
                metrics_before_filter=validation_metrics,
            ),
        },
    }


def run_experiment(
    input_path: str | Path,
    output_dir: str | Path,
    *,
    max_fpr: float = DEFAULT_MAX_FPR,
    max_exclusion_rate: float = DEFAULT_MAX_EXCLUSION_RATE,
    preflight_only: bool = False,
) -> dict[str, Any]:
    """Run local CIC CSVs after quality preflight; training membership never uses labels."""
    if not math.isfinite(max_exclusion_rate) or not 0.0 <= max_exclusion_rate <= 1.0:
        raise ValueError("max_exclusion_rate doit être défini dans [0, 1].")
    _validate_max_fpr(max_fpr)
    destination = Path(output_dir).expanduser().resolve()
    service_root = Path(__file__).resolve().parents[4]
    production_models = (service_root / "models").resolve()
    experiments_directory = EXPERIMENTS_DIRECTORY.resolve()
    if destination == production_models or production_models in destination.parents:
        raise ValueError("Les artefacts expérimentaux ne peuvent pas être écrits dans models/.")
    if destination == experiments_directory or experiments_directory not in destination.parents:
        raise ValueError("Les artefacts expérimentaux doivent être écrits dans un nouveau sous-dossier de experiments/.")
    if destination.exists():
        raise FileExistsError(f"Le répertoire de sortie existe déjà : {destination}")
    destination.mkdir(parents=True)

    try:
        records, data_report = load_cic_csvs(
            input_path,
            label_conflict_scope_by_day=LABEL_CONFLICT_SCOPE_BY_DAY,
        )
    except DatasetValidationError as error:
        data_report = {
            "dataset": "CIC-IDS2017",
            "status": "stopped_preflight_invalid_local_input",
            "input_path": str(Path(input_path).expanduser()),
            "max_exclusion_rate": max_exclusion_rate,
            "max_fpr": max_fpr,
            "reason": str(error),
        }
        _write_json(destination / "preflight.json", data_report)
        _write_json(destination / "report.json", data_report)
        return data_report
    _restrict_label_diagnostics_to_development_days(data_report)
    data_report["runtime"] = {
        "python": sys.version,
        "platform": platform.platform(),
        "dependencies": _dependency_versions(),
    }
    missing_days = sorted(day.isoformat() for day in set(EXPECTED_DAYS) - {row.timestamp.date() for row in records})
    data_report["missing_expected_days"] = missing_days
    data_report["max_fpr"] = max_fpr
    data_report["quality_gate"] = {
        "max_exclusion_rate": max_exclusion_rate,
        "observed_exclusion_rate": data_report["quality_exclusion_rate"],
        "files_exceeding_max_exclusion_rate": sorted(
            file_name
            for file_name, file_quality in data_report["per_file_quality"].items()
            if file_quality["exclusion_rate"] > max_exclusion_rate
        ),
        "default_is_technical_not_scientifically_validated": True,
    }
    if missing_days:
        data_report["status"] = "stopped_preflight_missing_days"
        _write_json(destination / "preflight.json", data_report)
        _write_json(destination / "report.json", data_report)
        return data_report
    if (
        data_report["quality_exclusion_rate"] > max_exclusion_rate
        or data_report["quality_gate"]["files_exceeding_max_exclusion_rate"]
    ):
        data_report["status"] = "stopped_preflight_exclusion_rate_exceeded"
        _write_json(destination / "preflight.json", data_report)
        _write_json(destination / "report.json", data_report)
        return data_report

    partitions = partition_by_day(records)
    data_report["partitions"] = _partition_report(partitions)
    diagnostic_partitions = {
        "train": partitions["train"],
        "validation": partitions["validation"],
    }
    data_report["feature_collision_analysis"] = feature_collision_report(diagnostic_partitions)
    data_report["preflight_status"] = "passed"
    data_report["status"] = "preflight_passed_training_not_started"
    _write_json(destination / "preflight.json", data_report)
    if preflight_only:
        _write_json(destination / "report.json", data_report)
        return data_report

    data_report["status"] = "training_and_validation_in_progress"
    training_records = _training_records(partitions["train"])
    estimator = train_experimental_model(training_records)
    validation_records = _supervised_records(partitions["validation"])
    data_report["validation_supervised_data"] = _supervised_summary(partitions["validation"])
    metadata: dict[str, Any] = {
        "experiment": "CIC-IDS2017",
        "feature_contract_version": "ai-soc-flow-v1",
        "preprocessing_version": "ai-soc-flow-v1",
        "feature_names": list(__import__("ai_soc_ml.preprocessing", fromlist=["FEATURE_NAMES"]).FEATURE_NAMES),
        "parameters": dict(EXPERIMENT_PARAMETERS),
        "training_days": [EXPECTED_DAYS[0].isoformat()],
        "training_rows": len(training_records),
        "training_feature_valid_rows_before_deduplication": len(partitions["train"]),
        "labels_used_for_fit": False,
        "training_row_policy": "one representative per exact non-Label fingerprint; all feature-valid training-day rows are eligible, including unlabeled and label-conflict rows",
        "threshold_method": "all distinct validation score boundaries; maximum exact recall under the exact FPR budget",
        "max_fpr": max_fpr,
        "max_exclusion_rate": max_exclusion_rate,
        "threshold": None,
        "scikit_learn_version": sklearn.__version__,
    }
    artifact: dict[str, Any] = {"metadata": metadata, "estimator": estimator}
    if not validation_records:
        data_report["status"] = "stopped_validation_no_unambiguous_labels_test_not_evaluated"
        metadata["threshold_status"] = "not_selected_no_labeled_validation_rows"
        data_report["baseline_validation"] = no_alert_baseline([])
        joblib.dump(artifact, destination / "cic_ids2017_isolation_forest.joblib", compress=3)
        data_report["experiment_metadata"] = metadata
        _write_json(destination / "report.json", data_report)
        return data_report

    validation_labels = [bool(row.is_attack) for row in validation_records]
    validation_scores = score_records(estimator, validation_records)
    candidates = threshold_candidates(validation_labels, validation_scores)
    _write_candidates(destination / "validation_threshold_candidates.csv", candidates)
    if set(validation_labels) != {False, True}:
        data_report["status"] = "stopped_validation_single_class_test_not_evaluated"
        data_report["validation_candidate_count"] = len(candidates)
        data_report["validation_warning"] = "Les deux classes doivent être présentes pour sélectionner le seuil prévu."
        metadata["threshold_status"] = "not_selected_validation_single_class"
        joblib.dump(artifact, destination / "cic_ids2017_isolation_forest.joblib", compress=3)
        data_report["experiment_metadata"] = metadata
        data_report["baseline_validation"] = no_alert_baseline(validation_labels)
        _write_json(destination / "report.json", data_report)
        return data_report

    try:
        threshold = select_threshold(candidates, max_fpr)
    except ValueError as error:
        data_report["status"] = "stopped_threshold_budget_unsatisfied_test_not_evaluated"
        data_report["threshold_selection_error"] = str(error)
        metadata["threshold_status"] = "not_selected_budget_unsatisfied"
        joblib.dump(artifact, destination / "cic_ids2017_isolation_forest.joblib", compress=3)
        data_report["experiment_metadata"] = metadata
        data_report["baseline_validation"] = no_alert_baseline(validation_labels)
        _write_json(destination / "report.json", data_report)
        return data_report
    validation_metrics = evaluate_at_threshold(validation_labels, validation_scores, threshold)
    validation_fpr = validation_metrics["false_positive_rate"]
    benign_count = validation_metrics["support_benign"]
    false_positive_count = validation_metrics["false_positive_count"]
    fpr_exceeds_budget = (
        validation_fpr is None
        or not benign_count
        or Fraction(false_positive_count, benign_count) > Fraction(str(max_fpr))
    )
    if fpr_exceeds_budget:
        data_report["status"] = "stopped_threshold_fpr_verification_failed_test_not_evaluated"
        data_report["selected_validation_threshold"] = threshold
        data_report["validation_metrics"] = validation_metrics
        data_report["threshold_selection_error"] = "Le seuil choisi ne respecte pas max_fpr sur validation."
        metadata["threshold_status"] = "rejected_validation_fpr_check"
        metadata["threshold"] = None
        joblib.dump(artifact, destination / "cic_ids2017_isolation_forest.joblib", compress=3)
        data_report["experiment_metadata"] = metadata
        data_report["baseline_validation"] = no_alert_baseline(validation_labels)
        _write_json(destination / "report.json", data_report)
        return data_report

    frozen_threshold = threshold
    metadata["threshold"] = frozen_threshold
    metadata["threshold_status"] = "frozen_on_validation_before_test"
    data_report["collision_sensitivity_analysis"] = _collision_sensitivity_report(
        partitions["train"],
        partitions["validation"],
        data_report["feature_collision_analysis"],
        validation_scores=validation_scores,
        threshold=frozen_threshold,
        validation_metrics=validation_metrics,
    )

    test_records = _supervised_records(partitions["test"])
    if not test_records:
        data_report["status"] = "completed_test_without_unambiguous_labels"
        data_report["test_warning"] = "Aucune ligne de test ne possède un label supervisé non contradictoire."
        data_report["test_supervised_data"] = _supervised_summary(partitions["test"])
        data_report["validation_metrics"] = validation_metrics
        data_report["baseline_validation"] = no_alert_baseline(validation_labels)
        data_report["test_metrics"] = None
        data_report["baseline_test"] = no_alert_baseline([])
        joblib.dump(artifact, destination / "cic_ids2017_isolation_forest.joblib", compress=3)
        data_report["experiment_metadata"] = metadata
        _write_json(destination / "report.json", data_report)
        return data_report

    test_labels = [bool(row.is_attack) for row in test_records]
    test_scores = score_records(estimator, test_records)
    test_metrics = evaluate_at_threshold(test_labels, test_scores, frozen_threshold)
    data_report["test_supervised_data"] = _supervised_summary(partitions["test"])
    test_has_both_classes = set(test_labels) == {False, True}
    data_report["status"] = (
        "completed_temporal_holdout_evaluation"
        if test_has_both_classes
        else "completed_test_metrics_limited_single_class"
    )
    if not test_has_both_classes:
        data_report["test_warning"] = "Le test ne contient qu'une classe ; plusieurs métriques sont non définies."
    data_report["validation_metrics"] = validation_metrics
    data_report["baseline_validation"] = no_alert_baseline(validation_labels)
    data_report["test_metrics"] = test_metrics
    data_report["baseline_test"] = no_alert_baseline(test_labels)
    joblib.dump(artifact, destination / "cic_ids2017_isolation_forest.joblib", compress=3)
    data_report["experiment_metadata"] = metadata
    _write_json(destination / "report.json", data_report)
    return data_report


def main() -> None:
    parser = argparse.ArgumentParser(description="Évaluation locale CIC-IDS2017, isolée du modèle de production.")
    parser.add_argument("--input", required=True, help="CSV local explicite ou dossier contenant les CSV CIC directement")
    parser.add_argument("--output-dir", required=True, help="Nouveau dossier dédié aux artefacts de cette expérience")
    parser.add_argument(
        "--max-fpr",
        type=_parse_max_fpr,
        default=DEFAULT_MAX_FPR,
        help=f"Budget FPR approuvé (défaut {DEFAULT_MAX_FPR}, 0..{DEFAULT_MAX_FPR})",
    )
    parser.add_argument(
        "--max-exclusion-rate",
        type=float,
        default=DEFAULT_MAX_EXCLUSION_RATE,
        help="Taux technique maximal de lignes rejetées (défaut 0.01, non validé scientifiquement)",
    )
    parser.add_argument(
        "--preflight-only",
        action="store_true",
        help="Écrire le rapport de préflight puis s'arrêter avant tout entraînement",
    )
    args = parser.parse_args()
    report = run_experiment(
        args.input,
        args.output_dir,
        max_fpr=args.max_fpr,
        max_exclusion_rate=args.max_exclusion_rate,
        preflight_only=args.preflight_only,
    )
    print(json.dumps({"status": report["status"], "output_dir": str(Path(args.output_dir).resolve())}, indent=2))


if __name__ == "__main__":
    main()