# PQC Readiness Tracker

Tracks how ready organizations are for **post-quantum cryptography (PQC)**: whether they protect data with algorithms a future quantum computer cannot break.

- **Tracker:** https://leo237.github.io/pqc-ready/
- **Methodology:** https://leo237.github.io/pqc-ready/how/

Each organization is rated on three dimensions:

| Dimension | How it is assessed |
|---|---|
| Transit (public) | A direct TLS test of the main website and the online banking sign-in host |
| Transit (internal) | Official claims only: the organization's own site, filings, or a named executive |
| At rest | Official claims only. AES-256 is Ready; AES-128 is Not Ready |

Each rating is **PQC Ready**, **Not Ready**, or **Status Unknown**. Ready and Not Ready always name the algorithms. The (i) next to a status shows the evidence. The full method, with its limits, is on the [How page](https://leo237.github.io/pqc-ready/how/).

## Quick start

```sh
git clone https://github.com/leo237/pqc-ready.git && cd pqc-ready
python3 -m http.server 4173 -d site     # preview at http://127.0.0.1:4173/
```

The site is plain HTML, CSS and JavaScript, with no build step and no runtime dependencies. It needs a local server because browsers block `fetch` from `file://` pages.

## Requirements

| For | You need |
|---|---|
| Previewing the site | Python 3 |
| Running the probe | OpenSSL **3.5 or later**: `brew install openssl@3` (the macOS system OpenSSL lacks ML-KEM) |
| Running the tests | Node 22+, Python 3.10+, Google Chrome (locally), then `npm ci` |

## Common tasks

### Refresh the public-transit results

```sh
python3 tools/probe.py --dry-run      # print what each host negotiates
python3 tools/probe.py                # write the results to site/data/organizations.json
python3 tools/probe.py --only citi    # one organization
```

The probe opens one TLS connection per host. It offers the same key exchange groups as a current browser and verifies the certificate. It sends no HTTP request. It updates only the `transit_public` cells and the file's `updated_at`.

### Add a bank or brokerage

With Claude Code, ask, for example, *"add U.S. Bank to the tracker"* or *"add Zerodha to the tracker"*. The [`add-bank` skill](.claude/skills/add-bank/SKILL.md) then finds the sign-in host, adds the entry, runs the probe, researches official claims, and validates the result. By hand:

```sh
python3 .claude/skills/add-bank/scripts/find_signin_hosts.py https://www.usbank.com/
python3 .claude/skills/add-bank/scripts/add_bank_entry.py --id us-bank --name "U.S. Bank" \
  --country US --host www.usbank.com --host onlinebanking.usbank.com
python3 tools/probe.py --only us-bank
python3 tools/check_data.py
```

### Record an official claim

Edit the organization's `transit_internal` or `at_rest` cell in `site/data/organizations.json`:

```json
{
  "status": "ready",
  "algorithms": ["AES-256"],
  "method": "official_claim",
  "source": { "url": "https://www.examplebank.com/security", "title": "Example Bank security overview" }
}
```

Then run `python3 tools/check_data.py`. Press coverage, vendor case studies, job posts and statements of plans do not count.

### Run the tests

```sh
npm ci
npm test            # all suites
npm run test:unit   # page logic (node:test)
npm run test:py     # probe and data check (unittest, no network)
npm run check:data  # evidence rules on the shipped data
npm run test:e2e    # browser tests and accessibility checks (Playwright + axe)
```

## Repository layout

```
site/                       served by GitHub Pages
  index.html                the tracker: filters, table, footer
  how/index.html            the methodology page (/how/)
  js/app.js                 loads, filters, sorts and renders the data
  css/styles.css            shared styles, light and dark
  data/organizations.json   the data
tools/
  probe.py                  public-transit TLS probe (OpenSSL 3.5+)
  check_data.py             evidence-rule checker
tests/                      js/ (node:test), py/ (unittest), e2e/ (Playwright)
.claude/skills/add-bank/    skill and helper scripts for adding banks and brokerages
.github/workflows/pages.yml test, then deploy site/ to GitHub Pages
AGENTS.md                   conventions for coding agents (CLAUDE.md imports it)
```

## Deployment

Each push to `main` runs every test. If they pass, GitHub Actions publishes `site/` to GitHub Pages (Settings → Pages → Source: **GitHub Actions**). Nothing outside `site/` is published.

To serve the data from an API later, point `DATA_URL` in `site/js/app.js` at an endpoint that returns the same JSON shape. Then add that origin to `connect-src` in the page's Content Security Policy.

## Corrections

Found an error, or an official source we missed? [Open an issue](https://github.com/leo237/pqc-ready/issues) with a link to the source.
