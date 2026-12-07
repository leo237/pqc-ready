import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readFileSync } from "node:fs";

const DATA_GLOB = "**/data/organizations.json";

const probeCell = (status, group, extra = {}) => ({
  status,
  algorithms: [`${group} key exchange`, "rsa_pss_rsae_sha256 signature"],
  hosts: [
    { host: "www.example.com", reachable: true, group },
    { host: "login.example.com", reachable: true, group, tls_version: "TLSv1.3" },
  ],
  checked_at: "2026-12-07",
  method: "probe",
  source: null,
  ...extra,
});

const FIXTURE = {
  schema_version: 1,
  updated_at: "2026-12-01",
  organizations: [
    {
      id: "zeta", name: "Zeta Bank", industry: "Banking", country: "US",
      dimensions: {
        transit_public: probeCell("not_ready", "X25519"),
        at_rest: {
          status: "ready", algorithms: ["AES-256"], method: "official_claim",
          source: { url: "https://zeta.example/security", title: "Zeta security page" },
        },
      },
    },
    {
      id: "alpha", name: "Alpha Insurance", industry: "Insurance", country: "GB",
      dimensions: {
        transit_public: probeCell("ready", "X25519MLKEM768"),
        transit_internal: {
          status: "not_ready", algorithms: ["RSA-2048"], method: "official_claim",
          source: { url: "javascript:alert(1)", title: "Bad link" },
        },
        at_rest: { status: "ready" },
      },
    },
    { id: "nameless", industry: "Banking", country: "US" },
    { id: "mid", name: "Mid Bank", industry: "Banking", country: "GB" },
  ],
};

