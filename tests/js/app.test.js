import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import {
  DATA_URL,
  LoadError,
  countryName,
  distinctSorted,
  filterRows,
  isSafeUrl,
  loadData,
  normalizeCell,
  normalizeOrganizations,
  sortRows,
} from "../../site/js/app.js";

const siteFile = (p) => new URL(`../../site/${p}`, import.meta.url);

const ok = (body) => async () => ({ ok: true, status: 200, json: async () => body });

describe("loadData", () => {
  test("requests the relative DATA_URL by default", async () => {
    let requested;
    await loadData(undefined, async (url) => {
      requested = url;
      return { ok: true, status: 200, json: async () => ({ schema_version: 1, organizations: [] }) };
    });
    assert.equal(requested, "data/organizations.json");
    assert.equal(DATA_URL.startsWith("/"), false);
  });

  test("rejects a non-2xx response", async () => {
    await assert.rejects(loadData("x", async () => ({ ok: false, status: 404 })), LoadError);
  });

  test("rejects a network failure", async () => {
    await assert.rejects(loadData("x", async () => { throw new TypeError("offline"); }), LoadError);
  });

  test("rejects a body that is not JSON", async () => {
    const fetchImpl = async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("bad"); } });
    await assert.rejects(loadData("x", fetchImpl), LoadError);
  });

  test("rejects organizations that is not an array", async () => {
    await assert.rejects(loadData("x", ok({ organizations: {} })), LoadError);
  });

  test("warns but renders when schema_version is not 1", async (t) => {
    const warn = t.mock.method(console, "warn", () => {});
    const data = await loadData("x", ok({ schema_version: 2, organizations: [] }));
    assert.deepEqual(data.organizations, []);
    assert.equal(warn.mock.callCount(), 1);
  });
});

describe("normalizeCell", () => {
  test("missing cell is unknown", () => {
    assert.deepEqual(normalizeCell(undefined), { status: "unknown" });
  });

  test("unsupported status is unknown", () => {
    assert.deepEqual(normalizeCell({ status: "maybe", algorithms: ["AES-256"] }), { status: "unknown" });
  });

  test("evidence status without algorithms is unknown", () => {
    assert.deepEqual(normalizeCell({ status: "ready" }), { status: "unknown" });
    assert.deepEqual(normalizeCell({ status: "not_ready", algorithms: [] }), { status: "unknown" });
    assert.deepEqual(normalizeCell({ status: "ready", algorithms: [""] }), { status: "unknown" });
  });

  test("keeps evidence fields and ignores unknown fields", () => {
    const cell = normalizeCell({
      status: "not_ready",
      algorithms: ["X25519 key exchange (classical)"],
      hosts: [{ host: "www.example.com", reachable: true, group: "X25519", extra: 1 }],
      checked_at: "2026-12-07",
      method: "probe",
      future_field: { anything: true },
    });
    assert.deepEqual(cell, {
      status: "not_ready",
      algorithms: ["X25519 key exchange (classical)"],
      hosts: [{ host: "www.example.com", reachable: true, group: "X25519", tls_version: null }],
      checked_at: "2026-12-07",
      method: "probe",
    });
  });

  test("source title falls back to the URL", () => {
    const cell = normalizeCell({ status: "ready", algorithms: ["AES-256"], source: { url: "https://a.example/x" } });
    assert.deepEqual(cell.source, { url: "https://a.example/x", title: "https://a.example/x" });
  });
});

describe("normalizeOrganizations", () => {
  test("skips an organization without a name and warns", (t) => {
    const warn = t.mock.method(console, "warn", () => {});
    const rows = normalizeOrganizations([{ id: "x", industry: "Banking" }, { name: "Acme", country: "US" }]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, "Acme");
    assert.equal(warn.mock.callCount(), 1);
  });

  test("a missing dimension is unknown and others render", () => {
    const [row] = normalizeOrganizations([
      { name: "Acme", dimensions: { transit_public: { status: "ready", algorithms: ["X25519MLKEM768"] }, at_rest: { status: "ready" } } },
    ]);
    assert.equal(row.cells.transit_public.status, "ready");
    assert.equal(row.cells.transit_internal.status, "unknown");
    assert.equal(row.cells.at_rest.status, "unknown");
  });
});

describe("countryName", () => {
  test("maps ISO alpha-2 codes to English names", () => {
    assert.equal(countryName("US"), "United States");
    assert.equal(countryName("gb"), "United Kingdom");
  });
  test("returns empty string for a missing code", () => {
    assert.equal(countryName(undefined), "");
  });
});

