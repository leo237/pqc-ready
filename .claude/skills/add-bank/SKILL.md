---
name: add-bank
description: Add a bank or a brokerage to the PQC Readiness Tracker and test it. Finds its sign-in host, probes its public TLS key exchange for post-quantum (ML-KEM) support, searches official sources for internal-transit and at-rest claims, and validates the data. Use when the user asks to add, test, track, or assess a bank or brokerage (or several) in this repo. Banking and Brokerage industries only for now.
---

# Add a bank to the tracker

Adds one bank (repeat per bank) to `site/data/organizations.json` and fills its three dimensions
under the evidence rules in `AGENTS.md`. Work from the repository root.

Inputs: the bank's name. Ask the user only for what you cannot find: the country, if the
name is ambiguous ("Santander" exists in several countries), or the sign-in host, if step 3 fails.

Scope: **Banking and Brokerage only.** If asked for another industry, say the skill covers banks and
brokerages for now and stop.

For a **brokerage**, follow the same steps with `--industry Brokerage` in step 3:
- Name the brokerage brand customers open an account with, e.g. `Charles Schwab`, `Zerodha`.
- The sign-in host is the one for the retail trading account (web trading platform or client login).
- If the brokerage signs customers in through its parent bank's host (J.P. Morgan Self-Directed
  Investing on `secure.chase.com`), test that host and say so. A brand-new name is still needed.
- "Top N" brokerages: in the US rank by retail client assets; in India by NSE active clients.

## 1. Identify the bank

- **Name**: the brand customers know, e.g. `U.S. Bank`, not `U.S. Bancorp`.
- **id**: a lowercase slug, e.g. `us-bank`, `hsbc-uk`. Add a country suffix only to tell two entities apart.
- **Country**: the ISO 3166-1 alpha-2 code (`US`, `GB`, `DE`, …), for the country of the retail bank whose site you test.
- **Main website host**: the consumer home page host, e.g. `www.usbank.com`. Use the host the browser lands on after redirects.

Check that the bank is not already tracked:

```sh
grep -i '"name"' site/data/organizations.json
```

## 2. Find the sign-in host

The sign-in host is where the "Sign in" form posts, or where signed-in traffic goes. It is
often a different host behind a different CDN, and it is part of the public-transit rating.

```sh
python3 .claude/skills/add-bank/scripts/find_signin_hosts.py https://www.usbank.com/
```

The script fetches the home page once and ranks hosts on the bank's domain:
- `form` means a form posts there,
- `link` means sign-in URLs point there,
- `name` means the host name looks like a sign-in host (`secure.`, `online.`, …).

Pick the top candidate when it has `form` or `link` evidence. Skip a business, corporate or
commercial banking portal, such as "CashPro" or "Corporate Online". The tracker rates the
consumer (personal) sign-in host. When candidates are close, confirm with the link text on the
home page: the host behind "Log in to Internet Banking" or "Personal sign on" is the one.

If the bank has no retail banking (an investment or custody bank), test its main site plus the
client sign-in host it links to. Prefer a consumer brand where one exists, such as Marcus for
Goldman Sachs. Say so in your report.

