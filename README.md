# PQC Readiness Tracker

A small static site that tracks how ready organizations are for post-quantum cryptography (PQC).

**Live site:** https://leo237.github.io/pqc-ready/

Each organization has a status for three dimensions:

| Dimension | Evidence the tracker accepts |
|---|---|
| Transit (public) | A direct TLS test of the main website and the sign-in host (`tools/probe.py`) |
| Transit (internal) | An official source from the organization that names the algorithms in use |
| At rest | An official source that names the cipher. AES-256 is Ready; AES-128 is Not Ready |

A status is **PQC Ready**, **Not Ready**, or **Status Unknown**. Ready and Not Ready always name the algorithms. The (i) button shows the evidence. Without evidence, the status is Unknown.

## Layout

```
site/                      everything GitHub Pages serves
  index.html               page shell, filters, legend, methodology
  css/styles.css
  js/app.js                loads the data, then filters, sorts and renders the table
  data/organizations.json  the data (schema_version 1)
tools/
  probe.py                 tests public-transit key exchange, writes transit_public cells
  check_data.py            checks the data file against the evidence rules
tests/
  js/                      node:test unit tests for the page logic
  py/                      unittest tests for the probe and the data check
  e2e/                     Playwright browser tests
.github/workflows/pages.yml  tests, then deploys site/ to GitHub Pages on push to main
```

The site has no build step and no runtime dependencies. The page loads `data/organizations.json` at runtime, from the `DATA_URL` constant in `site/js/app.js`. To move to an API later, point `DATA_URL` at an endpoint that returns the same JSON shape. Then add that origin to `connect-src` in the page's Content Security Policy.

## Preview locally

```sh
python3 -m http.server 4173 -d site
# open http://127.0.0.1:4173/
```

You need a local server. Browsers block `fetch` from `file://` URLs.

## Update public-transit results

The probe needs OpenSSL 3.5 or later, for ML-KEM. The macOS system OpenSSL is too old.

```sh
brew install openssl@3
python3 tools/probe.py --dry-run              # print results only
python3 tools/probe.py                        # update site/data/organizations.json
python3 tools/probe.py --only citi            # one organization
python3 tools/probe.py --openssl /path/to/openssl
```

The probe makes one TLS handshake per host, offering `X25519MLKEM768:X25519:secp256r1:secp384r1`, the same groups a current Chrome or Firefox offers. It sends no HTTP request. It sets `transit_public` as follows:

- **ready**: every host negotiated a hybrid ML-KEM group.
- **not_ready**: any reachable host negotiated a classical group.
- **unknown**: anything else.

It changes only the `transit_public` cells and `updated_at`.

## Add an organization or an official claim

Edit `site/data/organizations.json`. A claim for `transit_internal` or `at_rest` looks like this:

```json
{
  "status": "ready",
  "algorithms": ["AES-256-GCM"],
  "method": "official_claim",
  "source": { "url": "https://example.com/security", "title": "Example security overview" }
}
```

Only the organization's own publications count: its website, its filings, or a named executive. Press coverage, vendor case studies and statements of plans do not count. Then run the check:

```sh
python3 tools/check_data.py
```

## Tests

```sh
npm ci
                                  # browser tests use your installed Google Chrome locally;
                                  # CI installs Playwright's Chromium instead
npm test                          # unit + python + data check + browser tests
```

## Deploy

Each push to `main` runs the tests. If they pass, `.github/workflows/pages.yml` deploys `site/` to GitHub Pages. Set Settings → Pages → Source to **GitHub Actions** before the first push, or re-run the workflow after setting it.
