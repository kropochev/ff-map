"use strict";

const DATA_URL = "data/games.json";
const CHANGELOG_URL = "data/changelog.json";
const IMG_URL = "https://images.igdb.com/igdb/image/upload";
const STORAGE_KEY = "ffmap.collection.v1";

const AXIS_H = 30;
const TOP_PAD = 26;
const LEFT_PAD = 170;
const UNKNOWN_W = 140;
const LODS = {
  dot: { rowH: 22, minPxPerYear: 0 },
  cover: { rowH: 62, minPxPerYear: 70 },
  label: { rowH: 100, minPxPerYear: 320 },
};
const MAX_PX_PER_YEAR = 3000;
const NEWS_LIMIT = 50;
const NEWS_FRESH_DAYS = 14;

const CATEGORIES = {
  mainline: { label: "Mainline", color: "#e8b84a" },
  spinoff: { label: "Spin-off", color: "#5b9bd5" },
  remake: { label: "Remake", color: "#e0585b" },
  remaster: { label: "Remaster", color: "#b07cd8" },
  port: { label: "Port", color: "#5cb85c" },
  expanded: { label: "Expanded edition", color: "#f0904a" },
  expansion: { label: "Expansion", color: "#3fb6b2" },
  other: { label: "Other", color: "#9aa0a6" },
};

const EDGE_TYPES = {
  remake: { label: "Remake", color: "#e0585b", dash: "" },
  remaster: { label: "Remaster", color: "#b07cd8", dash: "7 3" },
  port: { label: "Port", color: "#5cb85c", dash: "2 3" },
  expanded: { label: "Expanded edition", color: "#f0904a", dash: "9 3 2 3" },
  expansion: { label: "Expansion", color: "#3fb6b2", dash: "4 4" },
  standalone: { label: "Standalone expansion", color: "#3fb6b2", dash: "" },
  edition: { label: "Edition", color: "#9aa0a6", dash: "1 3" },
  related: { label: "Related (sequel and similar)", color: "#c9ccd3", dash: "12 4" },
};

const REGIONS = {
  japan: "Japan", north_america: "North America", europe: "Europe", worldwide: "Worldwide",
  australia: "Australia", new_zealand: "New Zealand", china: "China", asia: "Asia",
  korea: "Korea", brazil: "Brazil",
};

const NEWS_EVENTS = {
  added: "Game added",
  removed: "Game removed",
  date_changed: "Date changed",
  renamed: "Renamed",
  platform_added: "New platform",
};

const state = {
  nodes: [],
  byId: new Map(),
  edges: [],
  lanes: [],
  collectorEditions: [],
  changelog: [],
  totalRows: 0,
  x0: null,
  xUnknown: 0,
  basePxPerYear: 1,
  width: 0,
  height: 0,
  k: 1,
  tx: 0,
  ty: AXIS_H + TOP_PAD,
  prevY: 0,
  lod: "dot",
  renderedLod: null,
  programmatic: null,
  selected: null,
  hover: null,
  filters: { categories: new Set(Object.keys(CATEGORIES)), platform: "", from: null, to: null, owned: "" },
  collection: {},
  frame: 0,
};

const dom = {};
let zoom;
let svg;

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

document.addEventListener("DOMContentLoaded", init);