If the bank is a group with several retail brands, test the group's main site plus the sign-in host
of its largest retail brand (BPCE → Caisse d'Epargne, BayernLB → DKB). For the central bank of a
cooperative group, test the shared online banking platform of its member banks (Iccrea → Relax Banking).

When asked for a country's "top N" banks, rank by total assets. Leave out state policy and development
banks with no everyday banking (KfW, China Development Bank, Cassa Depositi e Prestiti), and local
wholesale units of foreign groups the tracker already rates (J.P. Morgan SE).

- If the script says **no sign-in host found**, the form is probably on the main host. Then use that host only.
- If the fetch **fails or times out** (some banks block scripts), fetch the home page with the `web-fetch` agent. Ask it which host the "Sign in" / "Log in" link or form points to. If that also fails, ask the user.

The tracker's choices so far, as a reference:

| Bank | Sign-in host |
|---|---|
| Bank of America | `secure.bankofamerica.com` |
| Wells Fargo | `connect.secure.wellsfargo.com` |
| Chase | `secure.chase.com` |
| Citi | `online.citi.com` |
| Capital One | `verified.capitalone.com` |

## 3. Add the entry

```sh
python3 .claude/skills/add-bank/scripts/add_bank_entry.py \
  --id us-bank --name "U.S. Bank" --country US \
  --host www.usbank.com --host onlinebanking.usbank.com
```

Give the main host first. Give a second `--host` only if the sign-in host differs. The script
refuses a duplicate id or name, a bad country code, a URL instead of a bare host, or more than
two hosts. It sets every dimension to `unknown`.

## 4. Probe public transit

This needs OpenSSL 3.5 or later. `brew install openssl@3` provides it, and the probe finds it.

```sh
python3 tools/probe.py --only us-bank --dry-run   # look first
python3 tools/probe.py --only us-bank             # then write
```

The probe makes one TLS handshake per host, offering the groups a current browser offers, and
verifies the certificate. It sets `transit_public`:
- `ready`: every host negotiated a hybrid ML-KEM group (`X25519MLKEM768`, …).
- `not_ready`: any reachable host negotiated a classical group (`X25519`, `secp256r1`, static RSA). TLS 1.2 is always classical.
- `unknown`: no host was reachable, or some hosts were hybrid and the rest unreachable.

If a host is **unreachable**, read its `error`:
- a certificate failure on a host you picked by hand usually means the host is wrong,
- a timeout can be a network block. Re-run once. If it persists, keep the `unknown` result and tell the user.

Exit code 2 means OpenSSL lacks ML-KEM. Install `openssl@3`, or pass `--openssl PATH`.

## 5. Research internal transit and data at rest

Only **official sources** count:
- the bank's own website or engineering blog,
- its annual report or regulatory filing (10-K, 20-F, Pillar 3),
- a statement by a named executive.

Each must **name the algorithm in use**. Run a few searches, for example:

- `"<bank>" post-quantum cryptography`
- `"<bank>" ML-KEM OR "quantum-safe" OR "quantum safe" encryption`
- `"<bank>" "AES-256" "at rest"`
- `site:<bank domain> encryption at rest`

Rules (the full text is on the site's `/how` page, `site/how/index.html`):

| Finding | Cell |
|---|---|
| Official source names ML-KEM or a hybrid PQ group for internal traffic | `transit_internal: ready` |
| Official source names only classical key exchange for internal traffic | `transit_internal: not_ready` |
| Official source names **AES-256** for stored data | `at_rest: ready` |
| Official source names **AES-128** for stored data | `at_rest: not_ready` |
| Plans, pilots, "preparing for", "256-bit encryption" without a cipher, job posts, patents, press, vendor case studies | leave `unknown` |

An evidence cell looks like this:

```json
"at_rest": {
  "status": "ready",
  "algorithms": ["AES-256"],
  "method": "official_claim",
  "source": { "url": "https://www.examplebank.com/security", "title": "Example Bank security overview" }
}
```

Edit the JSON by hand for these cells. Never invent a source. If you are unsure whether a
source qualifies, leave the cell `unknown` and tell the user what you found. Expect `unknown`:
none of the five launch banks has a qualifying claim.

## 6. Validate

```sh
python3 tools/check_data.py   # evidence rules
npm test                      # all suites; the browser tests use your installed Chrome
```

Fix every failure before reporting. Do not weaken a test to make a new bank pass.

## 7. Preview and report

```sh
python3 -m http.server 4173 -d site   # open http://127.0.0.1:4173/
```

Report to the user, for each bank:
- the hosts tested, the negotiated group and TLS version per host, and the status;
- what you searched for internal transit and at rest, and any source used, or "no qualifying official source";
- any judgement call, such as the sign-in host choice or an unreachable host.

Do **not** commit or push unless the user asks. When they do, commit the data change on `main`. The
GitHub Actions workflow tests and redeploys `https://leo237.github.io/pqc-ready/`.

## Notes

- `tools/probe.py --only` also bumps the file-level `updated_at`. That is expected.
- To refresh every bank at once, run `python3 tools/probe.py` with no `--only`.
- The tests require the five launch banks with their hosts. A new bank only has to follow the general rules.
