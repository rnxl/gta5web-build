"""Build a bounded, evidence-based GTA model index from an extracted data manifest.

The catalog records metadata definitions/references, not successful game streaming.
Every spawn or morph must still check IsModelInCdImage/IsModelValid and load the model.
Only manifest-listed metadata is opened; archives and model assets are never scanned.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path, PurePosixPath
import re
import sys
import xml.etree.ElementTree as ET


MAX_MANIFEST_BYTES = 16 * 1024 * 1024
MAX_METADATA_BYTES = 16 * 1024 * 1024
MAX_TOTAL_METADATA_BYTES = 64 * 1024 * 1024
MODEL_ID = re.compile(r"[a-z][a-z0-9_]{0,63}\Z", re.ASCII)
_KINDS = {
    "vehicles.meta": "vehicle",
    "peds.meta": "ped",
    "peds.ymt": "ped",
    "ambientpedmodelsets.meta": "ambient-ped",
}
# This is a preference list, not an availability list. It is intersected with evidence.
_PREFERRED_MORPHS = (
    "a_c_pigeon", "a_c_chop", "a_c_cat_01", "a_c_husky", "a_c_deer",
    "a_c_coyote", "a_c_seagull", "a_c_dolphin", "a_c_sharktiger",
)


class MetadataError(ValueError):
    """A metadata file cannot safely or reliably be interpreted as a model list."""


def canonical_model_id(value: str) -> str:
    """Normalize an evidenced identifier, rejecting paths, hashes and script text."""
    value = value.strip().lower()
    if not MODEL_ID.fullmatch(value) or value in {"null", "none"}:
        raise MetadataError("model identifier must be 1-64 ASCII letters/digits/underscores, starting with a letter")
    return value


def _failure(source: str, code: str, error: str) -> dict:
    return {"source": source, "code": code, "error": error}


def _read_bounded(path: Path, limit: int) -> bytes:
    if path.stat().st_size > limit:
        raise MetadataError(f"file exceeds the {limit}-byte read limit")
    with path.open("rb") as stream:
        payload = stream.read(limit + 1)
    if len(payload) > limit:
        raise MetadataError(f"file exceeds the {limit}-byte read limit")
    return payload


def _name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _child(parent: ET.Element, name: str) -> ET.Element | None:
    return next((child for child in parent if _name(child.tag) == name), None)


def _text(parent: ET.Element, name: str) -> str:
    child = _child(parent, name)
    return (child.text or "").strip() if child is not None else ""


def _items(container: ET.Element | None) -> list[ET.Element]:
    return [] if container is None else [child for child in container if _name(child.tag) == "Item"]


def _title(value: str) -> str:
    return value.replace("_", " ").strip().title()


def _ped_category(model: str, ped_type: str) -> tuple[str, str]:
    if ped_type:
        return ("animal" if "ANIMAL" in ped_type.upper() else "ped", "Pedtype")
    return ("animal" if model.startswith("a_c_") else "ped", "model-prefix")


def parse_metadata_xml(payload: bytes, source: str, kind: str) -> tuple[list[dict], list[dict]]:
    """Parse only known record locations; invalid records are reported and skipped.

    A malformed document rejects the whole file, including apparently valid prefixes.
    A model in a comment, texture field, arbitrary nested Item or entity is not evidence.
    Namespaces on otherwise standard XML are accepted.
    """
    if kind not in {"vehicle", "ped", "ambient-ped"}:
        raise MetadataError(f"unsupported metadata kind: {kind}")
    if len(payload) > MAX_METADATA_BYTES:
        raise MetadataError("metadata exceeds read limit")
    # Strip zero bytes for the declaration check so UTF-16/32 cannot bypass it.
    declarations = payload.replace(b"\x00", b"").upper()
    if b"<!DOCTYPE" in declarations or b"<!ENTITY" in declarations:
        raise MetadataError("DTD and entity declarations are not accepted")
    try:
        root = ET.fromstring(payload)
    except (ET.ParseError, ValueError) as error:
        raise MetadataError(f"invalid XML: {error}") from error

    expected = {"vehicle": "CVehicleModelInfo__InitDataList", "ped": "CPedModelInfo__InitDataList", "ambient-ped": "CAmbientModelSets"}[kind]
    if _name(root.tag) != expected:
        raise MetadataError(f"expected {expected} XML root, found {_name(root.tag)}")
    container_name = "ModelSets" if kind == "ambient-ped" else "InitDatas"
    container = _child(root, container_name)
    if container is None:
        raise MetadataError(f"missing {container_name} record container")
    records = _items(container)
    if kind == "ambient-ped":
        records = [record for group in records for record in _items(_child(group, "Models"))]

    entries, failures = [], []
    for index, record in enumerate(records, 1):
        raw_model = _text(record, "modelName" if kind == "vehicle" else "Name")
        try:
            model = canonical_model_id(raw_model)
        except MetadataError as error:
            failures.append(_failure(source, "invalid_model_identifier", f"record {index}: {error}"))
            continue
        evidence = "metadata-reference" if kind == "ambient-ped" else "metadata-definition"
        entry = {"model": model, "source": source, "sources": [source], "evidence": evidence}
        if kind == "vehicle":
            vehicle_type = _text(record, "type")
            vehicle_class = _text(record, "vehicleClass")
            game_name = _text(record, "gameName")
            entry.update({
                "label": _title(game_name or model),
                "type": vehicle_type.removeprefix("VEHICLE_TYPE_").lower() or "vehicle",
                "category": vehicle_class.removeprefix("VC_").lower() or "unknown",
                "categoryBasis": "vehicleClass" if vehicle_class else "unspecified",
            })
            if game_name:
                entry["displayNameKey"] = game_name
            if vehicle_type:
                entry["vehicleType"] = vehicle_type
        else:
            ped_type = _text(record, "Pedtype") or _text(record, "PedType")
            category, basis = _ped_category(model, ped_type)
            # Prefix removal is presentation only; identifiers always retain their prefix.
            label_model = model[4:] if model.startswith("a_c_") else model
            entry.update({"label": _title(label_model), "type": category, "category": category, "categoryBasis": basis})
            if ped_type:
                entry["pedType"] = ped_type
        entries.append(entry)
    return entries, failures


def _merge(target: dict[str, dict], entry: dict) -> None:
    previous = target.get(entry["model"])
    if previous is None:
        target[entry["model"]] = entry
        return
    sources = sorted(set(previous["sources"] + entry["sources"]))
    if previous["evidence"] == "metadata-reference" and entry["evidence"] == "metadata-definition":
        target[entry["model"]] = entry
        previous = entry
    else:
        for field, value in entry.items():
            existing = previous.get(field)
            if field not in previous or (isinstance(existing, str) and existing in {"", "unknown"}):
                previous[field] = value
    previous["sources"] = sources


def build_catalog(data_root: str | Path) -> dict:
    """Build a deterministic catalog using a manifest and bounded named metadata only."""
    root = Path(data_root).resolve()
    result = {
        "schemaVersion": 1,
        "evidence": "read",
        "runtimeValidationRequired": True,
        "coverage": {"vehicles": "none", "morphs": "none"},
        "vehicles": [], "morphs": [], "morphPresets": [], "sources": [], "failures": [],
    }
    failures = result["failures"]
    try:
        manifest = json.loads(_read_bounded(root / "manifest.json", MAX_MANIFEST_BYTES))
        rows = manifest["files"]
        if not isinstance(rows, list):
            raise MetadataError("manifest files must be a list")
    except (OSError, ValueError, KeyError, TypeError) as error:
        failures.append(_failure("manifest.json", "invalid_manifest", str(error)))
        return result

    candidates = []
    seen = set()
    for row in rows:
        if not isinstance(row, list) or not row or not isinstance(row[0], str):
            continue
        raw_path = row[0]
        path = PurePosixPath(raw_path.replace("\\", "/"))
        kind = _KINDS.get(path.name.lower())
        if kind is None:
            continue
        source = path.as_posix()
        if path.is_absolute() or ".." in path.parts or ":" in source:
            failures.append(_failure(raw_path, "unsafe_source_path", "metadata source must stay inside data root"))
            continue
        if len(row) < 2 or isinstance(row[1], bool) or not isinstance(row[1], int) or row[1] < 0:
            failures.append(_failure(source, "invalid_manifest_entry", "metadata size must be a non-negative integer"))
            continue
        key = source.casefold()
        if key not in seen:
            seen.add(key)
            candidates.append((source, kind, row[1]))

    vehicles, morphs = {}, {}
    total = 0
    # Definitions precede references and the base GTA level precedes test levels.
    for source, kind, declared_size in sorted(candidates, key=lambda value: (value[1] == "ambient-ped", value[0].casefold())):
        source_info = {"path": source, "kind": kind, "status": "rejected", "models": 0}
        result["sources"].append(source_info)
        try:
            path = (root / source).resolve()
            if not path.is_relative_to(root):
                raise MetadataError("resolved metadata source leaves data root")
            if declared_size > MAX_METADATA_BYTES:
                raise MetadataError("manifest metadata size exceeds read limit")
            remaining = MAX_TOTAL_METADATA_BYTES - total
            if remaining < 1:
                raise MetadataError("total metadata read budget exhausted")
            payload = _read_bounded(path, min(MAX_METADATA_BYTES, remaining))
            total += len(payload)
            if source.lower().endswith(".ymt") and not payload.lstrip(b"\xef\xbb\xbf \r\n\t").startswith(b"<"):
                failures.append(_failure(source, "binary_metadata_unsupported", "binary YMT is not an XML model definition; no model names were inferred"))
                continue
            entries, record_failures = parse_metadata_xml(payload, source, kind)
            failures.extend(record_failures)
            target = vehicles if kind == "vehicle" else morphs
            for entry in entries:
                _merge(target, entry)
            source_info.update({"status": "parsed", "models": len(entries)})
        except (OSError, MetadataError) as error:
            failures.append(_failure(source, "metadata_rejected", str(error)))

    result["vehicles"] = sorted(vehicles.values(), key=lambda entry: entry["model"])
    result["morphs"] = sorted(morphs.values(), key=lambda entry: entry["model"])
    result["morphPresets"] = [model for model in _PREFERRED_MORPHS if model in morphs]
    if vehicles:
        result["coverage"]["vehicles"] = "metadata-definitions"
    if morphs:
        result["coverage"]["morphs"] = "metadata-definitions" if any(entry["evidence"] == "metadata-definition" for entry in morphs.values()) else "ambient-reference-fallback"
    if not any(info["kind"] == "ped" and info["status"] == "parsed" for info in result["sources"]):
        failures.append(_failure("peds.meta", "missing_ped_definitions", "no readable XML ped definitions; ambient references do not establish a complete ped catalog"))
    if not vehicles:
        failures.append(_failure("vehicles.meta", "missing_vehicle_definitions", "no readable vehicle definitions were found in the manifest"))
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True, help="extracted data root containing manifest.json")
    parser.add_argument("--output", type=Path, required=True, help="compact models.json output")
    args = parser.parse_args(argv)
    catalog = build_catalog(args.data)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(json.dumps({"output": str(args.output), "vehicles": len(catalog["vehicles"]), "morphs": len(catalog["morphs"]), "failures": len(catalog["failures"])}))
    return 0 if catalog["vehicles"] or catalog["morphs"] else 1


if __name__ == "__main__":
    sys.exit(main())