async function init() {
  for (const id of [
    "svg", "status", "tooltip", "panel", "panel-body", "panel-close", "search-input", "search-list",
    "btn-filters", "filters", "filter-types", "filter-platform", "filter-from", "filter-to", "filter-owned",
    "filter-reset", "edge-legend", "btn-news", "news-count", "news-dialog", "news-list", "btn-collection",
    "collection-menu", "collection-stats", "btn-export", "import-file", "btn-fit", "generated-at",
  ]) {
    dom[id.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = document.getElementById(id);
  }

  if (!window.d3) {
    setStatus("Failed to load D3.");
    return;
  }

  let data;
  try {
    const resp = await fetch(DATA_URL, { cache: "no-cache" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    data = await resp.json();
  } catch (err) {
    setStatus(`Failed to load ${DATA_URL}: ${err.message}`);
    return;
  }
  try {
    const resp = await fetch(CHANGELOG_URL, { cache: "no-cache" });
    if (resp.ok) state.changelog = await resp.json();
  } catch {
    state.changelog = [];
  }

  state.collection = loadCollection();
  prepare(data);
  if (!state.nodes.length) {
    setStatus("The data contains no games.");
    return;
  }
  setStatus("");

  buildSvg();
  buildControls();
  layoutBase();
  fitAll(false);

  window.addEventListener("resize", () => {
    layoutBase();
    scheduleRender();
  });
}

function setStatus(text) {
  dom.status.textContent = text;
}

/* ---------- data ---------- */

function category(n) {
  if (n.mainline) return "mainline";
  switch (n.type) {
    case "main_game": return "spinoff";
    case "remake": return "remake";
    case "remaster": return "remaster";
    case "port": return "port";
    case "expanded_game": return "expanded";
    case "expansion":
    case "standalone_expansion":
    case "dlc_addon":
    case "episode":
    case "season":
    case "pack":
    case "update":
      return "expansion";
    default: return "other";
  }
}

function parseDate(iso) {
  if (!iso) return null;
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function prepare(data) {
  state.lanes = data.lanes || [];
  state.collectorEditions = data.collector_editions || [];
  state.totalRows = state.lanes.reduce((max, l) => Math.max(max, l.row + l.rows), 0);
  state.nodes = (data.nodes || []).map((n) => ({
    ...n,
    _date: parseDate(n.date),
    _cat: category(n),
    _in: [],
    _out: [],
  }));
  state.byId = new Map(state.nodes.map((n) => [n.id, n]));
  state.edges = (data.edges || [])
    .filter((e) => state.byId.has(e.from) && state.byId.has(e.to))
    .map((e) => ({ ...e, _a: state.byId.get(e.from), _b: state.byId.get(e.to) }));
  for (const e of state.edges) {
    e._a._out.push(e);
    e._b._in.push(e);
  }

  const unknownByRow = new Map();
  for (const n of state.nodes.filter((n) => !n._date).sort((a, b) => a.name.localeCompare(b.name))) {
    const idx = unknownByRow.get(n.row) || 0;
    n._u = idx;
    unknownByRow.set(n.row, idx + 1);
  }
  state.hasUnknown = unknownByRow.size > 0;

  // Tab order: chronological
  state.nodes.sort((a, b) => (a._date ? 0 : 1) - (b._date ? 0 : 1) || (a._date - b._date) || a.row - b.row);

  if (data.generated_at) {
    dom.generatedAt.textContent = `Updated ${new Date(data.generated_at).toLocaleDateString("en-US")}.`;
  }
}

/* ---------- collection ---------- */

function loadCollection() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    return sanitizeCollection(parsed.items || parsed);
  } catch {
    return {};
  }
}

function sanitizeCollection(items) {
  const out = {};
  if (items && typeof items === "object") {
    for (const [id, value] of Object.entries(items)) {
      if (/^\d+$/.test(id) && (value === "have" || value === "want")) out[id] = value;
    }
  }
  return out;
}

function saveCollection() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, items: state.collection }));
  } catch (err) {
    console.warn("Failed to save the collection", err);
  }
  updateCollectionStats();
}

function setOwned(n, value) {
  if (state.collection[n.id] === value || !value) delete state.collection[n.id];
  else state.collection[n.id] = value;
  saveCollection();
  state.renderedLod = null;
  applyFilters();
  scheduleRender();
  if (state.selected === n) openPanel(n);
}

function updateCollectionStats() {
  const values = Object.entries(state.collection).filter(([id]) => state.byId.has(Number(id)));
  const have = values.filter(([, v]) => v === "have").length;
  const want = values.filter(([, v]) => v === "want").length;
  dom.collectionStats.textContent = `Owned: ${have} of ${state.nodes.length}. Want: ${want}.`;
}

