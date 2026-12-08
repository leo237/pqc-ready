#!/usr/bin/env python3
"""Test the TLS key exchange that each organization's web hosts negotiate.

For each host in `probe_hosts`, the probe makes exactly one TLS handshake with
`openssl s_client`, offering the same groups as a current Chrome or Firefox.
It sends no HTTP request. It then sets the organization's `transit_public` cell:

  ready      every host negotiated an ML-KEM hybrid group
  not_ready  any reachable host negotiated a classical group
  unknown    anything else (no host reachable, or hybrid + unreachable)

Usage:
  tools/probe.py [--openssl PATH] [--data PATH] [--only ORG_ID] [--dry-run]

Needs OpenSSL 3.5 or later (for X25519MLKEM768). Exits 2 if the binary lacks it.
Uses only the Python standard library.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import asdict, dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATA = ROOT / "site" / "data" / "organizations.json"

BROWSER_GROUP_OFFER = "X25519MLKEM768:X25519:secp256r1:secp384r1"
HYBRID_GROUPS = frozenset({"X25519MLKEM768", "SecP256r1MLKEM768", "SecP384r1MLKEM1024"})
HANDSHAKE_TIMEOUT_S = 10.0

OPENSSL_CANDIDATES = (
    "/opt/homebrew/opt/openssl@3/bin/openssl",
    "/usr/local/opt/openssl@3/bin/openssl",
)

EXIT_NO_MLKEM = 2
EXIT_BAD_ARGS = 3


@dataclass
class HostResult:
    host: str
    reachable: bool
    group: str | None = None
    tls_version: str | None = None
    signature: str | None = None
    error: str | None = None

    def to_json(self) -> dict:
        data = {"host": self.host, "reachable": self.reachable}
        if self.reachable:
            data.update(group=self.group, tls_version=self.tls_version, signature=self.signature)
        else:
            data["error"] = self.error
        return data


def find_openssl(explicit: str | None) -> str | None:
    if explicit:
        return explicit
    if os.environ.get("OPENSSL"):
        return os.environ["OPENSSL"]
    for candidate in OPENSSL_CANDIDATES:
        if os.access(candidate, os.X_OK):
            return candidate
    return shutil.which("openssl")


def supports_mlkem(openssl: str) -> bool:
    try:
        out = subprocess.run(
            [openssl, "list", "-kem-algorithms"],
            capture_output=True, text=True, timeout=10, check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    return out.returncode == 0 and "X25519MLKEM768" in out.stdout


def _field(pattern: str, text: str) -> str | None:
    match = re.search(pattern, text, re.MULTILINE)
    return match.group(1).strip() if match else None


# OpenSSL names some curves differently from the TLS group names browsers and the IANA registry use.
CURVE_TO_GROUP = {"prime256v1": "secp256r1", "P-256": "secp256r1", "P-384": "secp384r1", "P-521": "secp521r1"}


def _error_line(output: str) -> str:
    lines = [line.strip() for line in output.splitlines() if line.strip()]
    for line in reversed(lines):
        if ":error:" in line or "errno" in line or "alert" in line:
            return line[:200]
    for line in reversed(lines):
        if line not in ("DONE", "CONNECTION ESTABLISHED") and not line.startswith("Connecting to"):
            return line[:200]
    return "handshake failed"


def parse_s_client(host: str, output: str) -> HostResult:
    """Turn `openssl s_client -brief` output into a HostResult.

    OpenSSL 3.5 prints `Negotiated TLS1.3 group:` only for KEM groups such as X25519MLKEM768.
    Classical key exchange appears as `Peer Temp Key: X25519, 253 bits` or
    `Peer Temp Key: ECDH, prime256v1, 256 bits`. Static RSA key exchange prints no temp key.
    """
    version = _field(r"^Protocol version:\s*(\S+)", output)
    signature = _field(r"^(?:Peer )?[Ss]ignature type:\s*(\S+)", output)
    cipher = _field(r"^Ciphersuite:\s*(\S+)", output)
    group = _field(r"^Negotiated TLS1\.3 group:\s*(\S+)", output)
    if group is None:
        group = _field(r"^(?:Server|Peer) Temp Key:\s*(?:ECDH,\s*)?([^,\s]+)", output)
        if group is not None:
            group = CURVE_TO_GROUP.get(group, group)
    if group is None and version and cipher:
        group = "RSA (static)"  # TLS 1.2 key transport: no forward secrecy, classical.
    verify_failed = re.search(r"verify (?:error|failed)", output) and not re.search(r"^Verification: OK", output, re.M)
    if version and group and not verify_failed:
        return HostResult(host, True, group, version, signature)
    return HostResult(host, False, error=_error_line(output))


def probe_host(host: str, openssl: str, timeout: float = HANDSHAKE_TIMEOUT_S) -> HostResult:
    """Make one TLS handshake to host:443 and record what was negotiated."""
    cmd = [
        openssl, "s_client",
        "-connect", f"{host}:443",
        "-servername", host,
        "-groups", BROWSER_GROUP_OFFER,
        # Refuse an unverified certificate, so a TLS-inspecting proxy is not reported as the host.
        "-verify_return_error",
        "-verify_hostname", host,
        # Browsers still connect to servers without RFC 5746 secure renegotiation; OpenSSL 3 refuses them.
        # Allow the handshake so the probe reads what a browser negotiates. Renegotiation itself never happens.
        "-legacy_server_connect",
        "-brief",
    ]
    try:
        # Empty stdin: s_client completes the handshake, sends no application data, and exits.
        proc = subprocess.run(cmd, input="", capture_output=True, text=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired:
        return HostResult(host, False, error=f"no handshake within {timeout:g} s")
    except OSError as exc:
        return HostResult(host, False, error=str(exc))
    return parse_s_client(host, proc.stdout + "\n" + proc.stderr)


def describe_group(group: str) -> str:
    if group in HYBRID_GROUPS:
        return f"{group} key exchange (hybrid ML-KEM)"
    return f"{group} key exchange (classical)"


def classify_org(results: list[HostResult], checked_at: str) -> dict:
    """Build the transit_public cell for one organization from its host results."""
    reachable = [r for r in results if r.reachable]
    if not reachable:
        status = "unknown"
    elif any(r.group not in HYBRID_GROUPS for r in reachable):
        status = "not_ready"
    elif len(reachable) == len(results):
        status = "ready"
    else:
        status = "unknown"

    algorithms: list[str] = []
    for r in reachable:
        for name in (describe_group(r.group), f"{r.signature} signature" if r.signature else None):
            if name and name not in algorithms:
                algorithms.append(name)

    cell: dict = {"status": status}
    if algorithms:
        cell["algorithms"] = algorithms
    cell["hosts"] = [r.to_json() for r in results]
    cell["checked_at"] = checked_at
    cell["method"] = "probe"
    cell["source"] = None
    return cell


def today_utc() -> str:
    return dt.datetime.now(dt.timezone.utc).date().isoformat()


def run(args: argparse.Namespace) -> int:
    openssl = find_openssl(args.openssl)
    if not openssl or not supports_mlkem(openssl):
        print(
            f"error: OpenSSL at {openssl or '(not found)'} lacks X25519MLKEM768. "
            "Install OpenSSL 3.5+ (e.g. `brew install openssl@3`) and pass --openssl.",
            file=sys.stderr,
        )
        return EXIT_NO_MLKEM

    data_path = Path(args.data)
    data = json.loads(data_path.read_text(encoding="utf-8"))
    orgs = data.get("organizations", [])
    if args.only:
        orgs = [o for o in orgs if o.get("id") == args.only]
        if not orgs:
            print(f"error: no organization with id '{args.only}'", file=sys.stderr)
            return EXIT_BAD_ARGS

    checked_at = today_utc()
    for org in orgs:
        if not org.get("probe_hosts"):
            print(f"skip: {org.get('id')} has no probe_hosts", file=sys.stderr)
    # Exactly one handshake per distinct host per run, even if a host is listed twice.
    unique_hosts = list(dict.fromkeys(h for o in orgs for h in (o.get("probe_hosts") or [])))

    # Hosts run in parallel so a full run stays short.
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        futures = {h: pool.submit(probe_host, h, openssl, args.timeout) for h in unique_hosts}
        results = {h: f.result() for h, f in futures.items()}

    for org in orgs:
        hosts = list(dict.fromkeys(org.get("probe_hosts") or []))
        if not hosts:
            continue
        host_results = [results[h] for h in hosts]
        for r in host_results:
            print(json.dumps(asdict(r)))
        cell = classify_org(host_results, checked_at)
        print(f"{org.get('id')}: transit_public = {cell['status']}")
        if not args.dry_run:
            org.setdefault("dimensions", {})["transit_public"] = cell

    if not args.dry_run:
        data["updated_at"] = checked_at
        write_atomic(data_path, json.dumps(data, indent=2, ensure_ascii=False) + "\n")
        print(f"wrote {data_path}")
    return 0


def write_atomic(path: Path, text: str) -> None:
    """Write to a temp file in the same folder, then rename, so a crash never leaves half a file."""
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.chmod(tmp, path.stat().st_mode & 0o777 if path.exists() else 0o644)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--openssl", help="path to an OpenSSL 3.5+ binary")
    parser.add_argument("--data", default=str(DEFAULT_DATA), help="data file to update")
    parser.add_argument("--only", metavar="ORG_ID", help="probe only this organization")
    parser.add_argument("--dry-run", action="store_true", help="print results; do not write")
    parser.add_argument("--timeout", type=float, default=HANDSHAKE_TIMEOUT_S, help=argparse.SUPPRESS)
    return parser.parse_args(argv)


if __name__ == "__main__":
    sys.exit(run(parse_args(sys.argv[1:])))
