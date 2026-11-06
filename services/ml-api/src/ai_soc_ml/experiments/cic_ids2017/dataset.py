"""Strict, local-only CIC-IDS2017 CSV ingestion and contract mapping."""

from __future__ import annotations

from collections.abc import Mapping
import csv
import codecs
from dataclasses import dataclass, replace
from datetime import date, datetime
import hashlib
import io
import json
import math
from pathlib import Path
import re
from typing import Any

from ...schemas import FEATURE_CONTRACT

EXPECTED_DAYS = tuple(date(2017, 7, day) for day in range(3, 8))
DEFAULT_MAX_EXCLUSION_RATE = 0.01
EXPECTED_CIC_FILES = {
    "Monday-WorkingHours.pcap_ISCX.csv": date(2017, 7, 3),
    "Tuesday-WorkingHours.pcap_ISCX.csv": date(2017, 7, 4),
    "Wednesday-workingHours.pcap_ISCX.csv": date(2017, 7, 5),
    "Thursday-WorkingHours-Morning-WebAttacks.pcap_ISCX.csv": date(2017, 7, 6),
    "Thursday-WorkingHours-Afternoon-Infilteration.pcap_ISCX.csv": date(2017, 7, 6),
    "Friday-WorkingHours-Morning.pcap_ISCX.csv": date(2017, 7, 7),
    "Friday-WorkingHours-Afternoon-PortScan.pcap_ISCX.csv": date(2017, 7, 7),
    "Friday-WorkingHours-Afternoon-DDos.pcap_ISCX.csv": date(2017, 7, 7),
}
BENIGN_LABEL = "BENIGN"
CIC_LABEL_TAXONOMY_SOURCE = "https://www.unb.ca/cic/datasets/ids-2017.html"
# CIC-IDS2017 attack classes documented by CIC; labels outside this set remain unknown.
RECOGNIZED_ATTACK_LABELS = frozenset(
    {
        "BOT",
        "DDOS",
        "DOS GOLDENEYE",
        "DOS HULK",
        "DOS SLOWHTTPTEST",
        "DOS SLOWLORIS",
        "FTP-PATATOR",
        "HEARTBLEED",
        "INFILTRATION",
        "PORTSCAN",
        "SSH-PATATOR",
        "WEB ATTACK - BRUTE FORCE",
        "WEB ATTACK - SQL INJECTION",
        "WEB ATTACK - XSS",
    }
)
# CICFlowMeter's BasicFlow serializer passes this pattern to DateFormatter; the CIC dataset page does not specify a CSV timestamp syntax.
CIC_TIMESTAMP_FORMAT = "%d/%m/%Y %I:%M:%S %p"
CIC_TIMESTAMP_FORMAT_SOURCE = (
    "https://github.com/ahlashkari/CICFlowMeter/blob/master/src/main/java/"
    "cic/cs/unb/ca/jnetpcap/BasicFlow.java"
)
CIC_TIMESTAMP_FORMATS_ACCEPTED = (
    "%d/%m/%Y %H:%M",
    "%d/%m/%Y %H:%M:%S",
    CIC_TIMESTAMP_FORMAT,
)
CIC_TIMESTAMP_DATE_ORDER_NOTE = (
    "The local captures' weekday filenames and the fixed 2017-07-03 through 2017-07-07 "
    "capture window corroborate day/month order. A slash date is accepted only when that "
    "interpretation is in the expected window and the reversed interpretation is not; "
    "reverse-only or otherwise ambiguous dates are rejected."
)
CIC_REQUIRED_COLUMNS = (
    "Source Port",
    "Destination Port",
    "Protocol",
    "Timestamp",
    "Flow Duration",
    "Total Fwd Packets",
    "Total Backward Packets",
    "Total Length of Fwd Packets",
    "Total Length of Bwd Packets",
)
CIC_LABEL_COLUMN = "Label"
_NUMERIC_FIELDS = (
    "Source Port",
    "Destination Port",
    "Protocol",
    "Flow Duration",
    "Total Fwd Packets",
    "Total Backward Packets",
    "Total Length of Fwd Packets",
    "Total Length of Bwd Packets",
)
_SLASH_TIMESTAMP = re.compile(
    r"(?P<day>\d{1,2})/(?P<month>\d{1,2})/(?P<year>\d{4}) "
    r"(?P<clock>\d{1,2}:\d{2}(?::\d{2})?)(?: (?P<meridiem>AM|PM))?",
    re.IGNORECASE,
)