function exportCollection() {
  const blob = new Blob([JSON.stringify({ version: 1, items: state.collection }, null, 1)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "ff-map-collection.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importCollection(file) {
  try {
    const parsed = JSON.parse(await file.text());
    const items = sanitizeCollection(parsed.items || parsed);
    const count = Object.keys(items).length;
    if (!count) {
      alert("The file has no collection marks.");
      return;
    }
    Object.assign(state.collection, items);
    saveCollection();
    state.renderedLod = null;
    applyFilters();
    scheduleRender();
    alert(`Imported marks: ${count}.`);
  } catch (err) {
    alert(`Failed to read the file: ${err.message}`);
  }
}

/* ---------- SVG ---------- */

function buildSvg() {
  svg = d3.select(dom.svg);
  const defs = svg.append("defs");
  for (const [type, style] of Object.entries(EDGE_TYPES)) {
    defs.append("marker")
      .attr("id", `arrow-${type}`)
      .attr("viewBox", "0 -5 10 10")
      .attr("refX", 9)
      .attr("markerWidth", 7)
      .attr("markerHeight", 7)
      .attr("markerUnits", "userSpaceOnUse")
      .attr("orient", "auto")
      .append("path")
      .attr("d", "M0,-5L10,0L0,5Z")
      .attr("fill", style.color);
  }
  defs.append("marker")
    .attr("id", "manual-dot")
    .attr("viewBox", "-5 -5 10 10")
    .attr("markerWidth", 8)
    .attr("markerHeight", 8)
    .attr("markerUnits", "userSpaceOnUse")
    .append("circle")
    .attr("r", 4)
    .attr("fill", "#f2c94c");

  dom.gLanes = svg.append("g").attr("class", "lanes");
  dom.gUnknown = svg.append("g");
  dom.gGrid = svg.append("g").attr("class", "grid");
  dom.gEdges = svg.append("g").attr("class", "edges");
  dom.gNodes = svg.append("g").attr("class", "nodes");
  dom.gLaneTitles = svg.append("g").attr("class", "lane-titles");
  dom.gAxis = svg.append("g").attr("class", "axis-wrap");
  dom.gAxis.append("rect").attr("class", "axis-bg").attr("height", AXIS_H);
  dom.gAxisInner = dom.gAxis.append("g").attr("class", "axis").attr("transform", `translate(0,${AXIS_H - 1})`);
  dom.unknownLabel = dom.gAxis.append("text").attr("class", "unknown-label").attr("y", AXIS_H - 10).text("date unknown");

  dom.unknownZone = dom.gUnknown.append("rect").attr("class", "unknown-zone");

  dom.laneBg = dom.gLanes.selectAll("rect").data(state.lanes).join("rect")
    .attr("class", (d, i) => `lane-bg${i % 2 ? " odd" : ""}`);
  dom.laneTitles = dom.gLaneTitles.selectAll("text").data(state.lanes).join("text")
    .attr("class", "lane-title")
    .attr("x", 8)
    .text((d) => d.title);

  dom.edgeSel = dom.gEdges.selectAll("path").data(state.edges).join("path")
    .attr("class", (e) => `edge${e.manual ? " manual" : ""}`)
    .attr("stroke", (e) => (EDGE_TYPES[e.type] || EDGE_TYPES.related).color)
    .attr("stroke-dasharray", (e) => (EDGE_TYPES[e.type] || EDGE_TYPES.related).dash || null)
    .attr("marker-end", (e) => `url(#arrow-${EDGE_TYPES[e.type] ? e.type : "related"})`)
    .attr("marker-start", (e) => (e.manual ? "url(#manual-dot)" : null));

  dom.nodeSel = dom.gNodes.selectAll("g.node").data(state.nodes, (n) => n.id).join("g")
    .attr("class", "node")
    .attr("tabindex", 0)
    .attr("role", "button")
    .attr("aria-label", (n) => `${n.name}, ${formatDate(n.date)}, ${CATEGORIES[n._cat].label}`)
    .on("click", (event, n) => {
      event.stopPropagation();
      selectNode(n);
    })
    .on("keydown", (event, n) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectNode(n);
      }
    })
    .on("focus", (event, n) => {
      setHover(n);
      if (!isOnScreen(n)) centerOn(n, { keepZoom: true });
    })
    .on("blur", () => setHover(null))
    .on("mouseenter", (event, n) => {
      setHover(n);
      showTooltip(event, n);
    })
    .on("mousemove", (event, n) => showTooltip(event, n))
    .on("mouseleave", () => {
      setHover(null);
      hideTooltip();
    });

  zoom = d3.zoom()
    .filter((event) => (!event.ctrlKey || event.type === "wheel") && !event.button)
    .on("zoom", onZoom);
  svg.call(zoom).on("dblclick.zoom", null);
  svg.on("click", () => closePanel());
  svg.on("keydown", onSvgKey);
}

function layoutBase() {
  const rect = dom.svg.getBoundingClientRect();
  state.width = Math.max(rect.width, 320);
  state.height = Math.max(rect.height, 200);

  const dated = state.nodes.filter((n) => n._date);
  const extent = dated.length ? d3.extent(dated, (n) => n._date) : [new Date(1987, 0, 1), new Date()];
  const start = d3.timeYear.floor(d3.timeYear.offset(extent[0], -1));
  const end = d3.timeYear.ceil(d3.timeYear.offset(extent[1], 1));
  const right = state.width - (state.hasUnknown ? UNKNOWN_W : 20);
  const left = Math.min(LEFT_PAD, state.width * 0.25);
  state.x0 = d3.scaleTime().domain([start, end]).range([left, Math.max(right, left + 100)]);
  state.xUnknown = state.x0.range()[1] + 10;
  const years = (end - start) / (365.25 * 864e5);
  state.basePxPerYear = (state.x0.range()[1] - state.x0.range()[0]) / years;

  for (const n of state.nodes) n._x0 = n._date ? state.x0(n._date) : null;

  const maxK = Math.max(MAX_PX_PER_YEAR / state.basePxPerYear, 4);
  zoom.scaleExtent([0.5, maxK])
    .extent([[0, 0], [state.width, state.height]])
    .translateExtent([[-state.width * 0.5, -1e7], [state.xUnknown + state.width * 0.5 + 400, 1e7]]);

  dom.gAxis.select(".axis-bg").attr("width", state.width);
}

function lodFor(k) {
  const pxPerYear = state.basePxPerYear * k;
  if (pxPerYear >= LODS.label.minPxPerYear) return "label";
  if (pxPerYear >= LODS.cover.minPxPerYear) return "cover";
  return "dot";
}

function kForLod(lod) {
  return (LODS[lod].minPxPerYear * 1.05) / state.basePxPerYear;
}

function rowH(lod = state.lod) {
  return LODS[lod].rowH;
}

