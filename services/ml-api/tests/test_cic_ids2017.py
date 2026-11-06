import csv
from contextlib import redirect_stderr
from dataclasses import replace
from datetime import date, datetime
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from ai_soc_ml.experiments.cic_ids2017 import (
    CicFlowRecord,
    DatasetValidationError,
    evaluate_at_threshold,
    feature_matrix,
    load_cic_csvs,
    partition_by_day,
    score_records,
    select_threshold,
    threshold_candidates,
    train_experimental_model,
)
from ai_soc_ml.experiments.cic_ids2017.evaluation import feature_collision_report, no_alert_baseline
from ai_soc_ml.experiments.cic_ids2017.dataset import (
    RECOGNIZED_ATTACK_LABELS,
    _parse_timestamp,
    load_cic_csvs,
    TimestampValidationError,
)
from ai_soc_ml.experiments.cic_ids2017.runner import (
    _collision_sensitivity_report,
    _supervised_records,
    _supervised_summary,
    _training_records,
    main,
    run_experiment,
)

CSV_HEADERS = (
    "Flow ID",
    " Source Port ",
    "Destination Port",
    "Source IP",
    "Destination IP",
    "Protocol",
    "Timestamp",
    "Flow Duration",
    "Total Fwd Packets",
    "Total Backward Packets",
    "Total Length of Fwd Packets",
    "Total Length of Bwd Packets",
    "Label",
)
FILE_FOR_DAY = {
    3: "Monday-WorkingHours.pcap_ISCX.csv",
    4: "Tuesday-WorkingHours.pcap_ISCX.csv",
    5: "Wednesday-workingHours.pcap_ISCX.csv",
    6: "Thursday-WorkingHours-Morning-WebAttacks.pcap_ISCX.csv",
    7: "Friday-WorkingHours-Morning.pcap_ISCX.csv",
}


def make_row(day: int, index: int, label: str = "BENIGN", **overrides: str) -> dict[str, str]:
    row = {
        "Flow ID": f"flow-{day}-{index}",
        " Source Port ": str(50000 + index),
        "Destination Port": "443",
        "Source IP": f"192.0.2.{index % 250 + 1}",
        "Destination IP": "198.51.100.10",
        "Protocol": "6",
        "Timestamp": f"{day:02}/07/2017 09:{index % 60:02}:00 AM",
        "Flow Duration": str(1_000_000 + index * 1000),
        "Total Fwd Packets": str(3 + index % 4),
        "Total Backward Packets": str(2 + index % 3),
        "Total Length of Fwd Packets": str(100 + index * 10),
        "Total Length of Bwd Packets": str(50 + index * 5),
        "Label": label,
    }
    row.update(overrides)
    return row


def write_csv(path: Path, rows: list[dict[str, str]]) -> None:
    with path.open("w", encoding="utf-8-sig", newline="") as output:
        writer = csv.DictWriter(output, fieldnames=CSV_HEADERS)
        writer.writeheader()
        writer.writerows(rows)


def write_daily_csvs(root: Path, rows: list[dict[str, str]]) -> None:
    grouped: dict[int, list[dict[str, str]]] = {}
    for row in rows:
        day = int(row["Timestamp"].split("/", maxsplit=1)[0])
        grouped.setdefault(day, []).append(row)
    for day, day_rows in grouped.items():
        write_csv(root / FILE_FOR_DAY[day], day_rows)


def write_csv_with_delimiter(path: Path, rows: list[dict[str, str]], delimiter: str) -> None:
    with path.open("w", encoding="utf-8-sig", newline="") as output:
        writer = csv.DictWriter(output, fieldnames=CSV_HEADERS, delimiter=delimiter)
        writer.writeheader()
        writer.writerows(rows)


def write_csv_with_blank_records(
    path: Path,
    rows: list[dict[str, str]],
    *,
    blank_records: int,
    physical_blank_records: int = 0,
) -> None:
    headers = (*CSV_HEADERS, *(f"Extra Column {index}" for index in range(72)))
    with path.open("w", encoding="utf-8-sig", newline="") as output:
        writer = csv.DictWriter(output, fieldnames=headers)
        writer.writeheader()
        writer.writerows(rows)
        for index in range(blank_records):
            blank_row = {}
            if index == 0:
                blank_row[headers[0]] = "  "
                blank_row[headers[-1]] = "\t "
            writer.writerow(blank_row)
        for _ in range(physical_blank_records):
            output.write("\n")


