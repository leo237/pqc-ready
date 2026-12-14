#!/usr/bin/env python3
"""Add a bank or brokerage to site/data/organizations.json with every dimension unknown.

Usage:
  add_bank_entry.py --id us-bank --name "U.S. Bank" --country US \
      --host www.usbank.com --host onlinebanking.usbank.com [--industry Brokerage] [--data PATH]

The industry is "Banking" (default) or "Brokerage". Run tools/probe.py --only ID afterwards to fill
transit_public. Refuses a duplicate id, a duplicate name, a bad country code,
or more than two hosts. Standard library only; writes the file in the same format
tools/probe.py uses (2-space JSON, trailing newline).
"""
import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / "tools"))
from check_data import ISO_ALPHA2  # noqa: E402

INDUSTRIES = ("Banking", "Brokerage")

HOST_RE = re.compile(r"^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$")
ID_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--id", required=True, help="lowercase slug, e.g. us-bank")
    ap.add_argument("--name", required=True, help="display name, e.g. 'U.S. Bank'")
    ap.add_argument("--country", required=True, help="ISO 3166-1 alpha-2 code, e.g. US")
    ap.add_argument("--host", action="append", required=True, help="main host first, then the sign-in host")
    ap.add_argument("--industry", default="Banking", choices=INDUSTRIES, help="default: Banking")
    ap.add_argument("--data", default=str(ROOT / "site" / "data" / "organizations.json"))
    args = ap.parse_args(argv)

    hosts = [h.strip().lower() for h in args.host]
    errors = []
    if not ID_RE.match(args.id):
        errors.append(f"id '{args.id}' must be a lowercase slug like 'us-bank'")
    if args.country not in ISO_ALPHA2:
        errors.append(f"country '{args.country}' is not an ISO 3166-1 alpha-2 code (use upper case, e.g. US)")
    if not 1 <= len(hosts) <= 2 or len(set(hosts)) != len(hosts):
        errors.append("give one or two distinct hosts: the main website, then the sign-in host if different")
    for h in hosts:
        if not HOST_RE.match(h):
            errors.append(f"'{h}' is not a bare host name (no scheme, path or port)")

    path = Path(args.data)
    data = json.loads(path.read_text(encoding="utf-8"))
    for org in data["organizations"]:
        if org.get("id") == args.id:
            errors.append(f"id '{args.id}' already exists")
        if org.get("name", "").casefold() == args.name.casefold():
            errors.append(f"'{args.name}' already exists as id '{org.get('id')}'")
    if errors:
        for e in errors:
            print(f"error: {e}", file=sys.stderr)
        return 1

    data["organizations"].append({
        "id": args.id,
        "name": args.name,
        "industry": args.industry,
        "country": args.country,
        "probe_hosts": hosts,
        "dimensions": {
            "transit_public": {"status": "unknown"},
            "transit_internal": {"status": "unknown"},
            "at_rest": {"status": "unknown"},
        },
    })
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"added {args.id} ({args.name}, {args.industry}, {args.country}) with hosts {', '.join(hosts)}")
    print(f"next: python3 tools/probe.py --only {args.id}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