async function serve(page, body, status = 200) {
  await page.route(DATA_GLOB, (route) =>
    route.fulfill({
      status,
      contentType: "application/json",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

// Freeze page time so timer-based behavior is deterministic. An installed clock otherwise keeps
// running in real time, and a loaded machine can fire the 150 ms close timer early.
async function freezeClock(page) {
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(now + 1000);
}

const rowNames = (page) => page.locator("#tracker tbody th[scope=row]").allTextContents();
const cell = (page, org, dim) =>
  page.locator("#tracker tbody tr", { has: page.locator("th", { hasText: org }) }).locator(`td[data-dimension="${dim}"]`);

test.describe("with the shipped data file", () => {
  test("loads relative data under a subpath and renders every organization", async ({ page }) => {
    const shipped = JSON.parse(readFileSync(new URL("../../site/data/organizations.json", import.meta.url), "utf8"));
    const requests = [];
    page.on("request", (r) => requests.push(new URL(r.url()).pathname));
    await page.goto("./");
    await expect(page.locator("#tracker tbody tr")).toHaveCount(shipped.organizations.length);
    expect(requests).toContain("/site/data/organizations.json");
    expect(await rowNames(page)).toEqual(expect.arrayContaining(["Bank of America", "Capital One", "Chase", "Citi", "Wells Fargo"]));
    await expect(page.locator("#as-of")).toHaveText(/^Data as of \d{4}-\d{2}-\d{2}$/);
  });

  test("loads nothing from another origin", async ({ page }) => {
    const origins = new Set();
    page.on("request", (r) => origins.add(new URL(r.url()).origin));
    await page.goto("./");
    await expect(page.locator("#tracker")).toBeVisible();
    await page.goto("how/");
    expect([...origins]).toEqual(["http://127.0.0.1:4173"]);
  });
});

test.describe("rendering", () => {
  test.beforeEach(async ({ page }) => {
    await serve(page, FIXTURE);
    await page.goto("./");
    await expect(page.locator("#tracker")).toBeVisible();
  });

  test("shows the exact data date", async ({ page }) => {
    await expect(page.locator("#as-of")).toHaveText("Data as of 2026-12-01");
  });

  test("sort buttons are named by their column only", async ({ page }) => {
    await expect(page.locator('th[data-sort="name"] button')).toHaveAccessibleName("Organization");
    await expect(page.locator('th[data-sort="at_rest"] button')).toHaveAccessibleName("At rest");
  });

  test("shows the columns in order", async ({ page }) => {
    await expect(page.locator("#tracker thead th")).toHaveText([
      "Organization", "Industry", "Country", "Transit (public)", "Transit (internal)", "At rest",
    ]);
  });

  test("shows country names, not codes", async ({ page }) => {
    const row = page.locator("#tracker tbody tr", { hasText: "Zeta Bank" });
    await expect(row.locator("td").nth(1)).toHaveText("United States");
  });

  test("maps each status to its label", async ({ page }) => {
    await expect(cell(page, "Alpha Insurance", "transit_public").locator(".badge-label")).toHaveText("PQC Ready");
    await expect(cell(page, "Zeta Bank", "transit_public").locator(".badge-label")).toHaveText("Not Ready");
    await expect(cell(page, "Zeta Bank", "transit_internal").locator(".badge-label")).toHaveText("Status Unknown");
  });

  test("badges carry an icon as well as a color", async ({ page }) => {
    await expect(cell(page, "Alpha Insurance", "transit_public").locator(".badge-icon")).toHaveText("✓");
    await expect(cell(page, "Zeta Bank", "transit_public").locator(".badge-icon")).toHaveText("✕");
    await expect(cell(page, "Zeta Bank", "transit_internal").locator(".badge-icon")).toHaveText("?");
  });

  test("shows an info button only on evidence cells", async ({ page }) => {
    await expect(cell(page, "Zeta Bank", "transit_public").locator("button.info-button")).toHaveCount(1);
    await expect(cell(page, "Zeta Bank", "transit_internal").locator("button.info-button")).toHaveCount(0);
  });

  test("an invalid cell renders as unknown and the rest of the row renders", async ({ page }) => {
    await expect(cell(page, "Alpha Insurance", "at_rest").locator(".badge-label")).toHaveText("Status Unknown");
    await expect(cell(page, "Alpha Insurance", "at_rest").locator("button")).toHaveCount(0);
    await expect(cell(page, "Alpha Insurance", "transit_public").locator(".badge-label")).toHaveText("PQC Ready");
  });

  test("skips an organization without a name", async ({ page }) => {
    expect(await rowNames(page)).toEqual(["Alpha Insurance", "Mid Bank", "Zeta Bank"]);
  });

  test("keeps the main page to the table: no legend or methodology", async ({ page }) => {
    await expect(page.locator(".legend, .method, #method-title")).toHaveCount(0);
  });

  test("footer links to the how page", async ({ page }) => {
    const link = page.locator("footer").getByRole("link", { name: "How we assess readiness" });
    await expect(link).toHaveAttribute("href", "how/");
    await link.click();
    await expect(page).toHaveURL(/\/site\/how\/$/);
    await expect(page.locator("h1")).toHaveText("How we assess readiness");
  });

  test("info button has a descriptive accessible name", async ({ page }) => {
    await expect(cell(page, "Zeta Bank", "transit_public").locator("button")).toHaveAccessibleName(
      "Evidence for Zeta Bank, Transit (public)",
    );
  });

  test("renders data as text, not markup", async ({ page }) => {
    await page.unroute(DATA_GLOB);
    await serve(page, { schema_version: 1, organizations: [{ name: "<img src=x onerror=alert(1)>", industry: "<b>x</b>" }] });
    await page.reload();
    await expect(page.locator("#tracker tbody th")).toHaveText("<img src=x onerror=alert(1)>");
    await expect(page.locator("#tracker tbody img, #tracker tbody b")).toHaveCount(0);
  });
});

test.describe("load errors", () => {
  for (const [name, body, status] of [
    ["a 404", "not found", 404],
    ["a body that is not JSON", "{oops", 200],
    ["organizations that is not an array", { organizations: {} }, 200],
  ]) {
    test(`shows the error and retry on ${name}`, async ({ page }) => {
      await serve(page, body, status);
      await page.goto("./");
      await expect(page.locator("#load-status .error")).toHaveText("Could not load data.");
      await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
      await expect(page.locator("#tracker")).toBeHidden();
    });
  }

  test("retry requests the data again and renders it", async ({ page }) => {
    let calls = 0;
    await page.route(DATA_GLOB, (route) => {
      calls += 1;
      return calls === 1
        ? route.fulfill({ status: 500, body: "boom" })
        : route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FIXTURE) });
    });
    await page.goto("./");
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.locator("#tracker tbody tr")).toHaveCount(3);
    expect(calls).toBe(2);
    await expect(page.locator("#filter-industry")).toBeFocused();
  });

  test("renders and warns when schema_version is not 1", async ({ page }) => {
    const warnings = [];
    page.on("console", (m) => m.type() === "warning" && warnings.push(m.text()));
    await serve(page, { ...FIXTURE, schema_version: 2 });
    await page.goto("./");
    await expect(page.locator("#tracker tbody tr")).toHaveCount(3);
    expect(warnings.some((w) => w.includes("schema_version"))).toBe(true);
  });
});