function nodeSize(lod = state.lod) {
  if (lod === "dot") return { w: 12, h: 12 };
  const h = rowH(lod) - (lod === "label" ? 18 : 14);
  return { w: Math.round(h * 0.75), h };
}

function unknownSpacing(lod = state.lod) {
  if (lod === "dot") return 18;
  if (lod === "cover") return nodeSize(lod).w + 10;
  return 240;
}

function baseX(n, lod = state.lod, k = state.k) {
  if (n._date) return n._x0 * k;
  return state.xUnknown * k + 30 + n._u * unknownSpacing(lod);
}

function nodeX(n) {
  return baseX(n) + state.tx;
}

function nodeY(n) {
  return state.ty + (n.row + 0.5) * rowH();
}

function isOnScreen(n, margin = 0) {
  const x = nodeX(n);
  const y = nodeY(n);
  return x > -margin && x < state.width + margin && y > AXIS_H - margin && y < state.height + margin;
}

/* ---------- zoom ---------- */

function pointerY(sourceEvent) {
  if (!sourceEvent) return state.height / 2;
  if (sourceEvent.touches && sourceEvent.touches.length) {
    const ys = Array.from(sourceEvent.touches, (t) => d3.pointer(t, dom.svg)[1]);
    return d3.mean(ys);
  }
  return d3.pointer(sourceEvent, dom.svg)[1];
}

function onZoom(event) {
  const t = event.transform;
  const lod = lodFor(t.k);
  if (state.programmatic) {
    state.ty = state.programmatic(rowH(lod));
  } else if (t.k !== state.k) {
    if (lod !== state.lod) {
      const py = pointerY(event.sourceEvent);
      state.ty = py - ((py - state.ty) * rowH(lod)) / rowH(state.lod);
    }
  } else {
    state.ty += t.y - state.prevY;
  }
  state.lod = lod;
  state.k = t.k;
  state.tx = t.x;
  state.prevY = t.y;
  clampTy();
  scheduleRender();
}

function clampTy() {
  const top = AXIS_H + TOP_PAD;
  const content = state.totalRows * rowH();
  const minTy = state.height - content - 40;
  state.ty = minTy >= top ? top : Math.min(top, Math.max(minTy, state.ty));
}

function animateTo(transform, tyFn, animate = !reducedMotion) {
  svg.interrupt();
  state.programmatic = tyFn;
  if (!animate) {
    svg.call(zoom.transform, transform);
    state.programmatic = null;
    return;
  }
  const done = () => {
    state.programmatic = null;
  };
  svg.transition()
    .duration(600)
    .call(zoom.transform, transform)
    .on("end", done)
    .on("interrupt", done);
}

function fitAll(animate = !reducedMotion) {
  animateTo(d3.zoomIdentity, () => AXIS_H + TOP_PAD, animate);
}

function centerOn(n, { keepZoom = false } = {}) {
  const k = keepZoom ? state.k : Math.max(state.k, kForLod("cover"));
  const lod = lodFor(k);
  const tx = state.width / 2 - baseX(n, lod, k) - (state.selected && state.width > 720 ? 190 : 0);
  animateTo(d3.zoomIdentity.translate(tx, state.prevY).scale(k), (rh) => state.height / 2 - (n.row + 0.5) * rh);
}

function onSvgKey(event) {
  if (event.target !== dom.svg) return;
  const step = 120;
  switch (event.key) {
    case "ArrowLeft": svg.call(zoom.translateBy, step / state.k, 0); break;
    case "ArrowRight": svg.call(zoom.translateBy, -step / state.k, 0); break;
    case "ArrowUp": state.ty += step; clampTy(); scheduleRender(); break;
    case "ArrowDown": state.ty -= step; clampTy(); scheduleRender(); break;
    case "+":
    case "=": svg.call(zoom.scaleBy, 1.5); break;
    case "-": svg.call(zoom.scaleBy, 1 / 1.5); break;
    case "0": fitAll(); break;
    default: return;
  }
  event.preventDefault();
}

/* ---------- rendering ---------- */

function scheduleRender() {
  if (state.frame) return;
  state.frame = requestAnimationFrame(() => {
    state.frame = 0;
    render();
  });
}

