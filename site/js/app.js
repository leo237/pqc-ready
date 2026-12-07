// PQC Readiness Tracker: loads organization data at runtime and renders the table.
// All data is inserted with textContent, never parsed as HTML.

export const DATA_URL = "data/organizations.json";

export const DIMENSIONS = [
  { key: "transit_public", label: "Transit (public)" },
  { key: "transit_internal", label: "Transit (internal)" },
  { key: "at_rest", label: "At rest" },
];

export const STATUS_LABELS = {
  ready: "PQC Ready",
  not_ready: "Not Ready",
  unknown: "Status Unknown",
};

const STATUS_ICONS = { ready: "✓", not_ready: "✕", unknown: "?" };
const STATUS_ORDER = { ready: 0, not_ready: 1, unknown: 2 };
const METHOD_LABELS = { probe: "Direct test", official_claim: "Official claim" };
const CLOSE_DELAY_MS = 150;

export class LoadError extends Error {}

// ---------------------------------------------------------------- data

export async function loadData(url = DATA_URL, fetchImpl = globalThis.fetch) {
  let response;
  try {
    response = await fetchImpl(url, { headers: { Accept: "application/json" } });
  } catch (cause) {
    throw new LoadError(`request failed: ${cause}`);
  }
  if (!response.ok) throw new LoadError(`HTTP ${response.status}`);
  let data;
  try {
    data = await response.json();
  } catch (cause) {
    throw new LoadError(`invalid JSON: ${cause}`);
  }
  if (!data || !Array.isArray(data.organizations)) {
    throw new LoadError("'organizations' is not an array");
  }
  if (data.schema_version !== 1) {
    console.warn(`Unexpected schema_version ${data.schema_version}; rendering anyway.`);
  }
  return data;
}

const isNonEmptyString = (v) => typeof v === "string" && v.trim() !== "";

/** Returns a cell that is safe to render. Anything unsupported by evidence becomes unknown. */
export function normalizeCell(raw) {
  if (!raw || typeof raw !== "object") return { status: "unknown" };
  const status = raw.status;
  if (status !== "ready" && status !== "not_ready") return { status: "unknown" };
  const algorithms = Array.isArray(raw.algorithms) ? raw.algorithms.filter(isNonEmptyString) : [];
  if (algorithms.length === 0) return { status: "unknown" };

  const cell = { status, algorithms };
  if (Array.isArray(raw.hosts)) {
    cell.hosts = raw.hosts
      .filter((h) => h && isNonEmptyString(h.host))
      .map((h) => ({
        host: h.host,
        reachable: h.reachable !== false,
        group: isNonEmptyString(h.group) ? h.group : null,
        tls_version: isNonEmptyString(h.tls_version) ? h.tls_version : null,
      }));
  }
  if (isNonEmptyString(raw.checked_at)) cell.checked_at = raw.checked_at;
  if (raw.method === "probe" || raw.method === "official_claim") cell.method = raw.method;
  if (raw.source && typeof raw.source === "object" && isNonEmptyString(raw.source.url)) {
    cell.source = {
      url: raw.source.url,
      title: isNonEmptyString(raw.source.title) ? raw.source.title : raw.source.url,
    };
  }
  return cell;
}

const regionNames =
  typeof Intl !== "undefined" && Intl.DisplayNames
    ? new Intl.DisplayNames(["en"], { type: "region" })
    : null;

export function countryName(code) {
  if (!isNonEmptyString(code)) return "";
  try {
    return regionNames?.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/** Turns raw organizations into rows ready to filter, sort and render. Drops rows without a name. */
export function normalizeOrganizations(rawOrgs) {
  const rows = [];
  for (const org of rawOrgs) {
    if (!org || !isNonEmptyString(org.name)) {
      console.warn("Skipping organization without a name:", org);
      continue;
    }
    const dims = org.dimensions && typeof org.dimensions === "object" ? org.dimensions : {};
    const cells = {};
    for (const { key } of DIMENSIONS) cells[key] = normalizeCell(dims[key]);
    rows.push({
      id: org.id,
      name: org.name,
      industry: isNonEmptyString(org.industry) ? org.industry : "",
      country: countryName(org.country),
      cells,
    });
  }
  return rows;
}

export function filterRows(rows, { industry = "", country = "" } = {}) {
  return rows.filter(
    (r) => (!industry || r.industry === industry) && (!country || r.country === country),
  );
}

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });

