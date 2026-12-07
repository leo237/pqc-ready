#!/usr/bin/env python3
"""Check site/data/organizations.json against the tracker's evidence rules.

Usage: tools/check_data.py [PATH]

Prints one line per problem and exits 1 if any rule fails, 0 otherwise.
Uses only the Python standard library.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

DEFAULT_PATH = Path(__file__).resolve().parent.parent / "site" / "data" / "organizations.json"

DIMENSIONS = ("transit_public", "transit_internal", "at_rest")
EVIDENCE_STATUSES = ("ready", "not_ready")

# ISO 3166-1 alpha-2 officially assigned codes.
ISO_ALPHA2 = frozenset("""
AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS
BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE
EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM
HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC
LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA
NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW
SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO
TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW
""".split())

AES_256 = re.compile(r"\bAES[-_ ]?256\b", re.IGNORECASE)


def check(data: object) -> list[str]:
    """Return a list of human-readable problems. An empty list means the data passes."""
    problems: list[str] = []
    if not isinstance(data, dict) or not isinstance(data.get("organizations"), list):
        return ["file: 'organizations' must be an array"]

    seen_ids: set[str] = set()
    for index, org in enumerate(data["organizations"]):
        if not isinstance(org, dict):
            problems.append(f"organizations[{index}]: must be an object")
            continue
        label = org.get("name") or org.get("id") or f"organizations[{index}]"

        org_id = org.get("id")
        if org_id in seen_ids:
            problems.append(f"{label}: duplicate id '{org_id}'")
        seen_ids.add(org_id)

        country = org.get("country")
        if not isinstance(country, str) or country not in ISO_ALPHA2:
            problems.append(f"{label}: country '{country}' is not an ISO 3166-1 alpha-2 code")

        dimensions = org.get("dimensions") or {}
        for dim in DIMENSIONS:
            cell = dimensions.get(dim)
            if cell is None:
                continue
            problems.extend(f"{label} / {dim}: {p}" for p in check_cell(dim, cell))
    return problems


HYBRID_GROUPS = frozenset({"X25519MLKEM768", "SecP256r1MLKEM768", "SecP384r1MLKEM1024"})


def expected_probe_status(hosts: list) -> str:
    """The public-transit rule: every host hybrid -> ready; any reachable classical -> not_ready."""
    reachable = [h for h in hosts if isinstance(h, dict) and h.get("reachable", True)]
    if not reachable:
        return "unknown"
    if any(h.get("group") not in HYBRID_GROUPS for h in reachable):
        return "not_ready"
    return "ready" if len(reachable) == len(hosts) else "unknown"


def check_cell(dim: str, cell: object) -> list[str]:
    if not isinstance(cell, dict):
        return ["cell must be an object"]
    problems: list[str] = []
    status = cell.get("status")
    method = cell.get("method")
    algorithms = cell.get("algorithms")

    if status not in ("ready", "not_ready", "unknown"):
        problems.append(f"status '{status}' is not one of ready, not_ready, unknown")

    if status in EVIDENCE_STATUSES:
        if not isinstance(algorithms, list) or not algorithms:
            problems.append(f"'{status}' cell needs a non-empty 'algorithms' array")
        expected = "probe" if dim == "transit_public" else "official_claim"
        if method != expected:
            problems.append(f"'{status}' cell must have method '{expected}', found '{method}'")

    if method == "official_claim":
        source = cell.get("source")
        url = source.get("url") if isinstance(source, dict) else None
        if not isinstance(url, str) or not url.lower().startswith("https://"):
            problems.append("official_claim cell needs a source.url that starts with https://")

    if method == "probe":
        if not isinstance(cell.get("hosts"), list) or not cell.get("hosts"):
            problems.append("probe cell needs a non-empty 'hosts' array")
        elif status != expected_probe_status(cell["hosts"]):
            problems.append(f"status '{status}' does not match its hosts ({expected_probe_status(cell['hosts'])})")
        if not cell.get("checked_at"):
            problems.append("probe cell needs 'checked_at'")

    if dim == "at_rest" and status == "ready":
        names = algorithms if isinstance(algorithms, list) else []
        if not any(isinstance(a, str) and AES_256.search(a) for a in names):
            problems.append("'ready' at_rest cell must name AES-256 in 'algorithms'")
    return problems


def main(argv: list[str]) -> int:
    path = Path(argv[1]) if len(argv) > 1 else DEFAULT_PATH
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"{path}: cannot read JSON: {exc}")
        return 1
    problems = check(data)
    for problem in problems:
        print(problem)
    if problems:
        print(f"{len(problems)} problem(s) in {path}")
        return 1
    print(f"OK: {path} ({len(data['organizations'])} organizations)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
