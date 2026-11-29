"""Checks for bounded model metadata parsing and evidence preservation."""

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import model_catalog as catalog


def vehicle_xml(items):
    return f"<CVehicleModelInfo__InitDataList><InitDatas>{items}</InitDatas></CVehicleModelInfo__InitDataList>"


def ped_xml(items):
    return f"<CPedModelInfo__InitDataList><InitDatas>{items}</InitDatas></CPedModelInfo__InitDataList>"


def ambient_xml(items):
    return f"<CAmbientModelSets><ModelSets><Item><Name>NOT_A_MODEL</Name><Models>{items}</Models></Item></ModelSets></CAmbientModelSets>"


class ModelCatalogTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def dataset(self, files):
        rows = []
        for name, text in files.items():
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            payload = text.encode("utf-8") if isinstance(text, str) else text
            path.write_bytes(payload)
            rows.append([name, len(payload), 0])
        (self.root / "manifest.json").write_text(json.dumps({"files": rows}), encoding="utf-8")
        return catalog.build_catalog(self.root)

    def test_vehicle_schema_and_xml_comments(self):
        result = self.dataset({"common/vehicles.meta": vehicle_xml("""
          <!-- <Item><modelName>fabricated</modelName></Item> -->
          <Item><modelName>  ADDER </modelName><gameName>ADDER</gameName>
          <type>VEHICLE_TYPE_CAR</type><vehicleClass>VC_SUPER</vehicleClass>
          <drivers><Item><modelName>not_a_vehicle</modelName></Item></drivers></Item>""")})
        self.assertEqual([entry["model"] for entry in result["vehicles"]], ["adder"])
        entry = result["vehicles"][0]
        self.assertEqual((entry["label"], entry["type"], entry["category"]), ("Adder", "car", "super"))
        self.assertEqual(entry["source"], "common/vehicles.meta")
        self.assertTrue(result["runtimeValidationRequired"])

    def test_namespaced_ped_definitions_and_presets_need_evidence(self):
        xml = ped_xml("<Item><Name>A_C_PIGEON</Name><Pedtype>ANIMAL</Pedtype></Item><Item><Name>player_zero</Name><Pedtype>CIVMALE</Pedtype></Item>")
        xml = xml.replace("<CPedModelInfo__InitDataList>", '<CPedModelInfo__InitDataList xmlns="urn:example">')
        result = self.dataset({"common/peds.meta": xml})
        self.assertEqual([entry["model"] for entry in result["morphs"]], ["a_c_pigeon", "player_zero"])
        self.assertEqual(result["morphs"][0]["type"], "animal")
        self.assertEqual(result["morphPresets"], ["a_c_pigeon"])
        self.assertNotIn("a_c_chop", str(result["morphs"]))

    def test_duplicates_merge_case_insensitively_and_keep_sources(self):
        result = self.dataset({
            "common/vehicles.meta": vehicle_xml("<Item><modelName>ADDER</modelName><vehicleClass>VC_SUPER</vehicleClass></Item><Item><modelName>adder</modelName></Item>"),
            "dlc/vehicles.meta": vehicle_xml("<Item><modelName>AdDeR</modelName></Item>"),
        })
        self.assertEqual(len(result["vehicles"]), 1)
        self.assertEqual(result["vehicles"][0]["category"], "super")
        self.assertEqual(result["vehicles"][0]["sources"], ["common/vehicles.meta", "dlc/vehicles.meta"])

    def test_ambient_fallback_and_definition_priority(self):
        result = self.dataset({
            "common/ambientpedmodelsets.meta": ambient_xml("<Item><Name>A_C_CAT_01</Name></Item><Item><Name>A_C_PIGEON</Name></Item>"),
            "common/peds.meta": ped_xml("<Item><Name>a_c_cat_01</Name><Pedtype>ANIMAL</Pedtype></Item>"),
        })
        cat, pigeon = result["morphs"]
        self.assertEqual(cat["evidence"], "metadata-definition")
        self.assertEqual(cat["source"], "common/peds.meta")
        self.assertEqual(len(cat["sources"]), 2)
        self.assertEqual(pigeon["evidence"], "metadata-reference")
        self.assertEqual(pigeon["categoryBasis"], "model-prefix")
        self.assertNotIn("not_a_model", str(result["morphs"]))

    def test_binary_ymt_cannot_inject_names(self):
        result = self.dataset({
            "x64/peds.ymt": b"PSIN\x00a_c_chop\x00a_c_pigeon\x00",
            "common/ambientpedmodelsets.meta": ambient_xml("<Item><Name>A_C_CAT_01</Name></Item>"),
        })
        self.assertEqual([entry["model"] for entry in result["morphs"]], ["a_c_cat_01"])
        self.assertEqual(result["coverage"]["morphs"], "ambient-reference-fallback")
        self.assertIn("binary_metadata_unsupported", [failure["code"] for failure in result["failures"]])

    def test_malformed_document_rejects_valid_prefix(self):
        result = self.dataset({"common/vehicles.meta": vehicle_xml("<Item><modelName>adder</modelName></Item>") + "<broken>"})
        self.assertEqual(result["vehicles"], [])
        self.assertIn("metadata_rejected", [failure["code"] for failure in result["failures"]])

    def test_wrong_xml_root_rejected(self):
        result = self.dataset({"common/peds.meta": "<arbitrary><Name>a_c_chop</Name></arbitrary>"})
        self.assertEqual(result["morphs"], [])
        self.assertIn("expected CPedModelInfo", result["failures"][0]["error"])

    def test_dtd_entity_rejected_including_utf16(self):
        xml = '<!DOCTYPE x [<!ENTITY animal "a_c_chop">]>' + ped_xml("<Item><Name>&animal;</Name></Item>")
        for payload in (xml.encode("utf-8"), xml.encode("utf-16")):
            with self.subTest(payload=payload[:15]):
                with self.assertRaises(catalog.MetadataError):
                    catalog.parse_metadata_xml(payload, "peds.meta", "ped")

    def test_invalid_identifiers_are_skipped_without_fabricating_models(self):
        invalid = ["../adder", "adder.yft", "0x123abc", "1234", "a-c-chop", "a_c_cat;alert", "null", "", "\u0430_c_chop", "a" * 65]
        items = "".join(f"<Item><Name>{name}</Name></Item>" for name in invalid)
        result = self.dataset({"peds.meta": ped_xml(items + "<Item><Name> A_C_CHOP </Name></Item>")})
        self.assertEqual([entry["model"] for entry in result["morphs"]], ["a_c_chop"])
        self.assertEqual(sum(failure["code"] == "invalid_model_identifier" for failure in result["failures"]), len(invalid))

    def test_only_manifest_metadata_is_read(self):
        unlisted = self.root / "peds.meta"
        unlisted.write_text(ped_xml("<Item><Name>a_c_chop</Name></Item>"), encoding="utf-8")
        result = self.dataset({"assets/huge.rpf": b"not actually a huge archive"})
        self.assertEqual(result["morphs"], [])
        self.assertEqual(result["sources"], [])

    def test_metadata_read_cap_is_recorded(self):
        with patch.object(catalog, "MAX_METADATA_BYTES", 32):
            result = self.dataset({"vehicles.meta": vehicle_xml("<Item><modelName>adder</modelName></Item>")})
        self.assertEqual(result["vehicles"], [])
        self.assertIn("read limit", result["failures"][0]["error"])

    def test_path_escape_is_rejected(self):
        (self.root / "manifest.json").write_text(json.dumps({"files": [["../vehicles.meta", 1, 0]]}), encoding="utf-8")
        result = catalog.build_catalog(self.root)
        self.assertEqual(result["vehicles"], [])
        self.assertEqual(result["failures"][0]["code"], "unsafe_source_path")

    def test_bad_manifest_is_recorded(self):
        (self.root / "manifest.json").write_text('{"files":{}}', encoding="utf-8")
        result = catalog.build_catalog(self.root)
        self.assertEqual(result["failures"][0]["code"], "invalid_manifest")

    def test_cli_writes_compact_output_deterministically(self):
        self.dataset({"vehicles.meta": vehicle_xml("<Item><modelName>adder</modelName></Item>")})
        output = self.root / "models.json"
        with patch("builtins.print"):
            self.assertEqual(catalog.main(["--data", str(self.root), "--output", str(output)]), 0)
        first = output.read_bytes()
        self.assertIn(b'"vehicles":[', first)
        self.assertNotIn(b'"vehicles": [', first)
        with patch("builtins.print"):
            catalog.main(["--data", str(self.root), "--output", str(output)])
        self.assertEqual(first, output.read_bytes())


if __name__ == "__main__":
    unittest.main()