class CicIds2017DatasetTests(unittest.TestCase):
    def test_maps_units_directional_sums_protocol_and_excludes_identifiers(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / FILE_FOR_DAY[3]
            row = make_row(
                3,
                0,
                **{
                    "Flow Duration": "1234567",
                    "Total Fwd Packets": "3",
                    "Total Backward Packets": "2",
                    "Total Length of Fwd Packets": "120",
                    "Total Length of Bwd Packets": "80",
                },
            )
            write_csv(path, [row])
            records, _ = load_cic_csvs(path)

        record = records[0]
        self.assertEqual(record.features["source_port"], 50000)
        self.assertEqual(record.features["destination_port"], 443)
        self.assertEqual(record.features["bytes"], 200)
        self.assertEqual(record.features["packets"], 5)
        self.assertEqual(record.features["duration_ms"], 1234.567)
        self.assertEqual(record.features["protocol"], "tcp")
        self.assertEqual(
            set(record.features),
            {"contract", "source_port", "destination_port", "bytes", "packets", "duration_ms", "protocol"},
        )
        self.assertNotIn("Label", record.features)
        self.assertNotIn("Timestamp", record.features)
        self.assertNotIn("Source IP", record.features)
        self.assertEqual(feature_matrix(records).shape, (1, 17))

    def test_protocol_numbers_are_normalized_to_contract_categories(self) -> None:
        expected = {"6": "tcp", "17": "udp", "1": "icmp", "58": "icmpv6", "132": "other"}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / FILE_FOR_DAY[3]
            rows = [make_row(3, index, Protocol=value) for index, value in enumerate(expected)]
            write_csv(path, rows)
            records, _ = load_cic_csvs(path)

        self.assertEqual([record.features["protocol"] for record in records], list(expected.values()))

    def test_missing_values_are_reported_and_directional_totals_remain_missing(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / FILE_FOR_DAY[3]
            write_csv(
                path,
                [make_row(3, 1, **{"Total Length of Bwd Packets": "", " Source Port ": "", "Protocol": ""})],
            )
            records, report = load_cic_csvs(path)

        self.assertIsNone(records[0].features["bytes"])
        self.assertIsNone(records[0].features["source_port"])
        self.assertIsNone(records[0].features["protocol"])
        self.assertEqual(report["missing_values_in_contract"]["bytes"], 1)
        self.assertEqual(report["missing_values_in_contract"]["source_port"], 1)
        self.assertEqual(report["missing_values_in_contract"]["protocol"], 1)

    def test_blank_records_are_counted_separately_from_partially_blank_and_valid_rows(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / FILE_FOR_DAY[3]
            valid_row = make_row(3, 101)
            partial_timestamp_row = make_row(3, 102, Timestamp="  ")
            partial_feature_row = make_row(3, 103, **{" Source Port ": "  "})
            write_csv_with_blank_records(
                path,
                [valid_row, partial_timestamp_row, partial_feature_row],
                blank_records=2,
            )

            records, report = load_cic_csvs(path)

        file_quality = report["per_file_quality"][FILE_FOR_DAY[3]]
        self.assertEqual(len(records), 2)
        self.assertEqual(report["rows_seen"], 5)
        self.assertEqual(report["data_rows_seen"], 3)
        self.assertEqual(report["blank_records"], 2)
        self.assertEqual(report["non_data_rows_by_reason"], {"blank_record": 2})
        self.assertEqual(file_quality["rows_seen"], 5)
        self.assertEqual(file_quality["data_rows_seen"], 3)
        self.assertEqual(file_quality["blank_records"], 2)
        self.assertEqual(file_quality["non_data_rows_by_reason"], {"blank_record": 2})
        self.assertEqual(file_quality["rows_rejected"], 1)
        self.assertEqual(file_quality["exclusions_by_reason"], {"missing_timestamp": 1})
        self.assertNotIn("blank_record", file_quality["exclusions_by_reason"])
        self.assertAlmostEqual(file_quality["exclusion_rate"], 1 / 3)
        self.assertAlmostEqual(report["quality_exclusion_rate"], 1 / 3)
        self.assertEqual(report["missing_values_in_contract"]["source_port"], 1)
        self.assertIsNone(records[1].features["source_port"])

    def test_physical_blank_lines_and_85_empty_fields_are_counted_as_blank_records(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / FILE_FOR_DAY[3]
            write_csv_with_blank_records(
                path,
                [make_row(3, 1)],
                blank_records=2,
                physical_blank_records=2,
            )
            records, report = load_cic_csvs(path)

        self.assertEqual(len(records), 1)
        self.assertEqual(report["blank_records"], 4)
        self.assertEqual(report["data_rows_seen"], 1)
        self.assertEqual(report["non_data_rows_by_reason"], {"blank_record": 4})
        self.assertEqual(report["per_file_quality"][FILE_FOR_DAY[3]]["blank_records"], 4)

    def test_invalid_numeric_rows_and_exact_duplicates_are_counted(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / FILE_FOR_DAY[3]
            duplicate = make_row(3, 1)
            duplicate_conflicting_label = dict(duplicate, Label="PortScan")
            baseline_dir = Path(directory) / "baseline"
            baseline_dir.mkdir()
            baseline_path = baseline_dir / FILE_FOR_DAY[3]
            write_csv(
                path,
                [
                    duplicate,
                    duplicate,
                    duplicate_conflicting_label,
                    make_row(3, 2, **{"Flow Duration": "inf"}),
                    make_row(3, 3, **{"Total Fwd Packets": "-2"}),
                    make_row(3, 4, **{" Source Port ": "65536"}),
                ],
            )
            write_csv(baseline_path, [duplicate])
            records, report = load_cic_csvs(path)
            baseline_records, _ = load_cic_csvs(baseline_path)

        self.assertEqual(len(records), 3)
        self.assertEqual(report["duplicate_rows_count"], 2)
        self.assertEqual(report["label_conflict_group_count"], 1)
        self.assertEqual(report["rows_seen"], 6)
        self.assertEqual(report["rows_rejected"], 3)
        file_report = report["per_file_quality"][FILE_FOR_DAY[3]]
        self.assertEqual(file_report["exclusion_rate"], 0.5)
        self.assertEqual(file_report["exclusion_rate_by_reason"]["invalid_feature:Flow Duration"], 1 / 6)
        self.assertEqual(file_report["duplicate_rate"], 2 / 6)
        self.assertEqual(file_report["exclusions_by_reason"]["invalid_feature:Flow Duration"], 1)
        self.assertEqual(file_report["exclusions_by_reason"]["invalid_feature:Total Fwd Packets"], 1)
        self.assertEqual(file_report["exclusions_by_reason"]["invalid_feature:Source Port"], 1)
        conflict = report["duplicate_groups"][0]
        self.assertTrue(conflict["label_conflict"])
        self.assertEqual(
            [(item["file"], item["row"]) for item in conflict["occurrences"]],
            [(FILE_FOR_DAY[3], 2), (FILE_FOR_DAY[3], 3), (FILE_FOR_DAY[3], 4)],
        )
        self.assertEqual(report["raw_duplicate_group_count"], 1)
        self.assertEqual(report["raw_duplicate_rows_count"], 1)
        self.assertTrue(all(record.label_conflict for record in records))
        self.assertTrue(all(record.label is None for record in records))
        self.assertTrue(all(record.is_attack is None for record in records))
        self.assertEqual(len(_training_records(records)), 1)
        self.assertEqual(feature_matrix(records).shape, (3, 17))
        self.assertTrue(all(vector == feature_matrix(baseline_records)[0].tolist() for vector in feature_matrix(records).tolist()))

    def test_timestamp_accepts_only_documented_cicflowmeter_format(self) -> None:
        self.assertEqual(
            _parse_timestamp("03/07/2017 09:00:00 AM"),
            datetime(2017, 7, 3, 9, 0, 0),
        )
        self.assertEqual(
            _parse_timestamp("3/7/2017 9:00"),
            datetime(2017, 7, 3, 9, 0, 0),
        )
        self.assertEqual(
            _parse_timestamp("04/07/2017 09:00:00"),
            datetime(2017, 7, 4, 9, 0, 0),
        )
        invalid_values = {
            "7/3/2017 9:00:00 AM": "ambiguous_timestamp",
            "07/03/2017 09:00": "ambiguous_timestamp",
            "03/04/2017 09:00": "ambiguous_timestamp",
            "32/07/2017 09:00:00 AM": "invalid_timestamp",
            "01/01/2017 09:00:00 AM": "timestamp_out_of_period",
            "2017-07-03T09:00:00": "unsupported_timestamp_format",
            "": "missing_timestamp",
        }
        for value, reason in invalid_values.items():
            with self.subTest(value=value):
                with self.assertRaises(TimestampValidationError) as raised:
                    _parse_timestamp(value)
                self.assertEqual(raised.exception.reason, reason)

    def test_reads_comma_and_semicolon_csvs_with_observed_timestamp_variants(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            semicolon_path = root / FILE_FOR_DAY[3]
            tuesday_path = root / FILE_FOR_DAY[4]
            wednesday_path = root / FILE_FOR_DAY[5]
            thursday_path = root / FILE_FOR_DAY[6]
            friday_path = root / FILE_FOR_DAY[7]
            write_csv_with_delimiter(
                semicolon_path,
                [make_row(3, 301, Timestamp="3/7/2017 9:00")],
                ";",
            )
            write_csv(tuesday_path, [make_row(4, 401, Timestamp="4/7/2017 09:00:00")])
            write_csv(wednesday_path, [make_row(5, 501, Timestamp="5/7/2017 09:00")])
            write_csv(thursday_path, [make_row(6, 601, Timestamp="6/7/2017 09:00")])
            write_csv(friday_path, [make_row(7, 701, Timestamp="7/7/2017 09:00")])

            records, report = load_cic_csvs(root)

        self.assertEqual(
            sorted(record.timestamp.date() for record in records),
            [datetime(2017, 7, day).date() for day in range(3, 8)],
        )
        self.assertEqual(report["rows_rejected"], 0)
        self.assertEqual(
            {item["name"]: item["delimiter"] for item in report["input_files"]},
            {
                FILE_FOR_DAY[3]: ";",
                FILE_FOR_DAY[4]: ",",
                FILE_FOR_DAY[5]: ",",
                FILE_FOR_DAY[6]: ",",
                FILE_FOR_DAY[7]: ",",
            },
        )
        self.assertEqual(
            report["timestamp_formats_accepted"],
            ["%d/%m/%Y %H:%M", "%d/%m/%Y %H:%M:%S", "%d/%m/%Y %I:%M:%S %p"],
        )

    def test_duplicate_ignored_headers_are_preserved_and_reported(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / FILE_FOR_DAY[3]
            row = make_row(3, 303, Timestamp="3/7/2017 9:00")
            headers = [*CSV_HEADERS, "Fwd Header Length", "Fwd Header Length"]
            values = [row.get(header, "") for header in CSV_HEADERS] + ["123", "456"]
            with path.open("w", encoding="utf-8-sig", newline="") as output:
                writer = csv.writer(output, delimiter=";")
                writer.writerow(headers)
                writer.writerow(values)

            records, report = load_cic_csvs(path)

        self.assertEqual(len(records), 1)
        self.assertEqual(records[0].features["source_port"], 50303)
        self.assertEqual(report["duplicate_header_columns"], {"Fwd Header Length": 2})
        self.assertEqual(
            report["input_files"][0]["duplicate_header_columns"],
            {"Fwd Header Length": 2},
        )
        self.assertIn("Fwd Header Length [duplicate 2]", report["ignored_columns"])

    def test_cp1252_is_selected_only_for_a_file_that_is_not_valid_utf8(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / FILE_FOR_DAY[3]
            row = make_row(3, 304, "Port–Scan", Timestamp="3/7/2017 9:00")
            with path.open("w", encoding="cp1252", newline="") as output:
                writer = csv.DictWriter(output, fieldnames=CSV_HEADERS)
                writer.writeheader()
                writer.writerow(row)

            records, report = load_cic_csvs(path)

        self.assertEqual(len(records), 1)
        self.assertEqual(records[0].label, "PORT-SCAN")
        self.assertIsNone(records[0].is_attack)
        self.assertEqual(report["input_files"][0]["encoding"], "cp1252")

    def test_timestamp_rejections_are_reported_by_file_and_reason(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / FILE_FOR_DAY[3]
            ambiguous_row = make_row(3, 0, Timestamp="7/3/2017 9:00:00 AM")
            rows = [
                ambiguous_row,
                dict(ambiguous_row, Label="PortScan"),
                make_row(3, 2, Timestamp="32/07/2017 09:00:00 AM"),
                make_row(3, 3, Timestamp="01/01/2017 09:00:00 AM"),
                make_row(3, 4, Timestamp="2017-07-03T09:00:00"),
            ]
            write_csv(path, rows)
            records, report = load_cic_csvs(path)

        self.assertEqual(records, [])
        reasons = report["per_file_quality"][FILE_FOR_DAY[3]]["exclusions_by_reason"]
        self.assertEqual(reasons["ambiguous_timestamp"], 2)
        self.assertEqual(reasons["invalid_timestamp"], 1)
        self.assertEqual(reasons["timestamp_out_of_period"], 1)
        self.assertEqual(reasons["unsupported_timestamp_format"], 1)
        self.assertIn("CICFlowMeter", report["timestamp_format_source"])
        self.assertEqual(report["duplicate_group_count"], 1)
        self.assertEqual(report["label_conflict_group_count"], 1)
        self.assertEqual(
            [(row["file"], row["row"]) for row in report["duplicate_groups"][0]["occurrences"]],
            [(FILE_FOR_DAY[3], 2), (FILE_FOR_DAY[3], 3)],
        )

    def test_missing_label_rows_remain_feature_eligible(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            unlabeled_dir = root / "unlabeled"
            labeled_dir = root / "labeled"
            unlabeled_dir.mkdir()
            labeled_dir.mkdir()
            unlabeled_path = unlabeled_dir / FILE_FOR_DAY[3]
            labeled_path = labeled_dir / FILE_FOR_DAY[3]
            unlabeled = make_row(3, 7, Label="")
            write_csv(unlabeled_path, [unlabeled])
            write_csv(labeled_path, [dict(unlabeled, Label="BENIGN")])
            unlabeled_records, report = load_cic_csvs(unlabeled_path)
            labeled_records, _ = load_cic_csvs(labeled_path)

        self.assertEqual(len(unlabeled_records), 1)
        self.assertIsNone(unlabeled_records[0].label)
        self.assertIsNone(unlabeled_records[0].is_attack)
        self.assertEqual(report["per_file_quality"][FILE_FOR_DAY[3]]["missing_label_rows"], 1)
        self.assertEqual(feature_matrix(unlabeled_records).tolist(), feature_matrix(labeled_records).tolist())

    def test_missing_label_column_keeps_valid_rows_for_feature_training(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / FILE_FOR_DAY[3]
            row = make_row(3, 8)
            headers = [header for header in CSV_HEADERS if header != "Label"]
            with path.open("w", encoding="utf-8-sig", newline="") as output:
                writer = csv.DictWriter(output, fieldnames=headers)
                writer.writeheader()
                writer.writerow({key: value for key, value in row.items() if key != "Label"})
            records, report = load_cic_csvs(path)

        self.assertEqual(len(records), 1)
        self.assertIsNone(records[0].label)
        self.assertIsNone(records[0].is_attack)
        self.assertFalse(report["input_files"][0]["label_column_present"])
        self.assertEqual(feature_matrix(records).shape, (1, 17))

    def test_only_explicitly_recognized_labels_are_supervised(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / FILE_FOR_DAY[3]
            write_csv(
                path,
                [
                    make_row(3, 21, " benign "),
                    make_row(3, 22, " dOs hUlK "),
                    make_row(3, 23, "Made-up Attack"),
                    make_row(3, 24, ""),
                ],
            )
            records, report = load_cic_csvs(path)

        by_row = {record.source_row: record for record in records}
        self.assertIn("DOS HULK", RECOGNIZED_ATTACK_LABELS)
        self.assertEqual(by_row[2].label, "BENIGN")
        self.assertIs(by_row[2].is_attack, False)
        self.assertEqual(by_row[3].label, "DOS HULK")
        self.assertIs(by_row[3].is_attack, True)
        self.assertEqual(by_row[4].label, "MADE-UP ATTACK")
        self.assertIsNone(by_row[4].is_attack)
        self.assertIsNone(by_row[5].label)
        self.assertIsNone(by_row[5].is_attack)
        self.assertEqual(report["per_file_quality"][FILE_FOR_DAY[3]]["unknown_label_rows"], 1)
        self.assertEqual(len(_supervised_records(records)), 2)
        self.assertEqual(
            _supervised_summary(records),
            {
                "rows_evaluable": 2,
                "rows_with_unambiguous_labels": 2,
                "rows_without_label": 1,
                "rows_with_unknown_label": 1,
                "rows_with_label_conflict": 0,
                "rows_missing_labels": 1,
                "rows_with_conflicting_labels": 0,
                "label_counts": {"BENIGN": 1, "DOS HULK": 1},
            },
        )
        self.assertEqual(len(_training_records(records)), 4)

    def test_cic_documented_attack_labels_and_dash_variants_are_positive(self) -> None:
        labels = [
            "Bot",
            "DDoS",
            "DoS GoldenEye",
            "DoS Hulk",
            "DoS Slowhttptest",
            "DoS slowloris",
            "FTP-Patator",
            "Heartbleed",
            "Infiltration",
            "PortScan",
            "SSH-Patator",
            "Web Attack - Brute Force",
            "Web Attack - Sql Injection",
            "Web Attack – XSS",
        ]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / FILE_FOR_DAY[3]
            write_csv(path, [make_row(3, 60 + index, f"  {label.lower()}  ") for index, label in enumerate(labels)])
            records, _ = load_cic_csvs(path)

        self.assertEqual(len(RECOGNIZED_ATTACK_LABELS), len(labels))
        self.assertEqual({record.label for record in records}, {label.upper().replace("–", "-") for label in labels})
        self.assertTrue(all(record.is_attack is True for record in records))

    def test_filename_day_mismatch_and_unexpected_filename_are_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            wrong_day_path = root / FILE_FOR_DAY[4]
            write_csv(wrong_day_path, [make_row(3, 31)])
            with self.assertRaisesRegex(DatasetValidationError, "jour attendu"):
                load_cic_csvs(wrong_day_path)
            write_csv(root / "unknown-day.csv", [make_row(3, 32)])
            with self.assertRaisesRegex(DatasetValidationError, "Noms de fichiers CIC"):
                load_cic_csvs(root / "unknown-day.csv")

    def test_report_lists_missing_expected_files_independently_of_missing_days(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for day in range(3, 8):
                write_csv(root / FILE_FOR_DAY[day], [make_row(day, day)])
            _, report = load_cic_csvs(root)

        self.assertEqual(report["missing_expected_files"], sorted({
            "Thursday-WorkingHours-Afternoon-Infilteration.pcap_ISCX.csv",
            "Friday-WorkingHours-Afternoon-PortScan.pcap_ISCX.csv",
            "Friday-WorkingHours-Afternoon-DDos.pcap_ISCX.csv",
        }))
        self.assertEqual(report["timestamp_days"], [
            "2017-07-03",
            "2017-07-04",
            "2017-07-05",
            "2017-07-06",
            "2017-07-07",
        ])

    def test_out_of_period_date_is_rejected_and_missing_day_is_reported(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / FILE_FOR_DAY[3]
            write_csv(path, [make_row(3, 41, Timestamp="13/7/2017 09:00:00")])
            records, report = load_cic_csvs(path)

        self.assertEqual(records, [])
        self.assertEqual(
            report["per_file_quality"][FILE_FOR_DAY[3]]["exclusions_by_reason"],
            {"timestamp_out_of_period": 1},
        )
        with self.assertRaisesRegex(DatasetValidationError, "Journées requises absentes"):
            partition_by_day(
                [
                    CicFlowRecord(
                        features=make_row(3, 1),
                        timestamp=datetime(2017, 7, 3),
                        source_file=FILE_FOR_DAY[3],
                        source_row=2,
                    )
                ]
            )

    def test_duplicate_headers_after_normalization_are_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / FILE_FOR_DAY[3]
            path.write_text("Source Port, Source Port \n1,2\n", encoding="utf-8")
            with self.assertRaisesRegex(DatasetValidationError, "dupliquées"):
                load_cic_csvs(path)

    def test_only_explicit_local_paths_are_read(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(DatasetValidationError):
                load_cic_csvs(Path(directory) / "missing.csv")
            with self.assertRaises(DatasetValidationError):
                load_cic_csvs(directory)

    def test_fixed_temporal_groups_have_disjoint_days(self) -> None:
        records = [
            CicFlowRecord(
                features=make_row(day, index),
                label="BENIGN",
                is_attack=False,
                timestamp=datetime(2017, 7, day, 9, index),
                source_file=f"day-{day}.csv",
                source_row=index + 2,
            )
            for day in range(3, 8)
            for index in range(1)
        ]
        partitions = partition_by_day(records)
        days = {name: {record.timestamp.date() for record in group} for name, group in partitions.items()}

        self.assertEqual(days["train"], {datetime(2017, 7, 3).date()})
        self.assertEqual(days["validation"], {datetime(2017, 7, 4).date(), datetime(2017, 7, 5).date()})
        self.assertEqual(days["test"], {datetime(2017, 7, 6).date(), datetime(2017, 7, 7).date()})
        self.assertFalse(days["train"] & days["validation"])
        self.assertFalse(days["validation"] & days["test"])
        self.assertFalse(days["train"] & days["test"])


class CicIds2017EvaluationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.experiments_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.experiments_directory.cleanup)
        self.experiments_path = Path(self.experiments_directory.name)
        patcher = patch(
            "ai_soc_ml.experiments.cic_ids2017.runner.EXPERIMENTS_DIRECTORY",
            self.experiments_path,
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def output_path(self, name: str) -> Path:
        return self.experiments_path / name

    def test_threshold_metrics_and_single_class_partitions(self) -> None:
        labels = [False, False, True, True]
        candidates = threshold_candidates(labels, [0.1, 0.2, 0.8, 0.9])
        threshold = select_threshold(candidates, max_fpr=0.0)
        result = evaluate_at_threshold(labels, [0.1, 0.2, 0.8, 0.9], threshold)

        self.assertEqual(result["confusion_matrix"]["class_order"], ["BENIGN", "attack"])
        self.assertEqual(result["confusion_matrix"]["matrix"], [[2, 0], [0, 2]])
        self.assertEqual(result["attack_prevalence"], 0.5)
        self.assertEqual(result["total_evaluable"], 4)
        self.assertEqual(result["precision"], 1.0)
        self.assertEqual(result["recall"], 1.0)
        self.assertEqual(result["f1"], 1.0)
        self.assertEqual(result["false_positive_rate"], 0.0)
        self.assertIsNotNone(result["average_precision"])

        benign_only = evaluate_at_threshold([False, False], [0.1, 0.2], 0.15)
        attack_only = evaluate_at_threshold([True, True], [0.8, 0.9], 0.85)
        self.assertIsNone(benign_only["recall"])
        self.assertIsNone(benign_only["average_precision"])
        self.assertIsNone(attack_only["false_positive_rate"])
        self.assertIsNone(attack_only["average_precision"])
        self.assertEqual(no_alert_baseline([False, False, True])["accuracy"], 2 / 3)
        self.assertEqual(no_alert_baseline([False, False, True])["attack_prevalence"], 1 / 3)

    def test_thresholds_cover_every_distinct_validation_score_and_enforce_exact_fpr(self) -> None:
        scores = [0.1, 0.2, 0.3, 0.4]
        candidates = threshold_candidates([False, False, True, True], scores)
        thresholds = {row["threshold"] for row in candidates}
        self.assertTrue({0.1, 0.2, 0.3, 0.4}.issubset(thresholds))
        self.assertEqual(len(thresholds), 5)

        eligible = [
            {
                "threshold": 0.1,
                "false_positive_rate": 0.05,
                "false_positive_count": 1,
                "support_benign": 20,
                "recall": 0.5,
                "precision": 0.5,
            },
            {
                "threshold": 0.2,
                "false_positive_rate": 0.05,
                "false_positive_count": 1,
                "support_benign": 19,
                "recall": 1.0,
                "precision": 1.0,
            },
        ]
        self.assertEqual(select_threshold(eligible, 0.05), 0.1)

    def test_tied_scores_follow_strict_threshold_rule_and_respect_exact_fpr(self) -> None:
        tied_candidates = threshold_candidates([False, False, True], [0.2, 0.2, 0.9])
        all_positive = evaluate_at_threshold(
            [False, False, True],
            [0.2, 0.2, 0.9],
            tied_candidates[0]["threshold"],
        )
        at_tied_score = evaluate_at_threshold([False, False, True], [0.2, 0.2, 0.9], 0.2)
        self.assertEqual(all_positive["confusion_matrix"]["matrix"], [[0, 2], [0, 1]])
        self.assertEqual(all_positive["false_positive_rate"], 1.0)
        self.assertEqual(at_tied_score["confusion_matrix"]["matrix"], [[2, 0], [0, 1]])

        labels = [False] * 20 + [True, True]
        scores = [0.1] * 19 + [0.2, 0.15, 0.4]
        candidates = threshold_candidates(labels, scores)
        threshold = select_threshold(candidates, 0.05)
        metrics = evaluate_at_threshold(labels, scores, threshold)
        self.assertEqual(threshold, 0.1)
        self.assertEqual(metrics["false_positive_count"], 1)
        self.assertEqual(metrics["support_benign"], 20)
        self.assertLessEqual(
            metrics["false_positive_count"] * 100,
            metrics["support_benign"] * 5,
        )

    def test_run_experiment_rejects_fpr_outside_approved_limit(self) -> None:
        invalid_values = (-0.01, 0.05000001, 1.0, 1.1, float("nan"), float("inf"), float("-inf"), None)
        for value in invalid_values:
            with self.subTest(max_fpr=value):
                with self.assertRaisesRegex(ValueError, "entre 0 et 0.05"):
                    run_experiment("unused.csv", self.output_path("invalid-fpr"), max_fpr=value)
        with self.assertRaisesRegex(ValueError, "entre 0 et 0.05"):
            select_threshold([], 0.05000001)

    def test_cli_rejects_invalid_fpr_values(self) -> None:
        for value in ("-0.01", "0.05000001", "1", "1.1", "nan", "inf", "-inf"):
            with self.subTest(max_fpr=value):
                with patch(
                    "ai_soc_ml.experiments.cic_ids2017.runner.sys.argv",
                    [
                        "cic-ids2017",
                        "--input",
                        "unused.csv",
                        "--output-dir",
                        "unused-output",
                        "--max-fpr",
                        value,
                    ],
                ), patch("ai_soc_ml.experiments.cic_ids2017.runner.run_experiment") as experiment:
                    with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                        main()
                experiment.assert_not_called()

    def test_feature_collisions_report_partitions_labels_and_missing_value_vectors(self) -> None:
        first = make_row(
            3,
            51,
            "BENIGN",
            **{
                " Source Port ": "",
                "Protocol": "",
                "Total Length of Bwd Packets": "",
            },
        )
        second = dict(
            first,
            **{
                "Flow ID": "other-id",
                "Source IP": "203.0.113.91",
                "Label": "DoS Hulk",
            },
        )
        third = dict(
            first,
            **{
                "Flow ID": "third-id",
                "Source IP": "203.0.113.92",
                "Timestamp": "4/07/2017 09:51:00 AM",
                "Label": "BENIGN",
            },
        )
        unlabeled = dict(
            first,
            **{
                "Flow ID": "unlabeled-flow",
                "Source IP": "203.0.113.93",
                "Label": "",
            },
        )
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            train_path = root / FILE_FOR_DAY[3]
            validation_path = root / FILE_FOR_DAY[4]
            write_csv(train_path, [first, second, unlabeled])
            write_csv(validation_path, [third])
            train_records, _ = load_cic_csvs(train_path)
            validation_records, _ = load_cic_csvs(validation_path)

        report = feature_collision_report(
            {"train": train_records, "validation": validation_records, "test": []}
        )
        self.assertEqual(feature_matrix(train_records)[0, 5], 1.0)
        self.assertEqual(report["collision_group_count"], 1)
        self.assertEqual(report["duplicate_vector_rows_count"], 3)
        self.assertEqual(report["intra_partition_group_count"], 1)
        self.assertEqual(report["inter_partition_group_count"], 1)
        self.assertEqual(report["contradictory_label_group_count"], 1)
        self.assertEqual(report["inter_partition_pair_group_counts"], {"train__validation": 1})
        group = report["groups"][0]
        self.assertEqual(group["rows_by_partition"], {"train": 3, "validation": 1})
        self.assertEqual(group["labels"], ["BENIGN", "DOS HULK"])
        self.assertEqual(group["rows_without_label"], 0)
        self.assertTrue(group["contradictory_labels"])
        self.assertFalse(report["includes_labels_or_metadata"])
        self.assertNotIn("203.0.113.91", json.dumps(report))
        self.assertNotIn("203.0.113.92", json.dumps(report))
        self.assertNotIn("203.0.113.93", json.dumps(report))

    def test_collision_sensitivity_uses_only_train_and_validation_without_mutating_records(self) -> None:
        def record(
            day: int,
            row: int,
            source_port: int,
            label: str | None,
            is_attack: bool | None,
        ) -> CicFlowRecord:
            return CicFlowRecord(
                features={
                    "contract": "ai-soc-flow-v1",
                    "source_port": source_port,
                    "destination_port": 443,
                    "bytes": 1000 + source_port,
                    "packets": 5,
                    "duration_ms": 10.0,
                    "protocol": "tcp",
                },
                label=label,
                is_attack=is_attack,
                timestamp=datetime(2017, 7, day, 9, row % 60),
                source_file=f"day-{day}.csv",
                source_row=row,
                non_label_fingerprint=f"{day}-{row}",
            )

        partitions = {
            "train": [
                record(3, 2, 50000, "BENIGN", False),
                record(3, 3, 50002, "BENIGN", False),
            ],
            "validation": [
                record(4, 2, 50000, "BENIGN", False),
                record(4, 3, 50002, "BENIGN", False),
                record(4, 4, 50004, "UNKNOWN LABEL", None),
                record(4, 5, 50005, None, None),
                record(5, 2, 50000, "DOS HULK", True),
                record(5, 3, 50002, "BENIGN", False),
            ],
            "test": [
                record(6, 2, 50000, "BENIGN", False),
                record(6, 3, 50002, "BENIGN", False),
                record(7, 2, 50000, "DOS HULK", True),
                record(7, 3, 50002, "BENIGN", False),
            ],
        }
        original_state = {
            partition: [
                (
                    item,
                    dict(item.features),
                    item.label,
                    item.is_attack,
                    item.timestamp,
                    item.source_file,
                    item.source_row,
                )
                for item in rows
            ]
            for partition, rows in partitions.items()
        }
        diagnostic_partitions = {
            "train": partitions["train"],
            "validation": partitions["validation"],
        }
        collision_report = feature_collision_report(diagnostic_partitions)
        contradictory = [
            group for group in collision_report["groups"] if group["contradictory_labels"]
        ]
        same_label = [
            group for group in collision_report["groups"] if group["labels"] == ["BENIGN"]
        ]
        self.assertEqual(len(contradictory), 1)
        self.assertEqual(contradictory[0]["labels"], ["BENIGN", "DOS HULK"])
        self.assertEqual(contradictory[0]["partitions"], ["train", "validation"])
        self.assertEqual(len(same_label), 1)

        train_fit_records = _training_records(partitions["train"])
        validation_records = _supervised_records(partitions["validation"])
        validation_scores = [0.1, 0.2, 0.9, 0.1]
        threshold = 0.5
        validation_labels = [bool(item.is_attack) for item in validation_records]
        validation_metrics = evaluate_at_threshold(
            validation_labels, validation_scores, threshold
        )
        report = _collision_sensitivity_report(
            partitions["train"],
            partitions["validation"],
            collision_report,
            validation_scores=validation_scores,
            threshold=threshold,
            validation_metrics=validation_metrics,
        )

        changed_test = [
            replace(
                item,
                label="DOS HULK" if item.is_attack is False else "BENIGN",
                is_attack=not item.is_attack,
            )
            for item in partitions["test"]
        ]
        changed_test_partitions = {
            **diagnostic_partitions,
            "test": changed_test,
        }
        self.assertEqual(
            collision_report,
            feature_collision_report(
                {
                    "train": changed_test_partitions["train"],
                    "validation": changed_test_partitions["validation"],
                }
            ),
        )
        changed_report = _collision_sensitivity_report(
            changed_test_partitions["train"],
            changed_test_partitions["validation"],
            collision_report,
            validation_scores=validation_scores,
            threshold=threshold,
            validation_metrics=validation_metrics,
        )
        self.assertEqual(report, changed_report)
        self.assertEqual(set(report["partitions"]), {"train", "validation"})
        self.assertEqual(
            report["contradictory_group_count_by_partition"],
            {"train": 0, "validation": 1},
        )

        for partition in ("train", "validation"):
            item = report["partitions"][partition]
            expected_excluded = 0 if partition == "train" else 2
            self.assertEqual(
                item["contradictory_groups_present"],
                0 if expected_excluded == 0 else 1,
            )
            self.assertEqual(
                item["occurrences_in_contradictory_groups"],
                expected_excluded,
            )
            self.assertEqual(
                item["supervised_occurrences_excluded"],
                expected_excluded,
            )
            self.assertEqual(
                item["before_filter"]["rows_evaluable"]
                - item["after_filter"]["rows_evaluable"],
                expected_excluded,
            )
        self.assertEqual(
            report["partitions"]["validation"]["before_filter"]["metrics"],
            validation_metrics,
        )
        self.assertEqual(
            report["partitions"]["validation"]["after_filter"]["rows_evaluable"],
            2,
        )
        self.assertEqual(
            report["partitions"]["validation"]["after_filter"]["support_benign"],
            2,
        )
        self.assertEqual(
            report["partitions"]["validation"]["after_filter"]["support_attack"],
            0,
        )
        self.assertEqual(
            report["partitions"]["validation"]["after_filter"]["metrics"],
            evaluate_at_threshold([False, False], [0.2, 0.1], threshold),
        )
        self.assertEqual(
            report["partitions"]["validation"]["after_filter"]["label_eligibility_counts"][
                "rows_without_label"
            ],
            1,
        )
        self.assertEqual(
            report["partitions"]["validation"]["after_filter"]["label_eligibility_counts"][
                "rows_with_unknown_label"
            ],
            1,
        )
        self.assertIsNone(
            report["partitions"]["validation"]["after_filter"]["metrics"]["recall"]
        )
        self.assertIn(
            "recall",
            report["partitions"]["validation"]["after_filter"]["undefined_metrics"],
        )
        self.assertEqual(len(train_fit_records), 2)
        for partition, before_rows in original_state.items():
            self.assertEqual(len(partitions[partition]), len(before_rows))
            for current, (
                original,
                features,
                label,
                is_attack,
                timestamp,
                source_file,
                source_row,
            ) in zip(partitions[partition], before_rows, strict=True):
                self.assertIs(current, original)
                self.assertEqual(current.features, features)
                self.assertEqual(current.label, label)
                self.assertEqual(current.is_attack, is_attack)
                self.assertEqual(current.timestamp, timestamp)
                self.assertEqual(current.source_file, source_file)
                self.assertEqual(current.source_row, source_row)

    def test_run_experiment_reports_sensitivity_without_changing_primary_flow(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            rows = []
            for day in range(3, 8):
                for index in range(14):
                    if index == 0:
                        label = (
                            "BENIGN"
                            if day in (3, 4, 6)
                            else "DoS Hulk"
                        )
                    elif index == 12:
                        label = "Unknown Synthetic Label"
                    elif index == 13:
                        label = ""
                    else:
                        label = "BENIGN" if index % 2 == 0 else "DoS Hulk"
                    rows.append(make_row(day, index, label))
            write_daily_csvs(root, rows)
            output = self.output_path("collision-sensitivity-run")
            events: list[tuple[str, set[int] | None]] = []
            fit_records: list[CicFlowRecord] = []
            score_estimators: list[object] = []
            threshold_arguments: list[tuple[list[bool], list[float], float]] = []

            def train_spy(records: list[CicFlowRecord]):
                events.append(("fit", {item.timestamp.day for item in records}))
                fit_records.extend(records)
                return train_experimental_model(records)

            def score_spy(estimator: object, records: list[CicFlowRecord]):
                days = {item.timestamp.day for item in records}
                events.append(("score", days))
                score_estimators.append(estimator)
                return [
                    0.1 if int(item.features["source_port"]) % 2 == 0 else 0.9
                    for item in records
                ]

            def candidates_spy(labels: list[bool], scores: list[float]):
                events.append(("candidates", None))
                threshold_arguments.append((list(labels), list(scores), -1.0))
                return threshold_candidates(labels, scores)

            def select_spy(candidates: list[dict[str, object]], max_fpr: float):
                events.append(("select_threshold", None))
                labels, scores, _ = threshold_arguments[0]
                threshold_arguments[0] = (labels, scores, max_fpr)
                return select_threshold(candidates, max_fpr)

            with patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.train_experimental_model",
                side_effect=train_spy,
            ), patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.score_records",
                side_effect=score_spy,
            ) as score_mock, patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.threshold_candidates",
                side_effect=candidates_spy,
            ) as candidates_mock, patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.select_threshold",
                side_effect=select_spy,
            ) as select_mock:
                report = run_experiment(root, output)

        self.assertEqual(report["status"], "completed_temporal_holdout_evaluation")
        self.assertEqual(report["max_fpr"], 0.05)
        self.assertLessEqual(report["validation_metrics"]["false_positive_rate"], 0.05)
        self.assertEqual(
            events,
            [
                ("fit", {3}),
                ("score", {4, 5}),
                ("candidates", None),
                ("select_threshold", None),
                ("score", {6, 7}),
            ],
        )
        self.assertEqual(score_mock.call_count, 2)
        candidates_mock.assert_called_once()
        select_mock.assert_called_once()
        self.assertIs(score_estimators[0], score_estimators[1])
        self.assertEqual(threshold_arguments[0][2], 0.05)
        self.assertEqual(
            threshold_arguments[0][0],
            [
                index % 2 == 1
                for day in (4, 5)
                for index in range(1, 12)
            ],
        )
        self.assertEqual(
            threshold_arguments[0][1],
            [
                0.1 if index % 2 == 0 else 0.9
                for _day in (4, 5)
                for index in range(1, 12)
            ],
        )
        self.assertEqual(len(fit_records), 14)
        self.assertTrue(all(item.timestamp.day == 3 for item in fit_records))

        sensitivity = report["collision_sensitivity_analysis"]
        self.assertEqual(
            sensitivity["contradictory_group_count_by_partition"],
            {"train": 0, "validation": 1},
        )
        self.assertIn("validation-only", sensitivity["purpose"].lower())
        self.assertIn(
            "independently within train and validation",
            sensitivity["identification_scope_note"],
        )
        validation_sensitivity = sensitivity["partitions"]["validation"]
        self.assertEqual(validation_sensitivity["occurrences_in_contradictory_groups"], 2)
        self.assertEqual(validation_sensitivity["supervised_occurrences_excluded"], 0)
        self.assertEqual(validation_sensitivity["before_filter"]["metrics"], report["validation_metrics"])
        self.assertEqual(
            validation_sensitivity["after_filter"]["rows_evaluable"],
            validation_sensitivity["before_filter"]["rows_evaluable"],
        )
        expected_sensitivity_labels = [
            index % 2 == 1
            for _day in (4, 5)
            for index in range(1, 12)
        ]
        expected_sensitivity_scores = [
            0.1 if index % 2 == 0 else 0.9
            for _day in (4, 5)
            for index in range(1, 12)
        ]
        self.assertEqual(
            validation_sensitivity["after_filter"]["metrics"],
            evaluate_at_threshold(
                expected_sensitivity_labels,
                expected_sensitivity_scores,
                report["experiment_metadata"]["threshold"],
            ),
        )
        self.assertEqual(
            validation_sensitivity["after_filter"]["label_eligibility_counts"]["rows_without_label"],
            2,
        )
        self.assertEqual(
            validation_sensitivity["after_filter"]["label_eligibility_counts"]["rows_with_unknown_label"],
            2,
        )
        self.assertEqual(
            sensitivity["partitions"]["train"]["after_filter"]["rows_evaluable"],
            sensitivity["partitions"]["train"]["before_filter"]["rows_evaluable"],
        )

    def test_labels_do_not_change_training_or_features(self) -> None:
        rows = [
            CicFlowRecord(
                features={
                    "contract": "ai-soc-flow-v1",
                    "source_port": 50000 + index,
                    "destination_port": 443,
                    "bytes": 1000 + index * 100,
                    "packets": 5 + index,
                    "duration_ms": 10.0 + index,
                    "protocol": "tcp",
                },
                label="BENIGN" if index % 2 == 0 else "ATTACK",
                is_attack=index % 2 == 1,
                timestamp=datetime(2017, 7, 3, 9, index),
                source_file="synthetic.csv",
                source_row=index + 2,
            )
            for index in range(24)
        ]
        relabeled = [replace(row, label="OTHER", is_attack=not row.is_attack) for row in rows]
        unlabeled = [replace(row, label=None, is_attack=None) for row in rows]
        first_model = train_experimental_model(rows)
        second_model = train_experimental_model(relabeled)
        third_model = train_experimental_model(unlabeled)

        self.assertEqual(feature_matrix(rows).tolist(), feature_matrix(relabeled).tolist())
        self.assertEqual(feature_matrix(rows).tolist(), feature_matrix(unlabeled).tolist())
        self.assertEqual(score_records(first_model, rows).tolist(), score_records(second_model, rows).tolist())
        self.assertEqual(score_records(first_model, rows).tolist(), score_records(third_model, rows).tolist())

    def test_default_fpr_budget_is_explicit_and_test_follows_validation(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            rows = []
            for day in range(3, 8):
                for index in range(12):
                    label = "BENIGN" if day == 3 or index % 2 == 0 else "DoS Hulk"
                    rows.append(make_row(day, index + day * 100, label))
            write_daily_csvs(root, rows)
            csv_path = root
            output = self.output_path("experiment")
            scored_days: list[set[int]] = []
            scored_values: list[list[float]] = []
            threshold_inputs: list[tuple[list[bool], list[float]]] = []
            events: list[tuple[str, set[int] | None]] = []

            def score_spy(estimator: object, records: list[CicFlowRecord]):
                days = {record.timestamp.day for record in records}
                scored_days.append(days)
                events.append(("score", days))
                values = score_records(estimator, records)
                scored_values.append(values.tolist())
                return values

            def candidates_spy(labels: list[bool], scores: list[float]):
                events.append(("candidates", None))
                threshold_inputs.append((list(labels), list(scores)))
                return threshold_candidates(labels, scores)

            def select_spy(candidates: list[dict[str, object]], max_fpr: float):
                events.append(("select_threshold", None))
                return select_threshold(candidates, max_fpr)

            with patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.score_records",
                side_effect=score_spy,
            ) as score_mock, patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.threshold_candidates",
                side_effect=candidates_spy,
            ) as candidates_mock, patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.select_threshold",
                side_effect=select_spy,
            ):
                report = run_experiment(csv_path, output)

            self.assertEqual(report["status"], "completed_temporal_holdout_evaluation")
            self.assertEqual(report["max_fpr"], 0.05)
            self.assertLessEqual(report["validation_metrics"]["false_positive_rate"], 0.05)
            self.assertIn("test_metrics", report)
            self.assertEqual(report["missing_expected_days"], [])
            self.assertEqual(
                report["missing_expected_files"],
                sorted({
                    "Thursday-WorkingHours-Afternoon-Infilteration.pcap_ISCX.csv",
                    "Friday-WorkingHours-Afternoon-PortScan.pcap_ISCX.csv",
                    "Friday-WorkingHours-Afternoon-DDos.pcap_ISCX.csv",
                }),
            )
            self.assertTrue((output / "validation_threshold_candidates.csv").exists())
            self.assertTrue((output / "cic_ids2017_isolation_forest.joblib").exists())
            self.assertEqual(score_mock.call_count, 2)
            candidates_mock.assert_called_once()
            self.assertEqual(scored_days, [{4, 5}, {6, 7}])
            self.assertEqual(
                threshold_inputs[0][0],
                [index % 2 == 1 for _day in (4, 5) for index in range(12)],
            )
            self.assertEqual(threshold_inputs[0][1], scored_values[0])
            self.assertEqual(
                events,
                [
                    ("score", {4, 5}),
                    ("candidates", None),
                    ("select_threshold", None),
                    ("score", {6, 7}),
                ],
            )

    def test_test_labels_cannot_change_pretest_diagnostics_or_threshold(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            original_root = root / "original"
            relabeled_root = root / "relabeled"
            original_root.mkdir()
            relabeled_root.mkdir()
            for day in range(3, 8):
                original_rows = []
                relabeled_rows = []
                for index in range(12):
                    label = "BENIGN" if day == 3 or index % 2 == 0 else "DoS Hulk"
                    original_rows.append(make_row(day, index + day * 100, label))
                    if day in (6, 7):
                        label = "BENIGN"
                    relabeled_rows.append(make_row(day, index + day * 100, label))
                if day == 3:
                    original_rows.append(make_row(day, 9000, "BENIGN"))
                    relabeled_rows.append(make_row(day, 9000, "BENIGN"))
                elif day == 4:
                    original_rows.append(make_row(day, 9100, "BENIGN"))
                    relabeled_rows.append(make_row(day, 9100, "BENIGN"))
                elif day == 5:
                    original_rows.append(make_row(day, 9100, "DoS Hulk"))
                    relabeled_rows.append(make_row(day, 9100, "DoS Hulk"))
                elif day == 6:
                    original_rows.append(make_row(day, 9000, "DoS Hulk"))
                    relabeled_rows.append(make_row(day, 9000, "BENIGN"))
                write_csv(original_root / FILE_FOR_DAY[day], original_rows)
                write_csv(relabeled_root / FILE_FOR_DAY[day], relabeled_rows)

            events: list[str] = []
            test_scoring_started = False
            test_evaluation_count = 0
            fit_records: list[CicFlowRecord] = []
            validation_candidate_labels: list[list[bool]] = []
            loaded_records_by_run: list[list[CicFlowRecord]] = []

            def load_spy(
                path: Path,
                *,
                label_conflict_scope_by_day: dict[date, str],
            ):
                records, report = load_cic_csvs(
                    path,
                    label_conflict_scope_by_day=label_conflict_scope_by_day,
                )
                loaded_records_by_run.append(records)
                return records, report

            def train_spy(records: list[CicFlowRecord]):
                fit_records.extend(records)
                return train_experimental_model(records)

            def candidates_spy(labels: list[bool], scores: list[float]):
                validation_candidate_labels.append(list(labels))
                return threshold_candidates(labels, scores)

            def supervised_spy(records: list[CicFlowRecord]) -> list[CicFlowRecord]:
                result = _supervised_records(records)
                if {record.timestamp.day for record in records} == {6, 7}:
                    events.append("test_labels")
                return result

            def score_spy(estimator: object, records: list[CicFlowRecord]):
                nonlocal test_scoring_started
                if {record.timestamp.day for record in records} == {6, 7}:
                    test_scoring_started = True
                    events.append("test_score")
                return score_records(estimator, records)

            def select_spy(candidates: list[dict[str, object]], max_fpr: float) -> float:
                threshold = select_threshold(candidates, max_fpr)
                events.append("threshold_selected")
                return threshold

            def evaluate_spy(
                labels: list[bool],
                scores: list[float],
                threshold: float,
            ) -> dict[str, object]:
                nonlocal test_evaluation_count
                if test_scoring_started:
                    test_evaluation_count += 1
                    events.append("test_metrics")
                return evaluate_at_threshold(labels, scores, threshold)

            with patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.load_cic_csvs",
                side_effect=load_spy,
            ), patch(
                "ai_soc_ml.experiments.cic_ids2017.runner._supervised_records",
                side_effect=supervised_spy,
            ), patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.score_records",
                side_effect=score_spy,
            ), patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.select_threshold",
                side_effect=select_spy,
            ), patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.train_experimental_model",
                side_effect=train_spy,
            ), patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.threshold_candidates",
                side_effect=candidates_spy,
            ), patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.evaluate_at_threshold",
                side_effect=evaluate_spy,
            ):
                original_report = run_experiment(
                    original_root,
                    self.output_path("test-label-independence-original"),
                )

            relabeled_report = run_experiment(
                relabeled_root,
                self.output_path("test-label-independence-relabeled"),
            )

        self.assertEqual(
            original_report["feature_collision_analysis"],
            relabeled_report["feature_collision_analysis"],
        )
        self.assertEqual(
            original_report["duplicate_groups"],
            relabeled_report["duplicate_groups"],
        )
        self.assertEqual(
            original_report["raw_duplicate_groups"],
            relabeled_report["raw_duplicate_groups"],
        )
        self.assertEqual(
            original_report["label_conflict_group_count"],
            relabeled_report["label_conflict_group_count"],
        )
        self.assertEqual(
            original_report["collision_sensitivity_analysis"],
            relabeled_report["collision_sensitivity_analysis"],
        )
        self.assertEqual(
            original_report["experiment_metadata"]["threshold"],
            relabeled_report["experiment_metadata"]["threshold"],
        )
        self.assertEqual(
            original_report["experiment_metadata"]["threshold_status"],
            "frozen_on_validation_before_test",
        )
        self.assertEqual(
            original_report["validation_supervised_data"]["rows_with_label_conflict"],
            2,
        )
        self.assertEqual(len(validation_candidate_labels), 1)
        self.assertEqual(len(validation_candidate_labels[0]), 24)
        train_collision_records = [
            record
            for record in fit_records
            if record.features["source_port"] == 59000
        ]
        test_collision_records = [
            record
            for record in loaded_records_by_run[0]
            if record.features["source_port"] == 59000
            and record.timestamp.day == 6
        ]
        self.assertEqual(len(train_collision_records), 1)
        self.assertEqual(len(test_collision_records), 1)
        self.assertEqual(
            feature_matrix(train_collision_records).tolist(),
            feature_matrix(test_collision_records).tolist(),
        )
        self.assertEqual(train_collision_records[0].label, "BENIGN")
        self.assertIs(train_collision_records[0].is_attack, False)
        self.assertFalse(train_collision_records[0].label_conflict)
        self.assertEqual(test_collision_records[0].label, "DOS HULK")
        self.assertIs(test_collision_records[0].is_attack, True)
        self.assertFalse(test_collision_records[0].label_conflict)
        validation_collision_records = [
            record
            for record in loaded_records_by_run[0]
            if record.features["source_port"] == 59100
        ]
        self.assertEqual(len(validation_collision_records), 2)
        self.assertTrue(all(record.label_conflict for record in validation_collision_records))
        self.assertNotEqual(
            original_report["test_supervised_data"]["label_counts"],
            relabeled_report["test_supervised_data"]["label_counts"],
        )
        for day in (6, 7):
            quality = original_report["per_file_quality"][FILE_FOR_DAY[day]]
            self.assertEqual(
                quality["label_diagnostics_status"],
                "withheld_until_final_test_evaluation",
            )
            self.assertNotIn("missing_label_rows", quality)
            self.assertNotIn("unknown_label_rows", quality)
        self.assertLess(events.index("threshold_selected"), events.index("test_labels"))
        self.assertLess(events.index("test_labels"), events.index("test_score"))
        self.assertLess(events.index("test_score"), events.index("test_metrics"))
        self.assertEqual(test_evaluation_count, 1)

    def test_preflight_failures_write_reports_without_training(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            bad_schema = root / FILE_FOR_DAY[3]
            bad_schema.write_text("Label,Timestamp\nBENIGN,7/3/2017 9:00\n", encoding="utf-8")
            schema_report = run_experiment(bad_schema, self.output_path("schema-report"))
            self.assertEqual(schema_report["status"], "stopped_preflight_invalid_local_input")
            self.assertIn("Colonnes CIC requises absentes", schema_report["reason"])

            one_day = root / FILE_FOR_DAY[3]
            write_csv(one_day, [make_row(3, index) for index in range(3)])
            day_report = run_experiment(one_day, self.output_path("day-report"))
            self.assertEqual(day_report["status"], "stopped_preflight_missing_days")
            self.assertEqual(len(day_report["missing_expected_days"]), 4)

    def test_preflight_only_stops_after_report_before_training(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            rows = [make_row(day, index + day * 100) for day in range(3, 8) for index in range(3)]
            write_daily_csvs(root, rows)
            csv_path = root
            output = self.output_path("preflight-only-run")
            with patch("ai_soc_ml.experiments.cic_ids2017.runner.train_experimental_model") as train:
                report = run_experiment(csv_path, output, preflight_only=True)

            train.assert_not_called()
            self.assertEqual(report["status"], "preflight_passed_training_not_started")
            self.assertTrue((output / "preflight.json").exists())
            self.assertFalse((output / "cic_ids2017_isolation_forest.joblib").exists())

    def test_exclusion_rate_gate_stops_before_training_and_reports_file_rates(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            rows = []
            for day in range(3, 8):
                rows.extend(make_row(day, index + day * 100) for index in range(9))
                rows.append(make_row(day, day * 1000, **{"Flow Duration": "inf"}))
            write_daily_csvs(root, rows)
            csv_path = root
            output = self.output_path("quality-gate-run")
            with patch("ai_soc_ml.experiments.cic_ids2017.runner.train_experimental_model") as train:
                report = run_experiment(csv_path, output, max_exclusion_rate=0.05)
            self.assertTrue((output / "preflight.json").exists())
            self.assertFalse((output / "cic_ids2017_isolation_forest.joblib").exists())

        train.assert_not_called()
        self.assertEqual(report["status"], "stopped_preflight_exclusion_rate_exceeded")
        self.assertEqual(report["per_file_quality"][FILE_FOR_DAY[3]]["rows_rejected"], 1)
        self.assertAlmostEqual(report["quality_exclusion_rate"], 5 / 50)

    def test_blank_records_do_not_dilute_the_default_exclusion_rate_gate(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for day in range(3, 8):
                rows = [make_row(day, day * 100)]
                if day == 3:
                    rows.append(make_row(day, day * 1000, **{"Flow Duration": "-1"}))
                    blank_count = 100
                else:
                    blank_count = 0
                write_csv_with_blank_records(
                    root / FILE_FOR_DAY[day],
                    rows,
                    blank_records=blank_count,
                )

            output = self.output_path("blank-record-quality-gate")
            with patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.train_experimental_model"
            ) as train:
                report = run_experiment(root, output, preflight_only=True)

        train.assert_not_called()
        self.assertEqual(report["status"], "stopped_preflight_exclusion_rate_exceeded")
        self.assertEqual(report["quality_gate"]["max_exclusion_rate"], 0.01)
        self.assertEqual(report["rows_seen"], 106)
        self.assertEqual(report["data_rows_seen"], 6)
        self.assertEqual(report["blank_records"], 100)
        self.assertEqual(report["rows_rejected"], 1)
        self.assertAlmostEqual(report["quality_exclusion_rate"], 1 / 6)
        self.assertEqual(
            report["per_file_quality"][FILE_FOR_DAY[3]]["exclusions_by_reason"],
            {"invalid_feature:Flow Duration": 1},
        )
        self.assertEqual(
            report["per_file_quality"][FILE_FOR_DAY[3]]["non_data_rows_by_reason"],
            {"blank_record": 100},
        )
        self.assertFalse((output / "cic_ids2017_isolation_forest.joblib").exists())

    def test_per_file_exclusion_gate_cannot_be_hidden_by_other_files(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for day in range(3, 8):
                rows = [make_row(day, index + day * 100) for index in range(9)]
                if day == 3:
                    rows.append(make_row(day, day * 1000, **{"Flow Duration": "inf"}))
                write_csv(root / FILE_FOR_DAY[day], rows)
            report = run_experiment(root, self.output_path("per-file-gate-run"), max_exclusion_rate=0.05)

        self.assertEqual(report["quality_exclusion_rate"], 1 / 46)
        self.assertEqual(report["status"], "stopped_preflight_exclusion_rate_exceeded")
        self.assertEqual(report["quality_gate"]["files_exceeding_max_exclusion_rate"], [FILE_FOR_DAY[3]])

    def test_single_class_validation_stops_before_test_evaluation(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            rows = [
                make_row(day, index + day * 100, "BENIGN")
                for day in range(3, 8)
                for index in range(12)
            ]
            write_daily_csvs(root, rows)
            csv_path = root
            with patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.score_records",
                wraps=score_records,
            ) as score_mock:
                report = run_experiment(csv_path, self.output_path("single-class-run"), max_fpr=0.05)

        self.assertEqual(report["status"], "stopped_validation_single_class_test_not_evaluated")
        self.assertNotIn("test_metrics", report)
        score_mock.assert_called_once()

    def test_full_synthetic_run_preserves_production_artifact(self) -> None:
        service_root = Path(__file__).resolve().parents[1]
        production_artifact = service_root / "models" / "isolation_forest_ai-soc-flow-v1_v1.joblib"
        if not production_artifact.exists():
            self.skipTest("L'artefact de production n'est pas présent dans cet environnement.")

        def digest(path: Path) -> str:
            return hashlib.sha256(path.read_bytes()).hexdigest()

        before = digest(production_artifact)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            rows = []
            for day in range(3, 8):
                for index in range(24):
                    label = "BENIGN" if day == 3 or index % 2 == 0 else "DoS Hulk"
                    rows.append(make_row(day, index + day * 100, label))
            write_daily_csvs(root, rows)
            csv_path = root
            output = self.output_path("isolated-artifacts")
            call_order: list[tuple[str, set[int] | None]] = []

            def score_spy(estimator: object, records: list[CicFlowRecord]):
                call_order.append(("score", {record.timestamp.day for record in records}))
                return score_records(estimator, records)

            def threshold_spy(candidates: list[dict[str, object]], max_fpr: float):
                call_order.append(("select_threshold", None))
                return select_threshold(candidates, max_fpr)

            def train_spy(records: list[CicFlowRecord]):
                preflight = json.loads((output / "preflight.json").read_text(encoding="utf-8"))
                self.assertEqual(preflight["preflight_status"], "passed")
                return train_experimental_model(records)

            with patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.score_records",
                side_effect=score_spy,
            ), patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.select_threshold",
                side_effect=threshold_spy,
            ), patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.train_experimental_model",
                side_effect=train_spy,
            ):
                report = run_experiment(csv_path, output, max_fpr=0.05)

            self.assertEqual(report["status"], "completed_temporal_holdout_evaluation")
            self.assertIn("test_metrics", report)
            self.assertLessEqual(report["validation_metrics"]["false_positive_rate"], 0.05)
            self.assertEqual(
                call_order,
                [("score", {4, 5}), ("select_threshold", None), ("score", {6, 7})],
            )
            self.assertIsNotNone(report["runtime"]["dependencies"]["scikit-learn"])
            with self.assertRaisesRegex(ValueError, "sous-dossier de experiments"):
                run_experiment(csv_path, root / "outside-experiments")
            with self.assertRaisesRegex(ValueError, "models/"):
                run_experiment(csv_path, service_root / "models" / "unsafe-experiment")
        self.assertEqual(digest(production_artifact), before)

    def test_unsatisfied_fpr_candidate_set_stops_before_test_evaluation(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            rows = [
                make_row(day, index + day * 100, "BENIGN" if day == 3 or index % 2 == 0 else "DoS Hulk")
                for day in range(3, 8)
                for index in range(12)
            ]
            write_daily_csvs(root, rows)
            csv_path = root
            candidates = [
                {
                    "threshold": 0.5,
                    "false_positive_rate": 0.2,
                    "false_positive_count": 2,
                    "support_benign": 10,
                    "recall": 0.8,
                    "precision": 0.5,
                }
            ]
            with patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.threshold_candidates",
                return_value=candidates,
            ), patch(
                "ai_soc_ml.experiments.cic_ids2017.runner.score_records",
                wraps=score_records,
            ) as score_mock:
                report = run_experiment(csv_path, self.output_path("fpr-budget-run"), max_fpr=0.05)

        self.assertEqual(report["status"], "stopped_threshold_budget_unsatisfied_test_not_evaluated")
        self.assertNotIn("test_metrics", report)
        self.assertIn("Aucun seuil candidat", report["threshold_selection_error"])
        score_mock.assert_called_once()
        self.assertEqual(
            {record.timestamp.day for record in score_mock.call_args.args[1]},
            {4, 5},
        )


if __name__ == "__main__":
    unittest.main()