function render() {
  const { width, height, k, tx, ty } = state;
  const rh = rowH();
  const xs = d3.zoomIdentity.translate(tx, 0).scale(k).rescaleX(state.x0);

  const axis = d3.axisTop(xs).ticks(Math.max(2, Math.floor(width / 90))).tickSizeOuter(0);
  dom.gAxisInner.call(axis);
  dom.gGrid.attr("transform", `translate(0,${AXIS_H})`)
    .call(d3.axisTop(xs).ticks(Math.max(2, Math.floor(width / 90))).tickSize(-(height - AXIS_H)).tickFormat(""));

  const unknownX = state.xUnknown * k + tx;
  dom.unknownZone
    .attr("display", state.hasUnknown ? null : "none")
    .attr("x", unknownX)
    .attr("y", AXIS_H)
    .attr("width", Math.max(0, width - unknownX + 2000))
    .attr("height", height);
  dom.unknownLabel.attr("display", state.hasUnknown ? null : "none").attr("x", unknownX + 10);

  dom.laneBg
    .attr("x", 0)
    .attr("width", width)
    .attr("y", (l) => ty + l.row * rh)
    .attr("height", (l) => l.rows * rh);
  dom.laneTitles
    .attr("y", (l) => ty + l.row * rh + Math.min(14, rh / 2 + 4))
    .attr("display", (l) => {
      const y = ty + l.row * rh;
      return y + l.rows * rh < AXIS_H || y > height ? "none" : null;
    });

  if (state.renderedLod !== state.lod) {
    rebuildNodes();
    state.renderedLod = state.lod;
  }

  dom.nodeSel.attr("transform", (n) => `translate(${nodeX(n)},${nodeY(n)})`);
  loadVisibleCovers();

  const size = nodeSize();
  dom.edgeSel.attr("d", (e) => edgePath(e, size, rh));
}

function edgePath(e, size, rh) {
  const xa = nodeX(e._a);
  const ya = nodeY(e._a);
  const xb = nodeX(e._b);
  const yb = nodeY(e._b);
  const gap = 3;
  if (Math.abs(ya - yb) < 1) {
    const sy = ya - size.h / 2;
    const ey = yb - size.h / 2 - gap;
    const lift = Math.max(rh * 0.45, 10);
    const bend = Math.min(Math.abs(xb - xa) / 3, 60);
    const dir = xb >= xa ? 1 : -1;
    return `M${xa},${sy}C${xa + dir * bend},${sy - lift} ${xb - dir * bend},${ey - lift} ${xb},${ey}`;
  }
  if (Math.abs(xb - xa) < size.w + 12) {
    const dir = yb > ya ? 1 : -1;
    const sy = ya + (dir * size.h) / 2;
    const ey = yb - dir * (size.h / 2 + gap);
    const my = (sy + ey) / 2;
    return `M${xa},${sy}C${xa},${my} ${xb},${my} ${xb},${ey}`;
  }
  const dir = xb > xa ? 1 : -1;
  const sx = xa + (dir * size.w) / 2;
  const ex = xb - dir * (size.w / 2 + gap);
  const mx = (sx + ex) / 2;
  return `M${sx},${ya}C${mx},${ya} ${mx},${yb} ${ex},${yb}`;
}

function rebuildNodes() {
  const lod = state.lod;
  const { w, h } = nodeSize(lod);
  dom.nodeSel.selectAll("*").remove();
  dom.nodeSel.each(function (n) {
    const g = d3.select(this);
    const color = CATEGORIES[n._cat].color;
    const owned = state.collection[n.id];
    n._img = null;
    n._imgSize = null;

    if (lod === "dot") {
      if (owned) {
        g.append("circle").attr("r", 9).attr("fill", "none")
          .attr("stroke", owned === "have" ? "var(--have)" : "var(--want)").attr("stroke-width", 2);
      }
      g.append("circle").attr("class", "node-frame").attr("r", 6).style("fill", color).style("stroke", "#0006");
      return;
    }

    g.append("rect").attr("x", -w / 2).attr("y", -h / 2).attr("width", w).attr("height", h)
      .attr("rx", 3).style("fill", "var(--bg-3)");
    const placeholder = g.append("text").attr("class", "node-placeholder").attr("text-anchor", "middle");
    const lines = wrap(n.name, lod === "label" ? 11 : 7, lod === "label" ? 5 : 4);
    lines.forEach((line, i) => {
      placeholder.append("tspan").attr("x", 0).attr("y", -h / 2 + 12 + i * 10).text(line);
    });
    if (n.cover && !n._coverFailed) {
      n._img = g.append("image")
        .attr("x", -w / 2).attr("y", -h / 2).attr("width", w).attr("height", h)
        .attr("preserveAspectRatio", "xMidYMid slice")
        .on("load", () => placeholder.attr("display", "none"))
        .on("error", function () {
          n._coverFailed = true;
          d3.select(this).remove();
          n._img = null;
        });
    }
    g.append("rect").attr("class", "node-frame").attr("x", -w / 2).attr("y", -h / 2).attr("width", w).attr("height", h)
      .attr("rx", 3).style("fill", "none").style("stroke", color);

    if (owned) {
      g.append("circle").attr("class", owned === "have" ? "mark-have" : "mark-want")
        .attr("cx", w / 2 - 1).attr("cy", -h / 2 + 1).attr("r", 7).attr("stroke", "var(--bg)").attr("stroke-width", 2);
      g.append("text").attr("x", w / 2 - 1).attr("y", -h / 2 + 4.5).attr("text-anchor", "middle")
        .attr("font-size", 9).attr("font-weight", 700).attr("fill", "#000").attr("pointer-events", "none")
        .text(owned === "have" ? "✓" : "★");
    }

    if (lod === "label") {
      const tx = w / 2 + 8;
      g.append("text").attr("class", "node-name").attr("x", tx).attr("y", -h / 2 + 14).text(truncate(n.name, 30));
      g.append("text").attr("class", "node-meta").attr("x", tx).attr("y", -h / 2 + 30)
        .text(`${formatDate(n.date)} · ${CATEGORIES[n._cat].label}`);
      g.append("text").attr("class", "node-meta").attr("x", tx).attr("y", -h / 2 + 45)
        .text(truncate(n.platforms.join(", "), 34));
      if (n.editions && n.editions.length) {
        g.append("text").attr("class", "node-meta").attr("x", tx).attr("y", -h / 2 + 60)
          .text(`editions: ${n.editions.length}`);
      }
    }
  });
  applyHighlight();
  applyFilters();
}