class DatasetValidationError(ValueError):
    """Raised when CSV structure or provenance cannot be trusted."""


class TimestampValidationError(ValueError):
    """Timestamp parsing failure with a stable quality-report reason."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True)
class CicFlowRecord:
    """One validated flow; labels and time are kept outside the feature mapping."""

    features: dict[str, object]
    timestamp: datetime
    source_file: str
    source_row: int
    label: str | None = None
    is_attack: bool | None = None
    label_conflict: bool = False
    non_label_fingerprint: str = ""
    label_conflict_labels: tuple[str, ...] = ()


def normalize_header(value: str) -> str:
    """Remove a UTF-8 BOM and outer whitespace, preserving canonical spelling."""
    return value.lstrip("\ufeff").strip()


def normalize_label(value: str | None) -> str | None:
    """Normalize known presentation variants without guessing unknown labels."""
    if value is None or not value.strip():
        return None
    return value.strip().upper().replace("\u2013", "-").replace("\u2014", "-")


def _local_csv_files(input_path: str | Path) -> list[Path]:
    path = Path(input_path).expanduser()
    if not path.exists():
        raise DatasetValidationError(f"Le chemin local fourni n'existe pas : {path}")
    if path.is_file():
        if path.suffix.lower() != ".csv":
            raise DatasetValidationError("Le chemin fourni doit désigner un fichier CSV local.")
        files = [path.resolve()]
    elif path.is_dir():
        files = sorted(item.resolve() for item in path.iterdir() if item.is_file() and item.suffix.lower() == ".csv")
        if not files:
            raise DatasetValidationError(f"Aucun CSV directement présent dans le dossier fourni : {path}")
    else:
        raise DatasetValidationError("Le chemin fourni n'est ni un CSV ni un dossier.")
    unknown_files = sorted(item.name for item in files if item.name not in EXPECTED_CIC_FILES)
    if unknown_files:
        raise DatasetValidationError(
            f"Noms de fichiers CIC inattendus : {', '.join(unknown_files)}"
        )
    return files


def _file_digest_and_encoding(path: Path) -> tuple[str, str]:
    digest = hashlib.sha256()
    utf8_decoder = codecs.getincrementaldecoder("utf-8-sig")("strict")
    cp1252_decoder = codecs.getincrementaldecoder("cp1252")("strict")
    utf8_valid = True
    cp1252_valid = True
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
            if utf8_valid:
                try:
                    utf8_decoder.decode(chunk)
                except UnicodeDecodeError:
                    utf8_valid = False
            if cp1252_valid:
                try:
                    cp1252_decoder.decode(chunk)
                except UnicodeDecodeError:
                    cp1252_valid = False

    if utf8_valid:
        try:
            utf8_decoder.decode(b"", final=True)
        except UnicodeDecodeError:
            utf8_valid = False
    if cp1252_valid:
        try:
            cp1252_decoder.decode(b"", final=True)
        except UnicodeDecodeError:
            cp1252_valid = False

    if utf8_valid:
        return digest.hexdigest(), "utf-8-sig"
    if cp1252_valid:
        return digest.hexdigest(), "cp1252"
    raise DatasetValidationError(f"Encodage texte non reconnu strictement : {path.name}")


def _parse_timestamp(value: str) -> datetime:
    raw = value.strip()
    if not raw:
        raise TimestampValidationError("missing_timestamp")
    match = _SLASH_TIMESTAMP.fullmatch(raw)
    if match is None:
        raise TimestampValidationError("unsupported_timestamp_format")

    day = int(match.group("day"))
    month = int(match.group("month"))
    year = int(match.group("year"))
    meridiem = match.group("meridiem")
    clock = match.group("clock")
    if meridiem and clock.count(":") != 2:
        raise TimestampValidationError("unsupported_timestamp_format")

    try:
        day_first_date = date(year, month, day)
    except ValueError as error:
        raise TimestampValidationError("invalid_timestamp") from error

    if day <= 12 and month <= 12 and day != month:
        try:
            month_first_date = date(year, day, month)
        except ValueError:
            month_first_date = None
        day_first_is_expected = day_first_date in EXPECTED_DAYS
        month_first_is_expected = month_first_date in EXPECTED_DAYS
        if not day_first_is_expected or month_first_is_expected:
            raise TimestampValidationError("ambiguous_timestamp")

    try:
        if meridiem:
            timestamp_format = CIC_TIMESTAMP_FORMAT
        elif clock.count(":") == 2:
            timestamp_format = "%d/%m/%Y %H:%M:%S"
        else:
            timestamp_format = "%d/%m/%Y %H:%M"
        parsed = datetime.strptime(raw, timestamp_format)
    except ValueError as error:
        raise TimestampValidationError("invalid_timestamp") from error
    if day_first_date not in EXPECTED_DAYS:
        raise TimestampValidationError("timestamp_out_of_period")
    return parsed


def _detect_delimiter(source: Any, file_name: str) -> str:
    sample = source.read(64 * 1024)
    source.seek(0)
    matching_delimiters: list[str] = []
    missing_by_delimiter: list[tuple[str, list[str]]] = []
    duplicate_header_delimiters: list[str] = []

    for delimiter in (",", ";"):
        try:
            raw_headers = next(csv.reader(io.StringIO(sample), delimiter=delimiter, strict=True), None)
        except csv.Error:
            continue
        if raw_headers is None:
            continue
        headers = tuple(normalize_header(header) for header in raw_headers)
        if len(headers) != len(set(headers)):
            duplicate_header_delimiters.append(delimiter)
        missing = sorted(set(CIC_REQUIRED_COLUMNS) - set(headers))
        if missing:
            missing_by_delimiter.append((delimiter, missing))
        else:
            matching_delimiters.append(delimiter)

    if len(matching_delimiters) == 1:
        return matching_delimiters[0]
    if len(matching_delimiters) > 1:
        raise DatasetValidationError(f"Séparateur CSV ambigu dans {file_name} : plusieurs schémas CIC valides.")
    if duplicate_header_delimiters:
        raise DatasetValidationError("Colonnes dupliquées après normalisation des en-têtes.")
    if missing_by_delimiter:
        _, missing = min(missing_by_delimiter, key=lambda item: len(item[1]))
        raise DatasetValidationError(f"Colonnes CIC requises absentes : {', '.join(missing)}")
    raise DatasetValidationError(
        f"Séparateur CSV non pris en charge ou en-tête illisible dans {file_name} (séparateurs testés : , et ;)."
    )


def _parse_number(value: str | None, field: str) -> int | float | None:
    if value is None or not value.strip():
        return None
    try:
        number = float(value.strip())
    except ValueError as error:
        raise ValueError(f"{field}: valeur non numérique") from error
    if not math.isfinite(number):
        raise ValueError(f"{field}: valeur non finie")
    if number < 0:
        raise ValueError(f"{field}: valeur négative")
    if field in _NUMERIC_FIELDS and field != "Flow Duration":
        if not number.is_integer():
            raise ValueError(f"{field}: entier attendu")
        integer = int(number)
        if field in ("Source Port", "Destination Port") and integer > 65535:
            raise ValueError(f"{field}: port hors de [0, 65535]")
        if field == "Protocol" and integer > 255:
            raise ValueError(f"{field}: numéro de protocole hors de [0, 255]")
        return integer
    return number


def _protocol(value: int | float | None) -> str | None:
    if value is None:
        return None
    return {1: "icmp", 6: "tcp", 17: "udp", 58: "icmpv6"}.get(int(value), "other")


def _sum_directional(first: int | float | None, second: int | float | None) -> int | None:
    if first is None or second is None:
        return None
    total = first + second
    if not float(total).is_integer():
        raise ValueError("La somme directionnelle doit être un entier exact.")
    return int(total)


def _row_features(row: dict[str, str | None], missing_counts: dict[str, int]) -> dict[str, object]:
    parsed = {field: _parse_number(row.get(field), field) for field in _NUMERIC_FIELDS}
    bytes_value = _sum_directional(
        parsed["Total Length of Fwd Packets"], parsed["Total Length of Bwd Packets"]
    )
    packets_value = _sum_directional(parsed["Total Fwd Packets"], parsed["Total Backward Packets"])
    values: dict[str, object] = {
        "contract": FEATURE_CONTRACT,
        "source_port": parsed["Source Port"],
        "destination_port": parsed["Destination Port"],
        "bytes": bytes_value,
        "packets": packets_value,
        "duration_ms": (
            None if parsed["Flow Duration"] is None else float(parsed["Flow Duration"]) / 1000.0
        ),
        "protocol": _protocol(parsed["Protocol"]),
    }
    for field, value in values.items():
        if field != "contract" and value is None:
            missing_counts[field] = missing_counts.get(field, 0) + 1
    return values


def _feature_fingerprint(features: dict[str, object]) -> str:
    payload = json.dumps(features, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _read_headers(raw_headers: list[str] | None) -> tuple[tuple[str, ...], dict[str, int]]:
    if raw_headers is None:
        raise DatasetValidationError("CSV vide ou sans en-tête.")
    original_headers = tuple(normalize_header(name) for name in raw_headers)
    header_counts: dict[str, int] = {}
    for header in original_headers:
        header_counts[header] = header_counts.get(header, 0) + 1
    duplicate_headers = {
        header: count for header, count in header_counts.items() if count > 1
    }
    unsafe_duplicates = set(duplicate_headers) & (set(CIC_REQUIRED_COLUMNS) | {CIC_LABEL_COLUMN})
    if unsafe_duplicates:
        raise DatasetValidationError("Colonnes dupliquées après normalisation des en-têtes.")
    missing = sorted(set(CIC_REQUIRED_COLUMNS) - set(original_headers))
    if missing:
        raise DatasetValidationError(f"Colonnes CIC requises absentes : {', '.join(missing)}")

    occurrences: dict[str, int] = {}
    headers: list[str] = []
    for header in original_headers:
        occurrence = occurrences.get(header, 0) + 1
        occurrences[header] = occurrence
        if occurrence > 1:
            renamed = f"{header} [duplicate {occurrence}]"
            if renamed in original_headers:
                raise DatasetValidationError(
                    f"Impossible de désambiguïser la colonne répétée {header!r}."
                )
            headers.append(renamed)
        else:
            headers.append(header)
    normalized_headers = tuple(headers)
    return normalized_headers, duplicate_headers


def load_cic_csvs(
    input_path: str | Path,
    *,
    label_conflict_scope_by_day: Mapping[date, str] | None = None,
) -> tuple[list[CicFlowRecord], dict[str, Any]]:
    """Read local CSVs; determine feature-vector label conflicts within explicit scopes."""
    files = _local_csv_files(input_path)
    records: list[CicFlowRecord] = []
    fingerprint_to_index: dict[str, int] = {}
    first_invalid_occurrence: dict[str, dict[str, object]] = {}
    raw_first_occurrences: dict[str, tuple[str, int, str | None]] = {}
    duplicate_groups: dict[str, dict[str, Any]] = {}
    feature_conflict_groups: dict[tuple[str, str], dict[str, Any]] = {}
    raw_duplicate_groups: dict[str, dict[str, Any]] = {}
    per_file: dict[str, dict[str, Any]] = {}
    missing_counts: dict[str, int] = {}
    rows_seen = 0
    data_rows_seen = 0
    blank_records = 0
    file_manifest: list[dict[str, object]] = []
    expected_header_without_label: tuple[str, ...] | None = None
    ignored_columns: set[str] = set()
    duplicate_header_columns: dict[str, int] = {}

    for file_path in files:
        file_stats: dict[str, Any] = {
            "rows_seen": 0,
            "data_rows_seen": 0,
            "blank_records": 0,
            "non_data_rows_by_reason": {},
            "rejected_rows": set(),
            "exclusions_by_reason": {},
            "missing_label_rows": 0,
            "unknown_label_rows": 0,
            "duplicate_rows": 0,
            "missing_values_in_contract": {},
        }
        per_file[file_path.name] = file_stats
        file_digest, encoding = _file_digest_and_encoding(file_path)
        file_manifest.append(
            {
                "name": file_path.name,
                "expected_capture_day": EXPECTED_CIC_FILES[file_path.name].isoformat(),
                "size_bytes": file_path.stat().st_size,
                "sha256": file_digest,
                "encoding": encoding,
            }
        )
        with file_path.open("r", encoding=encoding, newline="") as source:
            delimiter = _detect_delimiter(source, file_path.name)
            file_manifest[-1]["delimiter"] = delimiter
            reader = csv.reader(source, delimiter=delimiter, strict=True)
            headers, duplicates = _read_headers(next(reader, None))
            if duplicates:
                file_manifest[-1]["duplicate_header_columns"] = duplicates
                duplicate_header_columns.update(duplicates)
            headers_without_label = tuple(header for header in headers if header != CIC_LABEL_COLUMN)
            if expected_header_without_label is None:
                expected_header_without_label = headers_without_label
            elif headers_without_label != expected_header_without_label:
                raise DatasetValidationError("Les CSV fournis n'ont pas le même schéma normalisé et ordonné.")
            ignored_columns.update(set(headers) - set(CIC_REQUIRED_COLUMNS) - {CIC_LABEL_COLUMN})
            file_manifest[-1]["label_column_present"] = CIC_LABEL_COLUMN in headers

            expected_file_day = EXPECTED_CIC_FILES[file_path.name]
            observed_file_days: set[date] = set()
            for raw_values in reader:
                row_number = reader.line_num
                rows_seen += 1
                file_stats["rows_seen"] += 1
                if not raw_values or (
                    len(raw_values) == len(headers)
                    and all(not value.strip() for value in raw_values)
                ):
                    blank_records += 1
                    file_stats["blank_records"] += 1
                    counts = file_stats["non_data_rows_by_reason"]
                    counts["blank_record"] = counts.get("blank_record", 0) + 1
                    continue

                data_rows_seen += 1
                file_stats["data_rows_seen"] += 1
                if len(raw_values) != len(headers):
                    file_stats["rejected_rows"].add(row_number)
                    counts = file_stats["exclusions_by_reason"]
                    counts["malformed_row"] = counts.get("malformed_row", 0) + 1
                    continue
                row = dict(zip(headers, raw_values, strict=True))
                label = normalize_label(row.get("Label"))
                if label is None:
                    file_stats["missing_label_rows"] += 1
                elif label != BENIGN_LABEL and label not in RECOGNIZED_ATTACK_LABELS:
                    file_stats["unknown_label_rows"] += 1
                dedup_payload = {key: value for key, value in row.items() if key != CIC_LABEL_COLUMN}
                row_fingerprint = hashlib.sha256(
                    json.dumps(dedup_payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
                ).hexdigest()
                raw_fingerprint = hashlib.sha256(
                    json.dumps(row, sort_keys=True, separators=(",", ":")).encode("utf-8")
                ).hexdigest()
                occurrence = {"file": file_path.name, "row": row_number, "label": label}
                representative_index = fingerprint_to_index.get(row_fingerprint, -1)
                if row_fingerprint not in fingerprint_to_index:
                    fingerprint_to_index[row_fingerprint] = -1
                    duplicate_group = None
                else:
                    duplicate_group = duplicate_groups.get(row_fingerprint)
                    if duplicate_group is None:
                        first = (
                            {
                                "file": records[representative_index].source_file,
                                "row": records[representative_index].source_row,
                                "label": records[representative_index].label,
                            }
                            if representative_index >= 0
                            else first_invalid_occurrence[row_fingerprint]
                        )
                        duplicate_group = {
                            "fingerprint_sha256": row_fingerprint,
                            "occurrences": [first],
                            "labels_seen": {first["label"]} if first["label"] is not None else set(),
                        }
                        duplicate_groups[row_fingerprint] = duplicate_group
                    duplicate_group["occurrences"].append(occurrence)
                    if label is not None:
                        duplicate_group["labels_seen"].add(label)

                raw_first = raw_first_occurrences.get(raw_fingerprint)
                if raw_first is None:
                    raw_first_occurrences[raw_fingerprint] = (
                        file_path.name,
                        row_number,
                        label,
                    )
                else:
                    raw_group = raw_duplicate_groups.setdefault(
                        raw_fingerprint,
                        {
                            "fingerprint_sha256": raw_fingerprint,
                            "occurrences": [
                                {"file": raw_first[0], "row": raw_first[1], "label": raw_first[2]}
                            ],
                        },
                    )
                    raw_group["occurrences"].append(occurrence)

                row_reasons: list[str] = []
                try:
                    timestamp = _parse_timestamp(row.get("Timestamp") or "")
                    observed_file_days.add(timestamp.date())
                    if timestamp.date() != expected_file_day:
                        raise DatasetValidationError(
                            f"La date de {file_path.name} ne correspond pas à son jour attendu."
                        )
                except TimestampValidationError as error:
                    timestamp = None
                    row_reasons.append(error.reason)
                try:
                    row_missing_counts: dict[str, int] = {}
                    features = _row_features(row, row_missing_counts)
                    for name, count in row_missing_counts.items():
                        missing_counts[name] = missing_counts.get(name, 0) + count
                        file_missing = file_stats["missing_values_in_contract"]
                        file_missing[name] = file_missing.get(name, 0) + count
                except ValueError as error:
                    reason = str(error).split(":", maxsplit=1)[0]
                    row_reasons.append(f"invalid_feature:{reason}")
                for reason in row_reasons:
                    counts = file_stats["exclusions_by_reason"]
                    counts[reason] = counts.get(reason, 0) + 1
                    file_stats["rejected_rows"].add(row_number)
                if duplicate_group is not None:
                    file_stats["duplicate_rows"] += 1

                if row_reasons:
                    if duplicate_group is None:
                        first_invalid_occurrence[row_fingerprint] = occurrence
                    continue

                feature_fingerprint = _feature_fingerprint(features)
                conflict_scope = (
                    label_conflict_scope_by_day.get(expected_file_day, expected_file_day.isoformat())
                    if label_conflict_scope_by_day is not None
                    else expected_file_day.isoformat()
                )
                if not conflict_scope:
                    raise ValueError("Le périmètre de conflit des labels doit être non vide.")
                conflict_group = feature_conflict_groups.setdefault(
                    (feature_fingerprint, conflict_scope),
                    {"labels_seen": set(), "record_indices": []},
                )
                if label is not None:
                    conflict_group["labels_seen"].add(label)
                conflict_group["record_indices"].append(len(records))

                normalized_label = label
                is_attack = (
                    False if normalized_label == BENIGN_LABEL
                    else True if normalized_label in RECOGNIZED_ATTACK_LABELS
                    else None
                )
                if duplicate_group is None:
                    fingerprint_to_index[row_fingerprint] = len(records)
                records.append(
                    CicFlowRecord(
                        features=features,
                        timestamp=timestamp,
                        source_file=file_path.name,
                        source_row=row_number,
                        label=normalized_label,
                        is_attack=is_attack,
                        non_label_fingerprint=row_fingerprint,
                    )
                )
            if observed_file_days and observed_file_days != {expected_file_day}:
                raise DatasetValidationError(
                    f"Les dates de {file_path.name} ne correspondent pas exclusivement à son jour attendu."
                )

    duplicate_group_reports = []
    for group in duplicate_groups.values():
        labels = sorted(group.pop("labels_seen"))
        conflict = len(labels) > 1
        if len(group["occurrences"]) < 2:
            continue
        duplicate_group_reports.append(
            {
                **group,
                "labels": labels,
                "label_conflict": conflict,
                "policy": "all valid occurrences retained for partition analysis; fit uses one deterministic representative; conflicting labels are not evaluable",
            }
        )
    for group in feature_conflict_groups.values():
        labels = sorted(group["labels_seen"])
        if len(labels) > 1:
            for index in group["record_indices"]:
                records[index] = replace(
                    records[index],
                    label=None,
                    is_attack=None,
                    label_conflict=True,
                    label_conflict_labels=tuple(labels),
                )
    raw_duplicate_group_reports = [
        group for group in raw_duplicate_groups.values() if len(group["occurrences"]) > 1
    ]

    file_report: dict[str, dict[str, Any]] = {}
    for file_name, stats in per_file.items():
        file_rows = stats["rows_seen"]
        rejected = len(stats["rejected_rows"])
        file_report[file_name] = {
            "rows_seen": file_rows,
            "data_rows_seen": stats["data_rows_seen"],
            "blank_records": stats["blank_records"],
            "non_data_rows_by_reason": stats["non_data_rows_by_reason"],
            "rows_rejected": rejected,
            "exclusion_rate": (
                rejected / stats["data_rows_seen"] if stats["data_rows_seen"] else 0.0
            ),
            "exclusions_by_reason": stats["exclusions_by_reason"],
            "exclusion_rate_by_reason": {
                reason: count / stats["data_rows_seen"] if stats["data_rows_seen"] else 0.0
                for reason, count in stats["exclusions_by_reason"].items()
            },
            "missing_label_rows": stats["missing_label_rows"],
            "unknown_label_rows": stats["unknown_label_rows"],
            "duplicate_rows": stats["duplicate_rows"],
            "duplicate_rate": (
                stats["duplicate_rows"] / stats["data_rows_seen"]
                if stats["data_rows_seen"]
                else 0.0
            ),
            "missing_values_in_contract": stats["missing_values_in_contract"],
        }
    rows_rejected = sum(item["rows_rejected"] for item in file_report.values())

    report: dict[str, Any] = {
        "dataset": "CIC-IDS2017",
        "feature_contract": FEATURE_CONTRACT,
        "headers_normalization": "UTF-8 BOM and outer whitespace removed; canonical names otherwise case-sensitive",
        "timestamp_format": "day/month/year with H:mm, H:mm:ss, or legacy hh:mm:ss AM/PM",
        "timestamp_formats_accepted": list(CIC_TIMESTAMP_FORMATS_ACCEPTED),
        "timestamp_format_source": CIC_TIMESTAMP_FORMAT_SOURCE,
        "timestamp_date_order_note": CIC_TIMESTAMP_DATE_ORDER_NOTE,
        "timestamp_documentation_note": "CIC-IDS2017 documentation gives capture dates; serialization syntax is taken from the CICFlowMeter flow generator source.",
        "input_files": file_manifest,
        "expected_files": sorted(EXPECTED_CIC_FILES),
        "missing_expected_files": sorted(
            set(EXPECTED_CIC_FILES) - {item["name"] for item in file_manifest}
        ),
        "duplicate_header_columns": duplicate_header_columns,
        "required_columns": list(CIC_REQUIRED_COLUMNS),
        "label_column": CIC_LABEL_COLUMN,
        "ignored_columns": sorted(ignored_columns),
        "rows_seen": rows_seen,
        "data_rows_seen": data_rows_seen,
        "blank_records": blank_records,
        "rows_rejected": rows_rejected,
        "non_data_rows_by_reason": (
            {"blank_record": blank_records} if blank_records else {}
        ),
        "quality_exclusion_rate": (
            rows_rejected / data_rows_seen if data_rows_seen else 0.0
        ),
        "per_file_quality": file_report,
        "rows_retained_for_features": len(records),
        "duplicate_groups": duplicate_group_reports,
        "duplicate_group_count": len(duplicate_group_reports),
        "duplicate_rows_count": sum(item["duplicate_rows"] for item in file_report.values()),
        "raw_duplicate_groups": raw_duplicate_group_reports,
        "raw_duplicate_group_count": len(raw_duplicate_group_reports),
        "raw_duplicate_rows_count": sum(len(item["occurrences"]) - 1 for item in raw_duplicate_group_reports),
        "raw_duplicate_definition": "Identical parsed CSV field values including Label; CSV quoting/byte encoding are not compared",
        "label_conflict_group_count": sum(item["label_conflict"] for item in duplicate_group_reports),
        "missing_values_in_contract": missing_counts,
        "recognized_attack_labels": sorted(RECOGNIZED_ATTACK_LABELS),
        "label_taxonomy_source": CIC_LABEL_TAXONOMY_SOURCE,
        "label_rule": "BENIGN is negative; only explicitly recognized CIC labels are positive; missing and unknown labels are not evaluable",
        "duplicate_rule": "Raw duplicates include Label; non-Label duplicates are counted separately; all feature-valid occurrences are retained for partition analysis and one deterministic representative is selected for fit",
        "timestamp_days": sorted({record.timestamp.date().isoformat() for record in records}),
    }
    return records, report


def partition_by_day(records: list[CicFlowRecord]) -> dict[str, list[CicFlowRecord]]:
    """Create the fixed chronological train/validation/test groups."""
    day_groups = {capture_day: [] for capture_day in EXPECTED_DAYS}
    for record in records:
        day = record.timestamp.date()
        if day not in day_groups:
            raise DatasetValidationError(f"Jour de capture inattendu : {day.isoformat()}")
        day_groups[day].append(record)
    missing_days = [day.isoformat() for day, group in day_groups.items() if not group]
    if missing_days:
        raise DatasetValidationError(f"Journées requises absentes : {', '.join(missing_days)}")
    return {
        "train": day_groups[EXPECTED_DAYS[0]],
        "validation": day_groups[EXPECTED_DAYS[1]] + day_groups[EXPECTED_DAYS[2]],
        "test": day_groups[EXPECTED_DAYS[3]] + day_groups[EXPECTED_DAYS[4]],
    }