export function sortRows(rows, { key = "name", direction = "ascending" } = {}) {
  const sign = direction === "descending" ? -1 : 1;
  const isDimension = DIMENSIONS.some((d) => d.key === key);
  return [...rows].sort((a, b) => {
    const primary = isDimension
      ? STATUS_ORDER[a.cells[key].status] - STATUS_ORDER[b.cells[key].status]
      : collator.compare(a[key] ?? "", b[key] ?? "");
    return primary !== 0 ? sign * primary : collator.compare(a.name, b.name);
  });
}

export function distinctSorted(values) {
  return [...new Set(values.filter(isNonEmptyString))].sort(collator.compare);
}

export function isSafeUrl(url) {
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- DOM helpers

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (name === "className") node.className = value;
    else if (name === "text") node.textContent = value;
    else node.setAttribute(name, value);
  }
  for (const child of children) if (child) node.append(child);
  return node;
}

/** Builds the tooltip body for an evidence cell, or null for an unknown cell. */
export function renderTooltip(cell) {
  if (!cell || cell.status === "unknown") return null;
  const body = el("div", { className: "tip-body" });

  body.append(el("p", { className: "tip-heading", text: "Algorithms" }));
  const algos = el("ul", { className: "tip-list" });
  for (const a of cell.algorithms) algos.append(el("li", { text: a }));
  body.append(algos);

  if (cell.hosts?.length) {
    body.append(el("p", { className: "tip-heading", text: "Hosts tested" }));
    const hosts = el("ul", { className: "tip-list tip-hosts" });
    for (const h of cell.hosts) {
      const li = el("li");
      li.append(el("span", { className: "tip-host", text: h.host }));
      const detail = h.reachable ? [h.group ?? "?", h.tls_version].filter(Boolean).join(" · ") : "unreachable";
      li.append(el("span", { className: "tip-group", text: detail }));
      hosts.append(li);
    }
    body.append(hosts);
  }

  const meta = [METHOD_LABELS[cell.method], cell.checked_at].filter(Boolean).join(" · ");
  if (meta) body.append(el("p", { className: "tip-meta", text: meta }));

  if (cell.source && isSafeUrl(cell.source.url)) {
    const link = el("a", {
      className: "tip-source",
      href: cell.source.url,
      target: "_blank",
      rel: "noopener noreferrer",
      text: cell.source.title,
    });
    body.append(el("p", {}, link));
  }
  return body;
}

function renderStatus(row, dim, tooltip) {
  const cell = row.cells[dim.key];
  const td = el("td", { className: "status-cell", "data-dimension": dim.key });
  const badge = el("span", { className: `badge badge-${cell.status}` });
  badge.append(el("span", { className: "badge-icon", "aria-hidden": "true", text: STATUS_ICONS[cell.status] }));
  badge.append(el("span", { className: "badge-label", text: STATUS_LABELS[cell.status] }));
  td.append(badge);
  if (cell.status !== "unknown") {
    const button = el("button", {
      type: "button",
      className: "info-button",
      "aria-label": `Evidence for ${row.name}, ${dim.label}`,
      "aria-expanded": "false",
      "aria-controls": "evidence-tooltip",
      text: "i",
    });
    tooltip.attach(button, () => renderTooltip(cell));
    td.append(button);
  }
  return td;
}