function loadVisibleCovers() {
  if (state.lod === "dot") return;
  const size = state.lod === "label" ? "t_cover_big" : "t_cover_small";
  for (const n of state.nodes) {
    if (!n._img || n._imgSize === size || !isOnScreen(n, 300)) continue;
    n._img.attr("href", `${IMG_URL}/${size}/${n.cover}.jpg`);
    n._imgSize = size;
  }
}

/* ---------- highlight, tooltip ---------- */

function setHover(n) {
  state.hover = n;
  applyHighlight();
}

function applyHighlight() {
  const focus = state.hover || state.selected;
  if (!focus) {
    dom.nodeSel.classed("dim", false).classed("selected", (n) => n === state.selected);
    dom.edgeSel.classed("dim", false).classed("hl", false);
    return;
  }
  const related = new Set([focus]);
  for (const e of [...focus._in, ...focus._out]) {
    related.add(e._a);
    related.add(e._b);
  }
  dom.nodeSel.classed("dim", (n) => !related.has(n)).classed("selected", (n) => n === state.selected);
  dom.edgeSel
    .classed("hl", (e) => e._a === focus || e._b === focus)
    .classed("dim", (e) => e._a !== focus && e._b !== focus);
}

function showTooltip(event, n) {
  const [x, y] = d3.pointer(event, dom.svg.parentNode);
  dom.tooltip.replaceChildren(
    el("strong", {}, n.name),
    el("span", {}, `${formatDate(n.date)} · ${CATEGORIES[n._cat].label}`),
    el("br"),
    el("span", {}, n.platforms.join(", ")),
  );
  dom.tooltip.hidden = false;
  const tw = dom.tooltip.offsetWidth;
  dom.tooltip.style.left = `${Math.min(x + 14, state.width - tw - 8)}px`;
  dom.tooltip.style.top = `${y + 14}px`;
}

function hideTooltip() {
  dom.tooltip.hidden = true;
}

/* ---------- filters ---------- */

function nodePasses(n) {
  const f = state.filters;
  if (!f.categories.has(n._cat)) return false;
  if (f.platform && !n.platforms.includes(f.platform) && !n.releases.some((r) => r.platform === f.platform)) return false;
  if (f.from || f.to) {
    if (!n._date) return false;
    const year = n._date.getFullYear();
    if (f.from && year < f.from) return false;
    if (f.to && year > f.to) return false;
  }
  if (f.owned) {
    const owned = state.collection[n.id];
    if (f.owned === "none" ? owned : owned !== f.owned) return false;
  }
  return true;
}

function applyFilters() {
  for (const n of state.nodes) n._pass = nodePasses(n);
  dom.nodeSel.classed("filtered", (n) => !n._pass).attr("tabindex", (n) => (n._pass ? 0 : -1));
  dom.edgeSel.classed("off", (e) => !e._a._pass || !e._b._pass);
}

/* ---------- controls ---------- */

