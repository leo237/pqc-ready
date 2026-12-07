import copy
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))

import check_data  # noqa: E402

PROBE_CELL = {
    "status": "ready",
    "algorithms": ["X25519MLKEM768 key exchange (hybrid ML-KEM)"],
    "hosts": [{"host": "www.example.com", "reachable": True, "group": "X25519MLKEM768"}],
    "checked_at": "2026-12-07",
    "method": "probe",
    "source": None,
}
CLAIM_CELL = {
    "status": "ready",
    "algorithms": ["AES-256"],
    "method": "official_claim",
    "source": {"url": "https://example.com/security", "title": "Security"},
}
VALID = {
    "schema_version": 1,
    "organizations": [
        {
            "id": "acme",
            "name": "Acme",
            "industry": "Banking",
            "country": "US",
            "dimensions": {
                "transit_public": PROBE_CELL,
                "transit_internal": {"status": "unknown"},
                "at_rest": CLAIM_CELL,
            },
        }
    ],
}


def with_cell(dim, cell):
    data = copy.deepcopy(VALID)
    data["organizations"][0]["dimensions"][dim] = cell
    return data


class CheckDataTest(unittest.TestCase):
    def assertFailsWith(self, data, fragment):
        problems = check_data.check(data)
        self.assertTrue(any(fragment in p for p in problems), problems)
        self.assertTrue(all("Acme" in p or "acme" in p or "organizations" in p for p in problems), problems)

    def test_valid_data_passes(self):
        self.assertEqual(check_data.check(VALID), [])

    def test_evidence_cell_without_algorithms_fails(self):
        cell = dict(PROBE_CELL, algorithms=[])
        self.assertFailsWith(with_cell("transit_public", cell), "non-empty 'algorithms'")

    def test_transit_public_evidence_must_come_from_probe(self):
        self.assertFailsWith(with_cell("transit_public", CLAIM_CELL), "method 'probe'")

    def test_internal_and_at_rest_evidence_must_be_official_claims(self):
        for dim in ("transit_internal", "at_rest"):
            with self.subTest(dim=dim):
                self.assertFailsWith(with_cell(dim, PROBE_CELL), "method 'official_claim'")

    def test_official_claim_needs_https_source(self):
        for source in (None, {"url": "http://example.com"}, {"title": "no url"}):
            with self.subTest(source=source):
                self.assertFailsWith(with_cell("at_rest", dict(CLAIM_CELL, source=source)), "https://")

    def test_ready_at_rest_must_name_aes_256(self):
        self.assertFailsWith(with_cell("at_rest", dict(CLAIM_CELL, algorithms=["AES-128"])), "AES-256")
        self.assertEqual(check_data.check(with_cell("at_rest", dict(CLAIM_CELL, algorithms=["AES 256-GCM"]))), [])

    def test_country_must_be_iso_alpha2(self):
        for country in ("USA", "us", "XX", None):
            with self.subTest(country=country):
                data = copy.deepcopy(VALID)
                data["organizations"][0]["country"] = country
                self.assertFailsWith(data, "ISO 3166-1")

    def test_duplicate_ids_fail(self):
        data = copy.deepcopy(VALID)
        data["organizations"].append(copy.deepcopy(data["organizations"][0]))
        self.assertFailsWith(data, "duplicate id")

    def test_probe_cell_needs_hosts_and_checked_at(self):
        no_hosts = {k: v for k, v in PROBE_CELL.items() if k != "hosts"}
        self.assertFailsWith(with_cell("transit_public", no_hosts), "'hosts'")
        no_date = {k: v for k, v in PROBE_CELL.items() if k != "checked_at"}
        self.assertFailsWith(with_cell("transit_public", no_date), "checked_at")

    def test_unknown_cells_need_no_evidence(self):
        self.assertEqual(check_data.check(with_cell("transit_public", {"status": "unknown"})), [])

    def test_organizations_must_be_an_array(self):
        self.assertEqual(check_data.check({"organizations": {}}), ["file: 'organizations' must be an array"])

    def test_cli_exit_codes(self):
        script = ROOT / "tools" / "check_data.py"
        ok = subprocess.run([sys.executable, str(script)], capture_output=True, text=True)
        self.assertEqual(ok.returncode, 0, ok.stdout)
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "bad.json"
            bad.write_text(json.dumps(with_cell("at_rest", dict(CLAIM_CELL, algorithms=["AES-128"]))))
            fail = subprocess.run([sys.executable, str(script), str(bad)], capture_output=True, text=True)
            self.assertEqual(fail.returncode, 1)
            self.assertIn("Acme / at_rest", fail.stdout)

    def test_host_without_reachable_field_counts_as_reachable(self):
        cell = dict(PROBE_CELL, hosts=[{"host": "www.example.com", "group": "X25519MLKEM768"}])
        self.assertEqual(check_data.check(with_cell("transit_public", cell)), [])

    def test_status_must_be_a_known_value(self):
        self.assertFailsWith(with_cell("at_rest", {"status": "Ready"}), "status")

    def test_probe_status_must_match_its_hosts(self):
        cell = dict(PROBE_CELL, hosts=[{"host": "www.example.com", "reachable": True, "group": "X25519"}])
        self.assertFailsWith(with_cell("transit_public", cell), "does not match its hosts")



