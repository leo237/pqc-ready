#!/usr/bin/env python3
"""Suggest a bank's sign-in host from its home page.

Usage: find_signin_hosts.py https://www.examplebank.com/

Fetches the page once (browser User-Agent), then lists hosts on the same domain
that look like sign-in endpoints, with the evidence for each:
  form   a <form action> posts there
  link   an href or URL string mentions sign-in / logon / login / auth
  name   the host name itself looks like a sign-in host (secure., login., online., ...)
The top candidate is a suggestion only: confirm it before adding it to probe_hosts.
Standard library only. Makes one HTTPS request.
"""
import re
import sys
import urllib.request
from collections import defaultdict
from urllib.parse import urlparse

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")
SIGNIN_PATH = re.compile(r"sign[-_]?(?:in|on)|log[-_]?(?:in|on)|/auth\b|/auth/", re.I)
SIGNIN_HOST = re.compile(r"^(?:www\.)?(?:secure|login|logon|signin|signon|auth|online|verified|connect|my|banking|onlinebanking|internetbanking|netbanking|retail)\b", re.I)
# Hosts that are rarely a customer sign-in endpoint.
NOISE = re.compile(r"(?:^|[.-])(?:dev\d*|sit\w*|uat\w*|qa\d*|test\w*|preview\w*|review\w*|pt\d*|stage|staging|content\d*|static|cdn|assets?|images?|media)[.-]", re.I)


def base_domain(host: str) -> str:
    parts = host.split(".")
    return ".".join(parts[-2:]) if len(parts) >= 2 else host


def main(url: str) -> int:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html"})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            final = resp.geturl()
            html = resp.read().decode("utf-8", errors="replace")
    except Exception as exc:  # noqa: BLE001 - report any fetch failure plainly
        print(f"could not fetch {url}: {exc}")
        print("The site may block scripts. Open it in a browser, click 'Sign in', and note the host.")
        return 1
    # Pages often embed URLs in JSON with escaped slashes (https:\/\/online.example.com).
    html = html.replace("\\/", "/").replace("\\u002F", "/").replace("\\u002f", "/")
    main_host = urlparse(final).hostname or ""
    domain = base_domain(main_host)
    print(f"main host: {main_host}  (fetched {final}, {len(html)} bytes)")

    evidence = defaultdict(set)
    mentions = defaultdict(int)
    host_re = re.compile(r"https?://([a-z0-9.-]+\.%s)(/[^\"'\s<>]*)?" % re.escape(domain), re.I)

    for m in re.finditer(r"<form[^>]*\baction\s*=\s*[\"']([^\"']+)", html, re.I):
        action = m.group(1)
        host = urlparse(action).hostname or main_host
        if host.endswith(domain) and SIGNIN_PATH.search(action):
            evidence[host.lower()].add("form")
    for m in host_re.finditer(html):
        host, path = m.group(1).lower(), m.group(2) or ""
        mentions[host] += 1
        if SIGNIN_PATH.search(path):
            evidence[host].add("link")
        if SIGNIN_HOST.match(host):
            evidence[host].add("name")

    ranked = sorted(
        ((h, ev) for h, ev in evidence.items() if not NOISE.search(h)),
        key=lambda item: (-("form" in item[1]), -len(item[1]), -mentions[item[0]], item[0]),
    )
    if not ranked:
        print("no sign-in host found on the home page: the sign-in form may be on the main host itself")
        return 0
    print("candidates (best first):")
    for host, ev in ranked[:8]:
        flag = "  <- same as main host" if host == main_host else ""
        print(f"  {host:45s} {','.join(sorted(ev)):16s} {mentions[host]:3d} mentions{flag}")
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print(__doc__)
        sys.exit(2)
    sys.exit(main(sys.argv[1]))