function buildControls() {
  for (const [key, cat] of Object.entries(CATEGORIES)) {
    if (!state.nodes.some((n) => n._cat === key)) continue;
    const input = el("input", { type: "checkbox", checked: true, value: key });
    input.addEventListener("change", () => {
      if (input.checked) state.filters.categories.add(key);
      else state.filters.categories.delete(key);
      applyFilters();
    });
    dom.filterTypes.append(el("label", {}, input, el("span", { class: "swatch", style: `background:${cat.color}` }), cat.label));
  }

  const platforms = [...new Set(state.nodes.flatMap((n) => n.platforms))].sort((a, b) => a.localeCompare(b));
  for (const p of platforms) dom.filterPlatform.append(el("option", { value: p }, p));
  dom.filterPlatform.addEventListener("change", () => {
    state.filters.platform = dom.filterPlatform.value;
    applyFilters();
  });

  const years = state.nodes.filter((n) => n._date).map((n) => n._date.getFullYear());
  if (years.length) {
    for (const input of [dom.filterFrom, dom.filterTo]) {
      input.min = d3.min(years);
      input.max = d3.max(years);
    }
    dom.filterFrom.placeholder = d3.min(years);
    dom.filterTo.placeholder = d3.max(years);
  }
  const onYears = () => {
    state.filters.from = Number(dom.filterFrom.value) || null;
    state.filters.to = Number(dom.filterTo.value) || null;
    applyFilters();
  };
  dom.filterFrom.addEventListener("input", onYears);
  dom.filterTo.addEventListener("input", onYears);
  dom.filterOwned.addEventListener("change", () => {
    state.filters.owned = dom.filterOwned.value;
    applyFilters();
  });
  dom.filterReset.addEventListener("click", () => {
    state.filters = { categories: new Set(Object.keys(CATEGORIES)), platform: "", from: null, to: null, owned: "" };
    dom.filterTypes.querySelectorAll("input").forEach((i) => (i.checked = true));
    dom.filterPlatform.value = "";
    dom.filterFrom.value = "";
    dom.filterTo.value = "";
    dom.filterOwned.value = "";
    applyFilters();
  });

  for (const [type, style] of Object.entries(EDGE_TYPES)) {
    if (!state.edges.some((e) => e.type === type)) continue;
    dom.edgeLegend.append(el("div", {}, legendLine(style), style.label));
  }
  if (state.edges.some((e) => e.manual)) {
    dom.edgeLegend.append(el("div", {}, legendLine({ color: "#c9ccd3", dash: "" }, true), "Added manually"));
  }

  toggleDropdown(dom.btnFilters, dom.filters);
  toggleDropdown(dom.btnCollection, dom.collectionMenu);
  updateCollectionStats();
  dom.btnExport.addEventListener("click", exportCollection);
  dom.importFile.addEventListener("change", () => {
    if (dom.importFile.files[0]) importCollection(dom.importFile.files[0]);
    dom.importFile.value = "";
  });

  dom.btnFit.addEventListener("click", () => fitAll());
  dom.panelClose.addEventListener("click", () => closePanel({ restoreFocus: true }));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (!dom.filters.hidden || !dom.collectionMenu.hidden) closeDropdowns();
      else closePanel({ restoreFocus: true });
    }
  });

  const names = [...new Set(state.nodes.map((n) => n.name))].sort((a, b) => a.localeCompare(b));
  for (const name of names) dom.searchList.append(el("option", { value: name }));
  const runSearch = () => {
    const q = dom.searchInput.value.trim().toLowerCase();
    if (!q) return;
    const n = state.nodes.find((x) => x.name.toLowerCase() === q)
      || state.nodes.find((x) => x.name.toLowerCase().startsWith(q))
      || state.nodes.find((x) => x.name.toLowerCase().includes(q));
    if (n) selectNode(n, { center: true });
  };
  dom.searchInput.addEventListener("change", runSearch);
  dom.searchInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") runSearch();
  });

  buildNews();
}

function legendLine(style, manual = false) {
  const ns = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(ns, "svg");
  s.setAttribute("width", 36);
  s.setAttribute("height", 10);
  const line = document.createElementNS(ns, "line");
  Object.entries({ x1: manual ? 5 : 1, y1: 5, x2: 30, y2: 5, stroke: style.color, "stroke-width": 2 })
    .forEach(([k, v]) => line.setAttribute(k, v));
  if (style.dash) line.setAttribute("stroke-dasharray", style.dash);
  s.append(line);
  const head = document.createElementNS(ns, manual ? "circle" : "path");
  if (manual) {
    Object.entries({ cx: 5, cy: 5, r: 4, fill: "#f2c94c" }).forEach(([k, v]) => head.setAttribute(k, v));
  } else {
    head.setAttribute("d", "M29,1L36,5L29,9Z");
    head.setAttribute("fill", style.color);
  }
  s.append(head);
  return s;
}

function toggleDropdown(button, panel) {
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    const open = panel.hidden;
    closeDropdowns();
    panel.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
  });
  panel.addEventListener("click", (event) => event.stopPropagation());
  document.addEventListener("click", closeDropdowns);
}

function closeDropdowns() {
  for (const [button, panel] of [[dom.btnFilters, dom.filters], [dom.btnCollection, dom.collectionMenu]]) {
    panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
  }
}

/* ---------- what's new ---------- */

function buildNews() {
  const entries = state.changelog.slice(0, NEWS_LIMIT);
  const fresh = entries.filter((e) => (Date.now() - parseDate(e.date)) / 864e5 <= NEWS_FRESH_DAYS).length;
  if (fresh) {
    dom.newsCount.textContent = fresh;
    dom.newsCount.hidden = false;
  }
  if (!entries.length) {
    dom.newsList.append(el("li", {}, "No changes yet. The log fills in when the data is updated each day."));
  }
  for (const e of entries) {
    const node = state.byId.get(e.id);
    const name = node
      ? el("button", { type: "button", onclick: () => { dom.newsDialog.close(); selectNode(node, { center: true }); } }, e.name)
      : el("span", {}, e.name);
    dom.newsList.append(
      el("li", {},
        el("time", { datetime: e.date }, formatDate(e.date)),
        `${NEWS_EVENTS[e.event] || e.event}: `, name,
        e.details ? el("div", { class: "details" }, e.details) : null),
    );
  }
  dom.btnNews.addEventListener("click", () => dom.newsDialog.showModal());
}