class ShippedDatasetTest(unittest.TestCase):
    """Rules every organization in the shipped data file must follow, plus the launch banks."""

    LAUNCH_BANKS = {
        "bank-of-america": ["www.bankofamerica.com", "secure.bankofamerica.com"],
        "wells-fargo": ["www.wellsfargo.com", "connect.secure.wellsfargo.com"],
        "chase": ["www.chase.com", "secure.chase.com"],
        "citi": ["www.citi.com", "online.citi.com"],
        "capital-one": ["www.capitalone.com", "verified.capitalone.com"],
    }

    def setUp(self):
        self.data = json.loads((ROOT / "site" / "data" / "organizations.json").read_text())
        self.orgs = self.data["organizations"]

    def test_passes_the_data_check(self):
        self.assertEqual(check_data.check(self.data), [])

    def test_includes_the_five_launch_banks_with_their_hosts(self):
        by_id = {o["id"]: o for o in self.orgs}
        for org_id, hosts in self.LAUNCH_BANKS.items():
            self.assertIn(org_id, by_id)
            self.assertEqual(by_id[org_id]["probe_hosts"], hosts, org_id)
            self.assertEqual((by_id[org_id]["industry"], by_id[org_id]["country"]), ("Banking", "US"))

    def test_ids_are_lowercase_slugs(self):
        for org in self.orgs:
            self.assertRegex(org["id"], r"^[a-z0-9]+(?:-[a-z0-9]+)*$", org["name"])

    def test_each_organization_probes_one_or_two_distinct_hosts(self):
        for org in self.orgs:
            hosts = org.get("probe_hosts", [])
            self.assertIn(len(hosts), (1, 2), org["name"])
            self.assertEqual(len(set(hosts)), len(hosts), org["name"])

    def test_each_transit_public_cell_comes_from_a_probe_of_its_hosts(self):
        for org in self.orgs:
            cell = org["dimensions"]["transit_public"]
            self.assertEqual(cell.get("method"), "probe", org["name"])
            self.assertEqual([h["host"] for h in cell["hosts"]], org["probe_hosts"], org["name"])

    def test_dimensions_without_official_claims_are_unknown(self):
        for org in self.orgs:
            for dim in ("transit_internal", "at_rest"):
                cell = org["dimensions"].get(dim, {"status": "unknown"})
                if cell.get("method") != "official_claim":
                    self.assertEqual(cell["status"], "unknown", f"{org['name']} {dim}")


if __name__ == "__main__":
    unittest.main()
