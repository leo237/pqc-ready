import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))

import probe  # noqa: E402
from probe import HostResult  # noqa: E402

FAKE = str(Path(__file__).with_name("fake_openssl.py"))
PROBE = str(ROOT / "tools" / "probe.py")


def hr(host, group=None):
    if group is None:
        return HostResult(host, False, error="unreachable")
    return HostResult(host, True, group, "TLSv1.3", "rsa_pss_rsae_sha256")


class ClassifyTest(unittest.TestCase):
    def status(self, *results):
        return probe.classify_org(list(results), "2026-12-07")["status"]

    def test_every_host_hybrid_is_ready(self):
        self.assertEqual(self.status(hr("a", "X25519MLKEM768"), hr("b", "SecP256r1MLKEM768")), "ready")

    def test_any_reachable_classical_host_is_not_ready(self):
        self.assertEqual(self.status(hr("a", "X25519MLKEM768"), hr("b", "X25519")), "not_ready")
        self.assertEqual(self.status(hr("a", "X25519"), hr("b")), "not_ready")

    def test_no_reachable_host_is_unknown(self):
        self.assertEqual(self.status(hr("a"), hr("b")), "unknown")

    def test_hybrid_plus_unreachable_is_unknown(self):
        self.assertEqual(self.status(hr("a", "X25519MLKEM768"), hr("b")), "unknown")

    def test_signature_does_not_affect_status(self):
        a = HostResult("a", True, "X25519MLKEM768", "TLSv1.3", "sha1WithRSAEncryption")
        self.assertEqual(self.status(a), "ready")

    def test_cell_fields(self):
        cell = probe.classify_org([hr("a", "X25519MLKEM768"), hr("b", "X25519MLKEM768")], "2026-12-07")
        self.assertEqual(cell["method"], "probe")
        self.assertEqual(cell["checked_at"], "2026-12-07")
        self.assertEqual(
            cell["algorithms"],
            ["X25519MLKEM768 key exchange (hybrid ML-KEM)", "rsa_pss_rsae_sha256 signature"],
        )
        self.assertEqual([h["host"] for h in cell["hosts"]], ["a", "b"])

    def test_unknown_cell_still_records_hosts(self):
        cell = probe.classify_org([hr("a"), hr("b")], "2026-12-07")
        self.assertNotIn("algorithms", cell)
        self.assertEqual([h["reachable"] for h in cell["hosts"]], [False, False])


class ProbeHostTest(unittest.TestCase):
    def setUp(self):
        self.log = tempfile.NamedTemporaryFile(delete=False, suffix=".jsonl").name
        os.environ["FAKE_LOG"] = self.log

    def tearDown(self):
        os.environ.pop("FAKE_LOG", None)
        os.unlink(self.log)

    def calls(self):
        return [json.loads(line) for line in Path(self.log).read_text().splitlines()]

    def test_hybrid_host(self):
        r = probe.probe_host("hybrid.example", FAKE)
        self.assertEqual((r.reachable, r.group, r.tls_version, r.signature),
                         (True, "X25519MLKEM768", "TLSv1.3", "ecdsa_secp256r1_sha256"))

    def test_classical_x25519_host_reads_peer_temp_key(self):
        r = probe.probe_host("classic.example", FAKE)
        self.assertEqual((r.reachable, r.group, r.tls_version), (True, "X25519", "TLSv1.3"))

    def test_p256_host_is_named_secp256r1_not_ecdh(self):
        r = probe.probe_host("p256.example", FAKE)
        self.assertEqual((r.reachable, r.group), (True, "secp256r1"))

    def test_static_rsa_host_is_reachable_and_classical(self):
        r = probe.probe_host("rsa.example", FAKE)
        self.assertEqual((r.reachable, r.group, r.tls_version), (True, "RSA (static)", "TLSv1.2"))
        cell = probe.classify_org([probe.probe_host("hybrid.example", FAKE), r], "2026-12-07")
        self.assertEqual(cell["status"], "not_ready")

    def test_certificate_failure_is_unreachable_with_a_useful_error(self):
        r = probe.probe_host("badcert.example", FAKE)
        self.assertFalse(r.reachable)
        self.assertIn("certificate verify failed", r.error)

    def test_default_handshake_timeout_is_10_seconds(self):
        self.assertEqual(probe.HANDSHAKE_TIMEOUT_S, 10.0)
        self.assertEqual(probe.probe_host.__defaults__, (10.0,))

    def test_tls12_host_reads_peer_temp_key(self):
        r = probe.probe_host("tls12.example", FAKE)
        self.assertEqual((r.group, r.tls_version), ("X25519", "TLSv1.2"))

    def test_timeout_is_unreachable(self):
        start = time.monotonic()
        r = probe.probe_host("slow.example", FAKE, timeout=0.5)
        self.assertFalse(r.reachable)
        self.assertIn("no handshake within", r.error)
        self.assertLess(time.monotonic() - start, 5)

    def test_refused_is_unreachable(self):
        r = probe.probe_host("refused.example", FAKE)
        self.assertFalse(r.reachable)
        self.assertIn("Connection refused", r.error)

    def test_one_handshake_with_sni_and_browser_offer_and_no_http(self):
        probe.probe_host("hybrid.example", FAKE)
        (call,) = self.calls()
        argv = call["argv"]
        self.assertEqual(argv[argv.index("-connect") + 1], "hybrid.example:443")
        self.assertEqual(argv[argv.index("-servername") + 1], "hybrid.example")
        self.assertEqual(argv[argv.index("-groups") + 1], "X25519MLKEM768:X25519:secp256r1:secp384r1")
        self.assertIn("-verify_return_error", argv)
        self.assertEqual(argv[argv.index("-verify_hostname") + 1], "hybrid.example")
        self.assertEqual(call["stdin"], "", "the probe must send no HTTP request")

    def test_allows_servers_without_secure_renegotiation_like_a_browser(self):
        probe.probe_host("hybrid.example", FAKE)
        (call,) = self.calls()
        self.assertIn("-legacy_server_connect", call["argv"])


class CliTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.data = Path(self.dir.name) / "orgs.json"
        doc = {
            "schema_version": 1,
            "updated_at": "2000-01-01",
            "organizations": [
                {
                    "id": "good", "name": "Good", "industry": "Banking", "country": "US",
                    "probe_hosts": ["hybrid.good", "hybrid2.good"],
                    "dimensions": {
                        "transit_public": {"status": "unknown"},
                        "transit_internal": {"status": "unknown"},
                        "at_rest": {"status": "ready", "algorithms": ["AES-256"], "method": "official_claim",
                                    "source": {"url": "https://good.example/sec", "title": "Sec"}},
                    },
                },
                {
                    "id": "weak", "name": "Weak", "industry": "Banking", "country": "US",
                    "probe_hosts": ["classic.weak"],
                    "dimensions": {"transit_public": {"status": "unknown"}},
                },
                {"id": "nohosts", "name": "No Hosts", "industry": "Banking", "country": "US", "dimensions": {}},
            ],
        }
        self.original = json.dumps(doc, indent=2) + "\n"
        self.data.write_text(self.original)

    def tearDown(self):
        self.dir.cleanup()

    def run_probe(self, *args, env=None):
        return subprocess.run(
            [sys.executable, PROBE, "--openssl", FAKE, "--data", str(self.data), *args],
            capture_output=True, text=True, env={**os.environ, **(env or {})},
        )

    def load(self):
        return json.loads(self.data.read_text())

    def test_missing_mlkem_exits_2_and_writes_nothing(self):
        result = self.run_probe(env={"FAKE_NO_MLKEM": "1"})
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(self.data.read_text(), self.original)

    def test_full_run_updates_only_transit_public_and_updated_at(self):
        before = self.load()
        result = self.run_probe()
        self.assertEqual(result.returncode, 0, result.stderr)
        after = self.load()

        self.assertEqual(after["organizations"][0]["dimensions"]["transit_public"]["status"], "ready")
        self.assertEqual(after["organizations"][1]["dimensions"]["transit_public"]["status"], "not_ready")
        self.assertNotEqual(after["updated_at"], "2000-01-01")
        self.assertIn("skip: nohosts", result.stderr)

        for b, a in zip(before["organizations"], after["organizations"]):
            b_dims, a_dims = b.get("dimensions", {}), a.get("dimensions", {})
            for dim in ("transit_internal", "at_rest"):
                self.assertEqual(b_dims.get(dim), a_dims.get(dim))
            self.assertEqual({k: v for k, v in b.items() if k != "dimensions"},
                             {k: v for k, v in a.items() if k != "dimensions"})
        self.assertEqual(after["organizations"][2], before["organizations"][2])

    def test_each_distinct_host_gets_exactly_one_handshake_per_run(self):
        doc = json.loads(self.original)
        doc["organizations"][1]["probe_hosts"] = ["classic.weak", "classic.weak", "hybrid.good"]
        self.data.write_text(json.dumps(doc))
        log = Path(self.dir.name) / "calls.jsonl"
        self.assertEqual(self.run_probe(env={"FAKE_LOG": str(log)}).returncode, 0)
        hosts = [json.loads(line)["argv"] for line in log.read_text().splitlines()]
        hosts = [a[a.index("-servername") + 1] for a in hosts if a[:1] == ["s_client"]]
        self.assertEqual(sorted(hosts), ["classic.weak", "hybrid.good", "hybrid2.good"])

    def test_only_limits_to_one_org(self):
        self.assertEqual(self.run_probe("--only", "weak").returncode, 0)
        after = self.load()
        self.assertEqual(after["organizations"][0]["dimensions"]["transit_public"], {"status": "unknown"})
        self.assertEqual(after["organizations"][1]["dimensions"]["transit_public"]["status"], "not_ready")

    def test_only_with_unknown_id_fails(self):
        result = self.run_probe("--only", "nope")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.data.read_text(), self.original)

    def test_write_keeps_the_file_mode(self):
        self.data.chmod(0o644)
        self.assertEqual(self.run_probe().returncode, 0)
        self.assertEqual(self.data.stat().st_mode & 0o777, 0o644)

    def test_dry_run_prints_and_writes_nothing(self):
        result = self.run_probe("--dry-run")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("good: transit_public = ready", result.stdout)
        self.assertEqual(self.data.read_text(), self.original)


if __name__ == "__main__":
    unittest.main()