export function renderTable(tbody, rows, tooltip) {
  tooltip?.close();
  tbody.replaceChildren();
  if (rows.length === 0) {
    const td = el("td", { colspan: "6", className: "empty", text: "No organizations match these filters." });
    tbody.append(el("tr", {}, td));
    return;
  }
  for (const row of rows) {
    const tr = el("tr");
    tr.append(el("th", { scope: "row", className: "org-name", text: row.name }));
    tr.append(el("td", { text: row.industry }));
    tr.append(el("td", { text: row.country }));
    for (const dim of DIMENSIONS) tr.append(renderStatus(row, dim, tooltip));
    tbody.append(tr);
  }
}

// ---------------------------------------------------------------- tooltip controller

/**
 * One shared popover panel for every info button.
 * - Opens on pointer hover, keyboard focus, or tap/click.
 * - A pointer-opened panel closes 150 ms after the pointer leaves both button and panel.
 * - A focus-opened panel stays while focus is on the button or inside the panel.
 * - Escape, a tap outside, or focus moving elsewhere closes it.
 * While open, the panel sits in the DOM right after its button, so Tab moves from the
 * button into the panel's link in every browser. It renders in the top layer.
 */
export function createTooltip(panel) {
  let owner = null;
  let closeTimer = null;
  const home = panel.parentNode;
  const supportsPopover = typeof panel.showPopover === "function";
  panel.tabIndex = -1; // a click on panel text keeps focus inside the panel
  if (!supportsPopover) panel.hidden = true;

  const cancelClose = () => {
    clearTimeout(closeTimer);
    closeTimer = null;
  };
  const inside = (node) => Boolean(node && owner && (node === owner || panel.contains(node)));
  const focusInside = () => inside(document.activeElement);

  function show() {
    if (supportsPopover) {
      if (!panel.matches(":popover-open")) panel.showPopover();
    } else {
      panel.hidden = false;
    }
  }

  function hide() {
    if (supportsPopover) {
      if (panel.matches(":popover-open")) panel.hidePopover();
    } else {
      panel.hidden = true;
    }
  }

  function position() {
    if (!owner) return;
    const r = owner.getBoundingClientRect();
    const clip = owner.closest(".table-scroll")?.getBoundingClientRect();
    if (clip && (r.right < clip.left || r.left > clip.right)) {
      close(); // the button scrolled out of the table's visible area
      return;
    }
    const viewW = document.documentElement.clientWidth;
    const viewH = document.documentElement.clientHeight;
    const p = panel.getBoundingClientRect();
    const margin = 8;
    let left = r.left + r.width / 2 - p.width / 2;
    left = Math.max(margin, Math.min(left, viewW - p.width - margin));
    let top = r.bottom + 6;
    if (top + p.height > viewH - margin && r.top - p.height - 6 > margin) top = r.top - p.height - 6;
    panel.style.setProperty("left", `${Math.round(left)}px`);
    panel.style.setProperty("top", `${Math.round(top)}px`);
  }

  function open(button, build) {
    cancelClose();
    if (owner === button) return;
    if (owner) {
      owner.setAttribute("aria-expanded", "false");
      hide();
    }
    owner = button;
    panel.replaceChildren(build());
    panel.setAttribute("aria-label", button.getAttribute("aria-label") ?? "Evidence");
    if (button.nextElementSibling !== panel) button.after(panel);
    button.setAttribute("aria-expanded", "true");
    show();
    position();
  }

  function close() {
    cancelClose();
    if (!owner) return;
    owner.setAttribute("aria-expanded", "false");
    owner = null;
    hide();
    home.append(panel); // park the panel outside the table so a re-render cannot remove it
  }

  function scheduleClose() {
    if (focusInside()) return; // keyboard or click opened it: keep it until focus leaves
    cancelClose();
    closeTimer = setTimeout(close, CLOSE_DELAY_MS);
  }

  panel.addEventListener("pointerenter", cancelClose);
  panel.addEventListener("pointerleave", (e) => {
    if (e.pointerType !== "touch") scheduleClose();
  });
  panel.addEventListener("focusout", (e) => {
    if (!inside(e.relatedTarget)) close();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !owner) return;
    const button = owner;
    // Return focus to the button only if it was inside the panel. The button is still the
    // owner at this point, so its focus handler does not reopen anything.
    if (panel.contains(document.activeElement)) button.focus();
    close();
  });
  document.addEventListener("pointerdown", (e) => {
    if (owner && !inside(e.target)) close();
  });
  window.addEventListener("resize", position);
  window.addEventListener("scroll", position, { passive: true, capture: true });

  return {
    close,
    get openFor() {
      return owner;
    },
    attach(button, build) {
      button.addEventListener("pointerenter", (e) => {
        if (e.pointerType !== "touch") open(button, build);
      });
      button.addEventListener("pointerleave", (e) => {
        if (e.pointerType !== "touch" && owner === button) scheduleClose();
      });
      button.addEventListener("focus", () => open(button, build));
      button.addEventListener("blur", (e) => {
        if (owner === button && !inside(e.relatedTarget)) close();
      });
      button.addEventListener("click", () => open(button, build));
    },
  };
}