const rows = normalizeOrganizations([
  { name: "Bravo Bank", industry: "Banking", country: "US", dimensions: { transit_public: { status: "not_ready", algorithms: ["X25519"] } } },
  { name: "alpha Insure", industry: "Insurance", country: "GB", dimensions: { transit_public: { status: "ready", algorithms: ["X25519MLKEM768"] } } },
  { name: "Charlie Bank", industry: "Banking", country: "GB" },
]);

describe("filterRows", () => {
  test("no filter returns every row", () => {
    assert.equal(filterRows(rows, {}).length, 3);
  });
  test("industry filter", () => {
    assert.deepEqual(filterRows(rows, { industry: "Banking" }).map((r) => r.name), ["Bravo Bank", "Charlie Bank"]);
  });
  test("country filter uses the display name", () => {
    assert.deepEqual(filterRows(rows, { country: "United Kingdom" }).map((r) => r.name), ["alpha Insure", "Charlie Bank"]);
  });
  test("both filters must match", () => {
    assert.deepEqual(filterRows(rows, { industry: "Banking", country: "United Kingdom" }).map((r) => r.name), ["Charlie Bank"]);
  });
  test("no match returns an empty list", () => {
    assert.deepEqual(filterRows(rows, { industry: "Retail" }), []);
  });
});

describe("sortRows", () => {
  test("default sort is name A to Z, case-insensitive", () => {
    assert.deepEqual(sortRows(rows).map((r) => r.name), ["alpha Insure", "Bravo Bank", "Charlie Bank"]);
  });
  test("descending reverses the order", () => {
    assert.deepEqual(sortRows(rows, { key: "name", direction: "descending" }).map((r) => r.name), ["Charlie Bank", "Bravo Bank", "alpha Insure"]);
  });
  test("dimension sort orders ready, not_ready, unknown", () => {
    assert.deepEqual(
      sortRows(rows, { key: "transit_public", direction: "ascending" }).map((r) => r.cells.transit_public.status),
      ["ready", "not_ready", "unknown"],
    );
  });
  test("does not mutate its input", () => {
    const before = rows.map((r) => r.name);
    sortRows(rows, { key: "name", direction: "descending" });
    assert.deepEqual(rows.map((r) => r.name), before);
  });
});

describe("helpers", () => {
  test("distinctSorted removes duplicates and blanks and sorts A to Z", () => {
    assert.deepEqual(distinctSorted(["b", "A", "b", ""]), ["A", "b"]);
  });
  test("isSafeUrl allows only http and https", () => {
    assert.equal(isSafeUrl("https://example.com"), true);
    assert.equal(isSafeUrl("http://example.com"), true);
    assert.equal(isSafeUrl("javascript:alert(1)"), false);
    assert.equal(isSafeUrl("data:text/html,x"), false);
    assert.equal(isSafeUrl("not a url"), false);
  });
});

describe("static site", () => {
  const html = readFileSync(siteFile("index.html"), "utf8");
  const js = readFileSync(siteFile("js/app.js"), "utf8");

  const how = readFileSync(siteFile("how/index.html"), "utf8");

  test("uses only relative paths for scripts, styles, icons and internal links", () => {
    for (const page of [html, how]) {
      const refs = [...page.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
      assert.ok(refs.length >= 3);
      for (const ref of refs) {
        if (ref.startsWith("https://github.com/leo237/pqc-ready")) continue; // outbound links, not loads
        assert.doesNotMatch(ref, /^(\/|https?:)/, ref);
      }
    }
  });

  test("declares a Content Security Policy with default-src 'self' on every page", () => {
    for (const page of [html, how]) {
      assert.match(page, /<meta http-equiv="Content-Security-Policy" content="default-src 'self';/);
    }
  });

  test("holds no organization data in HTML or JS", () => {
    for (const name of ["Bank of America", "Wells Fargo", "Capital One", "Citi", "Chase"]) {
      assert.equal(html.includes(name), false, `index.html mentions ${name}`);
      assert.equal(js.includes(name), false, `app.js mentions ${name}`);
    }
  });

  test("never assigns to innerHTML or outerHTML", () => {
    assert.doesNotMatch(js, /\b(innerHTML|outerHTML|insertAdjacentHTML)\b/);
  });

  test("page weight without data is under 100 KB", () => {
    const total = ["index.html", "js/app.js", "css/styles.css", "favicon.svg"]
      .reduce((sum, p) => sum + statSync(siteFile(p)).size, 0);
    assert.ok(total < 100 * 1024, `${total} bytes`);
  });
});
