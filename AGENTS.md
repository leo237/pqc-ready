# AGENTS.md

Guidance for coding agents working in this repository.

## What this is

The PQC Readiness Tracker is a static site that rates organizations' post-quantum cryptography
readiness on three dimensions: public transit, internal transit, and data at rest. It is live at
https://leo237.github.io/pqc-ready/. The methodology page, `site/how/index.html`, is served at `/how/`.

## Layout

| Path | What it is |
|---|---|
| `site/` | Everything GitHub Pages serves. No build step and no runtime dependencies. |
| `site/index.html`, `site/js/app.js`, `site/css/styles.css` | The tracker page. `app.js` loads the data at runtime from `DATA_URL`. |
| `site/how/index.html` | The methodology page. It is plain HTML and shares `styles.css`. |
| `site/data/organizations.json` | The data, `schema_version: 1`. |
| `tools/probe.py` | Tests public-transit key exchange with OpenSSL 3.5+ and writes `transit_public` cells. |
| `tools/check_data.py` | Checks the data file against the evidence rules below. |
| `tests/js/` | `node:test` unit tests for the page logic and static checks. |
| `tests/py/` | `unittest` tests for the probe and the data check. `fake_openssl.py` mimics real OpenSSL 3.5 output. |
| `tests/e2e/` | Playwright and axe browser tests. They serve the repo root and open `/site/`, so they run under a subpath. |
| `.github/workflows/pages.yml` | Test, then build, then deploy `site/` to Pages on push to `main`. |
| `.claude/skills/add-bank/` | The skill for adding and testing a new bank. |

## Commands

```sh
npm ci                                  # dev tooling only (Playwright, axe)
npm test                                # unit + python + data check + browser tests
npm run test:unit | test:py | check:data | test:e2e
python3 -m http.server 4173 -d site     # local preview at http://127.0.0.1:4173/
python3 tools/probe.py [--only ID] [--dry-run]   # needs OpenSSL 3.5+ (brew install openssl@3)
```

Locally, the browser tests use the installed Google Chrome (`channel: "chrome"`). CI installs
Playwright's Chromium instead.

## Evidence rules (do not relax)

A status is `ready`, `not_ready`, or `unknown`.
- `ready` and `not_ready` must name their `algorithms`.
- Missing or invalid data renders as `unknown`.

Public transit (`transit_public`) uses **the probe only** (`method: "probe"`):
- The probe tests the main website host and the consumer sign-in host.
- `ready` means every host negotiated a hybrid ML-KEM group.
- `not_ready` means any reachable host negotiated a classical group.
- Anything else is `unknown`.
- Signatures are recorded but never affect the status.

Internal transit and at rest use **official sources only** (`method: "official_claim"`, with an `https` `source.url`):
- Official means the organization's own site, its filings, or a named executive.
- The source must name the algorithm in use. Plans, press, vendor case studies, patents and job posts do not count.
- At rest: AES-256 is `ready` and AES-128 is `not_ready`.

`tools/check_data.py` enforces these rules, and CI runs it. Never hand-edit a `transit_public`
cell. Re-run the probe instead.

## Conventions

- **Security:** insert data into the DOM with `textContent` only. Never use `innerHTML`; a test enforces this. Links must use `http:` or `https:`.
- **No third-party resources.** Each page sets a CSP `<meta>` with `default-src 'self'`.
- **Relative paths only** in `site/`, with no leading `/`. The site lives under `/pqc-ready/`.
- **Main page:** keep it to the table, the filters and a footer. Methodology belongs on `/how/`.
- **Python** uses the standard library only. **JavaScript** has no runtime dependencies.
- **Tests:** a behavior change needs a test. Keep the tests deterministic: use `page.clock` with `pauseAt` for timers, and `reducedMotion: "reduce"` for axe.
- **Spec drafts** in `.agents/drafts/` are local and gitignored. Never commit them, and never cite them from code.

## Git and deploy

- Work on `main` or a branch off it. Commit only when asked.
- A push to `main` runs CI and deploys. The Pages source is "GitHub Actions".
- Workflow actions are pinned to commit SHAs. When bumping one, re-resolve the SHA from the release tag.

## Adding an organization

Use the `add-bank` skill (`.claude/skills/add-bank/SKILL.md`). Banks and brokerages are supported for now.