/* ---------- side panel ---------- */

function selectNode(n, { center = false } = {}) {
  state.selected = n;
  applyHighlight();
  openPanel(n);
  if (center || !isOnScreen(n)) centerOn(n);
}

function closePanel({ restoreFocus = false } = {}) {
  if (dom.panel.hidden) return;
  dom.panel.hidden = true;
  const prev = state.selected;
  state.selected = null;
  applyHighlight();
  if (restoreFocus && prev) dom.nodeSel.filter((n) => n === prev).node()?.focus({ preventScroll: true });
}

function openPanel(n) {
  const owned = state.collection[n.id];
  const ownedButton = (value, label) => el("button", {
    type: "button",
    "aria-pressed": String(owned === value),
    onclick: () => setOwned(n, value),
  }, label);

  const related = [
    ...n._in.map((e) => ({ e, other: e._a, text: `original (${edgeLabel(e.type)})` })),
    ...n._out.map((e) => ({ e, other: e._b, text: edgeLabel(e.type) })),
  ].sort((a, b) => (a.other.date || "9999").localeCompare(b.other.date || "9999"));

  const collector = state.collectorEditions.filter((c) => c.game_id === n.id);

  dom.panelBody.replaceChildren(...[
    el("h2", { id: "panel-title" }, n.name),
    el("div", { class: "meta" },
      el("span", { class: "swatch", style: `background:${CATEGORIES[n._cat].color}` }), " ",
      `${CATEGORIES[n._cat].label} · ${formatDate(n.date)}`),
    n.cover ? el("img", {
      class: "cover",
      src: `${IMG_URL}/t_cover_big/${n.cover}.jpg`,
      alt: `Cover: ${n.name}`,
      loading: "lazy",
      onerror: (ev) => ev.target.remove(),
    }) : null,
    el("div", { class: "owned" }, ownedButton("have", "✓ Owned"), ownedButton("want", "★ Want")),
    n.summary ? el("p", { class: "summary" }, n.summary) : null,
    section("Platforms", n.platforms.length ? el("div", {}, ...n.platforms.map((p) => el("span", { class: "tag" }, p))) : null),
    section("Releases", n.releases.length ? el("table", {}, el("tbody", {}, ...n.releases.map((r) => el("tr", {},
      el("td", {}, r.platform),
      el("td", {}, REGIONS[r.region] || r.region || "—"),
      el("td", {}, r.date ? formatDate(r.date) : r.human || "—"),
    )))) : null),
    section("Related games", related.length ? el("ul", { class: "related" }, ...related.map(({ e, other, text }) => el("li", {},
      el("button", { type: "button", onclick: () => selectNode(other, { center: true }) }, other.name),
      ` — ${text}, ${formatDate(other.date)}`,
      e.manual ? el("span", { class: "manual-tag" }, " (manual)") : null,
    ))) : null),
    section("Editions", n.editions && n.editions.length ? el("ul", {}, ...n.editions.map((ed) => el("li", {},
      ed.url ? el("a", { href: ed.url, target: "_blank", rel: "noopener" }, ed.name) : ed.name,
      ed.date ? ` (${formatDate(ed.date)})` : "",
    ))) : null),
    section("Collector's editions", collector.length ? el("ul", {}, ...collector.map((c) => el("li", {},
      c.url ? el("a", { href: c.url, target: "_blank", rel: "noopener" }, c.title) : c.title,
      el("div", { class: "meta" }, [c.platform, REGIONS[c.region] || c.region, c.date && formatDate(c.date)].filter(Boolean).join(" · ")),
      c.note ? el("div", {}, c.note) : null,
    ))) : null),
    n.url ? el("p", {}, el("a", { href: n.url, target: "_blank", rel: "noopener" }, "Open in IGDB ↗")) : null,
  ].filter(Boolean));
  dom.panel.hidden = false;
  dom.panel.scrollTop = 0;
}

function section(title, content) {
  if (!content) return null;
  return el("section", {}, el("h3", {}, title), content);
}

function edgeLabel(type) {
  return (EDGE_TYPES[type] || EDGE_TYPES.related).label.toLowerCase();
}

/* ---------- utilities ---------- */

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
    else if (key === "checked") node.checked = Boolean(value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child);
  }
  return node;
}

function formatDate(iso) {
  if (!iso) return "date unknown";
  const d = parseDate(iso);
  return d.toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" });
}

function truncate(text, max) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function wrap(text, width, maxLines) {
  const words = text.split(/\s+/);
  const lines = [];
  let line = "";
  for (const word of words) {
    if (!line) line = word;
    else if ((line + " " + word).length <= width) line += " " + word;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = truncate(lines[maxLines - 1] + "…", width + 1);
  }
  return lines.map((l) => truncate(l, width + 2));
}