test.describe("evidence tooltip", () => {
  const tip = (page) => page.locator("#evidence-tooltip");
  const info = (page, org = "Zeta Bank", dim = "transit_public") => cell(page, org, dim).locator("button.info-button");

  test.beforeEach(async ({ page }) => {
    await serve(page, FIXTURE);
    await page.goto("./");
    await expect(page.locator("#tracker")).toBeVisible();
  });

  test("opens on hover and closes 150 ms after the pointer leaves", async ({ page }) => {
    await page.clock.install();
    await page.reload();
    await expect(page.locator("#tracker")).toBeVisible();
    await info(page).hover();
    await expect(tip(page)).toBeVisible();
    await expect(info(page)).toHaveAttribute("aria-expanded", "true");
    await freezeClock(page);
    await page.mouse.move(5, 5);
    await page.clock.runFor(140);
    await expect(tip(page)).toBeVisible();
    await page.clock.runFor(20);
    await expect(tip(page)).toBeHidden();
    await expect(info(page)).toHaveAttribute("aria-expanded", "false");
  });

  test("stays open while the pointer moves into the panel", async ({ page }) => {
    await info(page).hover();
    await tip(page).hover();
    await page.waitForTimeout(400);
    await expect(tip(page)).toBeVisible();
  });

  test("opens on keyboard focus and closes on Escape", async ({ page }) => {
    await info(page).focus();
    await expect(tip(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tip(page)).toBeHidden();
    await expect(info(page)).toBeFocused();
  });

  test("opens on click", async ({ page }) => {
    await info(page).click();
    await expect(tip(page)).toBeVisible();
  });

  test("closes when focus moves elsewhere", async ({ page }) => {
    await info(page).focus();
    await expect(tip(page)).toBeVisible();
    await page.locator("#filter-industry").focus();
    await expect(tip(page)).toBeHidden();
  });

  test("lists algorithms, hosts, method and date for a probe cell", async ({ page }) => {
    await info(page).focus();
    await expect(tip(page).locator(".tip-list").first().locator("li")).toHaveText([
      "X25519 key exchange", "rsa_pss_rsae_sha256 signature",
    ]);
    await expect(tip(page).locator(".tip-hosts li")).toHaveText([
      "www.example.comX25519", "login.example.comX25519 · TLSv1.3",
    ]);
    await expect(tip(page).locator(".tip-meta")).toHaveText("Direct test · 2026-12-07");
    await expect(tip(page).locator("a")).toHaveCount(0);
  });

  test("shows a safe source link for an official claim", async ({ page }) => {
    await info(page, "Zeta Bank", "at_rest").focus();
    await expect(tip(page).locator(".tip-meta")).toHaveText("Official claim");
    const link = tip(page).locator("a");
    await expect(link).toHaveText("Zeta security page");
    await expect(link).toHaveAttribute("href", "https://zeta.example/security");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  test("shows no link for a non-http source", async ({ page }) => {
    await info(page, "Alpha Insurance", "transit_internal").focus();
    await expect(tip(page)).toContainText("RSA-2048");
    await expect(tip(page).locator("a")).toHaveCount(0);
  });

  test("Escape closes a hover-opened panel without moving focus to the button", async ({ page }) => {
    await info(page).hover();
    await expect(tip(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tip(page)).toBeHidden();
    await expect(info(page)).not.toBeFocused();
    await page.waitForTimeout(50);
    await expect(tip(page)).toBeHidden();
  });

  test("Escape from the source link closes the panel and returns focus to the button", async ({ page }) => {
    await info(page, "Zeta Bank", "at_rest").focus();
    await page.keyboard.press("Tab");
    await expect(tip(page).locator("a")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(tip(page)).toBeHidden();
    await expect(info(page, "Zeta Bank", "at_rest")).toBeFocused();
    await expect(info(page, "Zeta Bank", "at_rest")).toHaveAttribute("aria-expanded", "false");
  });

  test("a keyboard-opened panel stays open when the pointer passes over the button", async ({ page }) => {
    await info(page).focus();
    await info(page).hover();
    await page.mouse.move(5, 5);
    await page.waitForTimeout(400);
    await expect(tip(page)).toBeVisible();
    await expect(info(page)).toBeFocused();
  });

  test("clicking text inside the panel keeps it open", async ({ page }) => {
    await info(page).click();
    await tip(page).locator(".tip-meta").click();
    await page.waitForTimeout(300);
    await expect(tip(page)).toBeVisible();
  });

  test("re-entering the button during the close delay keeps the panel open", async ({ page }) => {
    await page.clock.install();
    await page.reload();
    await expect(page.locator("#tracker")).toBeVisible();
    await info(page).hover();
    await freezeClock(page);
    await page.mouse.move(5, 5);
    await page.clock.runFor(100);
    await info(page).hover();
    await page.clock.runFor(500);
    await expect(tip(page)).toBeVisible();
  });

  test("a click outside closes the panel", async ({ page }) => {
    await info(page).click();
    await page.locator("h1").click();
    await expect(tip(page)).toBeHidden();
  });

  test("the panel survives a re-render and opens again", async ({ page }) => {
    await info(page).focus();
    await page.selectOption("#filter-industry", "Banking");
    await expect(tip(page)).toBeHidden();
    await expect(page.locator("#evidence-tooltip")).toHaveCount(1);
    await info(page).focus();
    await expect(tip(page)).toBeVisible();
    await expect(tip(page)).toContainText("X25519 key exchange");
  });

  test("the panel is labelled by its button", async ({ page }) => {
    await info(page).focus();
    await expect(tip(page)).toHaveAttribute("aria-label", "Evidence for Zeta Bank, Transit (public)");
  });

  test("keyboard can move from the button into the source link", async ({ page }) => {
    await info(page, "Zeta Bank", "at_rest").focus();
    await page.keyboard.press("Tab");
    await expect(tip(page).locator("a")).toBeFocused();
    await expect(tip(page)).toBeVisible();
  });
});

test.describe("touch", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("a tap opens the panel and a tap elsewhere closes it", async ({ page }) => {
    await serve(page, FIXTURE);
    await page.goto("./");
    const button = cell(page, "Zeta Bank", "at_rest").locator("button");
    await button.scrollIntoViewIfNeeded();
    await button.tap();
    await expect(page.locator("#evidence-tooltip")).toBeVisible();
    await expect(page.locator("#evidence-tooltip a")).toHaveText("Zeta security page");
    await page.locator("h1").tap();
    await expect(page.locator("#evidence-tooltip")).toBeHidden();
  });
});

test.describe("filters and sorting", () => {
  test.beforeEach(async ({ page }) => {
    await serve(page, FIXTURE);
    await page.goto("./");
    await expect(page.locator("#tracker")).toBeVisible();
  });

  test("filter options come from the data, sorted", async ({ page }) => {
    await expect(page.locator("#filter-industry option")).toHaveText(["All industries", "Banking", "Insurance"]);
    await expect(page.locator("#filter-country option")).toHaveText(["All countries", "United Kingdom", "United States"]);
  });

  test("industry and country filters combine", async ({ page }) => {
    await page.selectOption("#filter-industry", "Banking");
    expect(await rowNames(page)).toEqual(["Mid Bank", "Zeta Bank"]);
    await page.selectOption("#filter-country", "United Kingdom");
    expect(await rowNames(page)).toEqual(["Mid Bank"]);
  });

  test("shows a message when nothing matches", async ({ page }) => {
    await page.selectOption("#filter-industry", "Insurance");
    await page.selectOption("#filter-country", "United States");
    await expect(page.locator("#tracker tbody td.empty")).toHaveText("No organizations match these filters.");
  });

  test("sorts by name by default and toggles direction", async ({ page }) => {
    const header = page.locator('th[data-sort="name"]');
    await expect(header).toHaveAttribute("aria-sort", "ascending");
    await header.locator("button").click();
    await expect(header).toHaveAttribute("aria-sort", "descending");
    expect(await rowNames(page)).toEqual(["Zeta Bank", "Mid Bank", "Alpha Insurance"]);
  });

  test("sorts a dimension column ready, not ready, unknown", async ({ page }) => {
    const header = page.locator('th[data-sort="transit_public"]');
    await header.locator("button").click();
    await expect(header).toHaveAttribute("aria-sort", "ascending");
    await expect(page.locator('th[data-sort="name"]')).not.toHaveAttribute("aria-sort", /.*/);
    expect(await rowNames(page)).toEqual(["Alpha Insurance", "Zeta Bank", "Mid Bank"]);
  });

  test("keyboard reaches the filters, headers and info buttons", async ({ page }) => {
    const reached = new Set();
    for (let i = 0; i < 30; i += 1) {
      await page.keyboard.press("Tab");
      reached.add(await page.evaluate(() => {
        const a = document.activeElement;
        return a.id || a.closest("th")?.dataset.sort || a.className;
      }));
    }
    for (const id of ["filter-industry", "filter-country", "name", "at_rest", "info-button"]) {
      expect(reached).toContain(id);
    }
  });
});

test.describe("accessibility", () => {
  for (const scheme of ["light", "dark"]) {
    test(`has no axe violations, including contrast, in ${scheme} mode`, async ({ page }) => {
      // Reduced motion turns off the tooltip's fade-in, so axe never measures a half-transparent panel.
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await serve(page, FIXTURE);
      await page.goto("./");
      await expect(page.locator("#tracker")).toBeVisible();
      await cell(page, "Zeta Bank", "at_rest").locator("button").focus();
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`)).toEqual([]);
    });
  }
});

test.describe("how page", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("how/");
  });

  test("explains the three statuses", async ({ page }) => {
    await expect(page.locator("#statuses .badge-label")).toHaveText(["PQC Ready", "Not Ready", "Status Unknown"]);
  });

  test("covers each dimension, the evidence rules and the limits", async ({ page }) => {
    for (const id of ["why", "public", "internal", "at-rest", "evidence", "limits", "reproduce", "glossary"]) {
      await expect(page.locator(`section#${id} h2`)).toBeVisible();
    }
    await expect(page.locator("#public")).toContainText("X25519MLKEM768, X25519, secp256r1, secp384r1");
    await expect(page.locator("#reproduce")).toContainText("X25519MLKEM768:X25519:secp256r1:secp384r1");
    await expect(page.locator("#at-rest")).toContainText("AES-256");
  });

  test("every table-of-contents link points at a section on the page", async ({ page }) => {
    const targets = await page.locator(".toc a").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
    expect(targets.length).toBe(9);
    for (const t of targets) await expect(page.locator(t)).toHaveCount(1);
  });

  test("links back to the tracker with a relative path", async ({ page }) => {
    await page.getByRole("link", { name: "← Back to the tracker" }).click();
    await expect(page.locator("#tracker")).toBeVisible();
  });

  for (const scheme of ["light", "dark"]) {
    test(`has no axe violations in ${scheme} mode`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`)).toEqual([]);
    });
  }
});

test.describe("performance", () => {
  const big = {
    schema_version: 1,
    organizations: Array.from({ length: 500 }, (_, i) => ({
      id: `org-${i}`, name: `Organization ${i}`, industry: ["Banking", "Insurance", "Retail"][i % 3],
      country: ["US", "GB", "DE", "JP"][i % 4],
      dimensions: { transit_public: probeCell(i % 2 ? "ready" : "not_ready", i % 2 ? "X25519MLKEM768" : "X25519") },
    })),
  };

  test("renders 500 organizations within 1 s and filters within 100 ms", async ({ page }) => {
    await serve(page, big);
    await page.goto("./");
    await expect(page.locator("#tracker tbody tr")).toHaveCount(500);

    const renderMs = await page.evaluate(async () => {
      const { normalizeOrganizations, renderTable, createTooltip } = await import("./js/app.js");
      const data = await (await fetch("data/organizations.json")).json();
      const tbody = document.querySelector("#tracker tbody");
      const t0 = performance.now();
      renderTable(tbody, normalizeOrganizations(data.organizations), createTooltip(document.getElementById("evidence-tooltip")));
      return performance.now() - t0;
    });
    expect(renderMs).toBeLessThan(1000);

    const filterMs = await page.evaluate(() => {
      const select = document.getElementById("filter-industry");
      select.value = "Insurance";
      const t0 = performance.now();
      select.dispatchEvent(new Event("change"));
      return performance.now() - t0;
    });
    await expect(page.locator("#tracker tbody tr")).toHaveCount(167);
    expect(filterMs).toBeLessThan(100);
  });
});