// ---------------------------------------------------------------- page wiring

function fillSelect(select, allLabel, values) {
  select.replaceChildren(el("option", { value: "", text: allLabel }));
  for (const v of values) select.append(el("option", { value: v, text: v }));
}

export function init(root = document) {
  const $ = (id) => root.getElementById(id);
  const table = $("tracker");
  const tbody = table.tBodies[0];
  const status = $("load-status");
  const industrySelect = $("filter-industry");
  const countrySelect = $("filter-country");
  const asOf = $("as-of");
  const tooltip = createTooltip($("evidence-tooltip"));
  const headers = [...table.querySelectorAll("thead th[data-sort]")];

  const state = { rows: [], industry: "", country: "", key: "name", direction: "ascending" };

  function update() {
    for (const th of headers) {
      if (th.dataset.sort === state.key) th.setAttribute("aria-sort", state.direction);
      else th.removeAttribute("aria-sort");
    }
    const visible = sortRows(filterRows(state.rows, state), state);
    renderTable(tbody, visible, tooltip);
    $("row-count").textContent = `${visible.length} of ${state.rows.length} organizations`;
  }

  for (const th of headers) {
    th.querySelector("button").addEventListener("click", () => {
      const key = th.dataset.sort;
      state.direction = state.key === key && state.direction === "ascending" ? "descending" : "ascending";
      state.key = key;
      update();
    });
  }
  industrySelect.addEventListener("change", () => {
    state.industry = industrySelect.value;
    update();
  });
  countrySelect.addEventListener("change", () => {
    state.country = countrySelect.value;
    update();
  });

  async function load() {
    status.replaceChildren(el("p", { text: "Loading…" }));
    status.hidden = false;
    table.hidden = true;
    try {
      const data = await loadData(DATA_URL);
      state.rows = normalizeOrganizations(data.organizations);
      fillSelect(industrySelect, "All industries", distinctSorted(state.rows.map((r) => r.industry)));
      fillSelect(countrySelect, "All countries", distinctSorted(state.rows.map((r) => r.country)));
      industrySelect.disabled = false;
      countrySelect.disabled = false;
      asOf.textContent = isNonEmptyString(data.updated_at) ? `Data as of ${data.updated_at}` : "";
      const statusHadFocus = status.contains(document.activeElement);
      status.hidden = true;
      table.hidden = false;
      update();
      if (statusHadFocus) industrySelect.focus(); // after a retry, land on the first control
    } catch (err) {
      console.error("Could not load data:", err);
      const retry = el("button", { type: "button", className: "retry", text: "Retry" });
      retry.addEventListener("click", () => {
        status.focus(); // the Retry button is about to disappear; keep focus on the status region
        load();
      });
      status.replaceChildren(el("p", { className: "error", text: "Could not load data." }), retry);
    }
  }

  load();
}

if (typeof document !== "undefined" && document.getElementById("tracker")) {
  init();
}
