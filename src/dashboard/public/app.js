"use strict";
// Draws the hive from /api/snapshot every 2 seconds. It decides nothing: every word, count and
// state comes from the snapshot. Text from the snapshot only ever goes in with textContent or
// setAttribute, never as markup: titles, reasons and log lines are written by other people.

const $ = (id) => document.getElementById(id);
const SVG_NS = "http://www.w3.org/2000/svg";
const MOTION_KEY = "pr-goalie-motion";

/** The design's colours for each bee, and where it sits on the curve. */
const BEES = {
  scout: { x: 78, y: 120, color: "#7ec4e8", bg: "#14242c" },
  nurse: { x: 222, y: 88, color: "#f29cb8", bg: "#2b1a22" },
  builder: { x: 366, y: 124, color: "#f59e42", bg: "#2b1f12" },
  guard: { x: 510, y: 88, color: "#6ec49c", bg: "#13261d" },
  dancer: { x: 616, y: 120, color: "#b89cf2", bg: "#1f192d" },
};
/** The class of the design for each state of a cell. */
const CELL_CLASS = { ready: "ready", repaired: "fixed", human: "action", outdated: "outdated", now: "active", wait: "queued" };
const TAG_CLASS = { ...CELL_CLASS, outdated: "queued" };
const KPI_MARK = { merge: "✓", action: "!", active: "●", queued: "–" };
const STEP_CLASS = { done: "ok", failed: "err", current: "cur", skipped: "wait", pending: "wait" };
const TABS = ["needs", "activity", "health"];

const view = {
  latest: null,
  /** The pull request the user clicked, or null to follow the one in hand. */
  selected: null,
  bee: null,
  filter: "all",
  tab: "needs",
  motion: initialMotion(),
  reachable: true,
  /** The report has opened by itself once on this page. */
  reportOpened: false,
  /** The receipt of the pull request shown stays open while the page redraws. */
  receiptOpen: false,
  /** The address's #pr, #report and #tab were applied once. */
  hashApplied: false,
  /** The report closed to show a receipt, which takes the focus instead of the button. */
  receiptFocus: false,
};

function initialMotion() {
  try {
    const saved = localStorage.getItem(MOTION_KEY);
    if (saved === "on" || saved === "off") return saved === "on";
  } catch {
    // Storage may be switched off; the system setting decides then.
  }
  return !matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function svg(tag, attributes = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  if (text !== undefined) node.textContent = String(text);
  return node;
}

/** A link only to GitHub; anything else stays plain text. */
function safeLink(text, href) {
  if (typeof href !== "string" || !href.startsWith("https://github.com/")) return el("span", "", text);
  const link = el("a", "", text);
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

/** A bold lead and the plain text after it, as in "<strong>Builder:</strong> reason". */
function leadText(lead, text) {
  const nodes = [];
  if (lead) nodes.push(el("strong", "", lead), document.createTextNode(" "));
  nodes.push(document.createTextNode(text));
  return nodes;
}

/** Times are the browser's own: the server sends markers and ISO strings, never a time zone. */
const clock = (iso) =>
  iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";

const TIME_MARK = /\[\[(time|datetime):([^\]]+)\]\]/g;
function localTime(kind, iso) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return kind === "time"
    ? at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : at.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

/** Swaps every time marker in the snapshot's text for the local time. */
function localize(value) {
  if (typeof value === "string") return value.replace(TIME_MARK, (_, kind, iso) => localTime(kind, iso));
  if (Array.isArray(value)) return value.map(localize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, localize(item)]));
  }
  return value;
}
function duration(seconds) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const minutes = Math.floor(s / 60);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function toast(message) {
  const box = $("toast");
  box.textContent = message;
  box.classList.add("show");
  clearTimeout(box.hideTimer);
  box.hideTimer = setTimeout(() => box.classList.remove("show"), 2300);
}

/** Redrawing replaces nodes, so the focused one is found again by its key afterwards. */
function keepFocus(draw) {
  const key = document.activeElement?.dataset?.key;
  draw();
  if (!key) return;
  const again = document.querySelector(`[data-key="${CSS.escape(key)}"]`);
  if (again && again !== document.activeElement) again.focus({ preventScroll: true });
}

// ── app bar and hero ──
function drawTop(snapshot) {
  const { hive, night } = snapshot;
  $("brandRepo").textContent = night.repo ?? "";
  $("statusPill").className = `live-pill ${hive.status.tone}`;
  $("statusWord").textContent = hive.status.word;
  $("statusPill").title = hive.status.detail ?? "";

  $("heroEyebrow").textContent = hive.hero.eyebrow;
  $("heroTitle").textContent = hive.hero.title;
  $("heroSub").replaceChildren(...leadText(hive.hero.lead, hive.hero.sub));

  const progress = hive.progress;
  $("nightBox").hidden = progress === null;
  if (progress) {
    $("nightLeft").textContent = progress.text;
    $("nightFill").style.width = `${progress.percent}%`;
    $("nightTrack").setAttribute("aria-label", progress.text);
  }
}

// ── KPI cards and the outcome bar ──
function drawKpis(snapshot) {
  const cards = snapshot.hive.kpis.map((kpi) => {
    const card = el(kpi.filter ? "button" : "div", `kpi ${kpi.key}${kpi.filter ? " clickable" : ""}`);
    if (kpi.filter) {
      card.type = "button";
      card.dataset.kpiFilter = kpi.filter;
      card.dataset.key = `kpi-${kpi.key}`;
      card.setAttribute("aria-label", `${kpi.label}: ${kpi.value}. ${kpi.hint}. Shows only these in the hive.`);
    }
    const top = el("div", "kpi-top");
    const mark = el("span", "kpi-hex", KPI_MARK[kpi.key]);
    mark.setAttribute("aria-hidden", "true");
    top.append(el("span", "kpi-label", kpi.label), mark);
    card.append(top, el("div", "kpi-val num", kpi.value), el("div", "kpi-hint", kpi.hint));
    return card;
  });
  $("kpiGrid").replaceChildren(...cards);

  const total = snapshot.hive.cells.length || 1;
  const parts = snapshot.hive.legend
    .filter(({ count }) => count > 0)
    .map(({ state, count }) => {
      const part = el("span", `o-${state}`);
      part.style.width = `${((count / total) * 100).toFixed(2)}%`;
      return part;
    });
  $("outcomeBar").replaceChildren(...parts);
  $("outcomeBar").setAttribute("aria-label", snapshot.hive.legend.map(({ label, count }) => `${label} ${count}`).join(", "));
}

// ── agent workflow ──
function drawQueen(snapshot) {
  const { queen } = snapshot.hive;
  const [name, role] = queen.name.split(" · ");
  $("queenName").textContent = name;
  $("queenRole").textContent = role ?? "";
  $("queenLine").textContent = queen.text;
  $("queenState").textContent = queen.state;

  const { current } = snapshot;
  const working = snapshot.hive.bees.find(({ state }) => state === "Working");
  const badge = $("stageBadge");
  badge.hidden = !current;
  if (current) {
    const since = current.stepSeconds === null ? "" : ` · ${duration(current.stepSeconds)}`;
    badge.textContent = `${working?.name ?? name} · #${current.pr}${since}`;
  }
}

function curve(a, b) {
  return { mx: (a.x + b.x) / 2, my: Math.min(a.y, b.y) - 34 };
}

function drawStage(snapshot) {
  const { bees, flight } = snapshot.hive;
  if (!bees.some(({ id }) => id === view.bee)) {
    view.bee = bees.find(({ state }) => state === "Working")?.id ?? bees[0]?.id ?? null;
  }
  const stage = $("stageSvg");
  const nodes = [];

  for (let index = 0; index < bees.length - 1; index++) {
    const a = BEES[bees[index].id];
    const b = BEES[bees[index + 1].id];
    const { mx, my } = curve(a, b);
    const ends = flight ? [flight.from, flight.to] : [];
    const active = ends.includes(bees[index].id) && ends.includes(bees[index + 1].id);
    nodes.push(svg("path", {
      d: `M${a.x} ${a.y} Q${mx} ${my} ${b.x} ${b.y}`,
      fill: "none",
      stroke: active ? "#f0bd51" : "#2e4139",
      "stroke-width": active ? 3 : 2,
      class: active ? "dash-flow" : "",
    }));
  }

  for (const bee of bees) {
    const at = BEES[bee.id];
    const working = bee.state === "Working";
    const chosen = view.bee === bee.id;
    const group = svg("g", {
      class: "node",
      tabindex: 0,
      role: "button",
      "aria-pressed": String(chosen),
      "aria-label": `${bee.name}, ${bee.role}: ${bee.state}. ${bee.text}`,
      "data-bee": bee.id,
      "data-key": `bee-${bee.id}`,
    });
    if (working) {
      group.append(svg("circle", {
        cx: at.x, cy: at.y, r: 40, fill: `${at.color}22`, stroke: `${at.color}88`, "stroke-width": 1.3, class: "pulse-ring",
      }));
    }
    const ring = working ? at.color : chosen ? "#edf3ec" : bee.state === "Resting" ? "#374d43" : at.color;
    group.append(svg("circle", {
      class: "ring", cx: at.x, cy: at.y, r: 31, fill: at.bg, stroke: ring, "stroke-width": working || chosen ? 2.4 : 1.7,
    }));
    const place = svg("g", { transform: `translate(${at.x - 24}, ${at.y - 24})` });
    const bob = svg("g", { class: working ? "bobbing" : "" });
    bob.append(svg("image", { href: `/bees/${bee.id}.png`, x: 0, y: 0, width: 48, height: 48, preserveAspectRatio: "xMidYMid meet" }));
    place.append(bob);
    group.append(place);
    group.append(svg("text", {
      x: at.x, y: at.y + 47, "text-anchor": "middle", "font-size": 12, "font-weight": 700, fill: working || chosen ? at.color : "#edf3ec",
    }, bee.name));
    group.append(svg("text", { x: at.x, y: at.y + 61, "text-anchor": "middle", "font-size": 10, fill: "#98a79c" }, bee.role));
    nodes.push(group);
  }

  const chosen = bees.find(({ id }) => id === view.bee);
  if (chosen) {
    const caption = svg("text", { x: 340, y: 202, "text-anchor": "middle", "font-size": 10.8, fill: BEES[chosen.id].color });
    caption.append(svg("tspan", { "font-weight": 700 }, chosen.name));
    caption.append(svg("tspan", { fill: "#98a79c" }, ` (${chosen.role}): ${chosen.text}`));
    nodes.push(caption);
  }

  if (flight) {
    const flyer = svg("g", { id: "stageFlyer", "aria-hidden": "true" });
    flyer.append(svg("rect", { x: -24, y: -12, width: 48, height: 24, rx: 12, fill: "#f0bd51", stroke: "#101917", "stroke-width": 2 }));
    flyer.append(svg("text", {
      x: 0, y: 4, "text-anchor": "middle", "font-size": 10, "font-weight": 800, fill: "#101917", "font-family": "ui-monospace, monospace",
    }, `#${flight.pr}`));
    nodes.push(flyer);
  }
  keepFocus(() => stage.replaceChildren(...nodes));
  placeFlyer();
  syncLoop();
}

function drawHandoff(snapshot) {
  const { handoff } = snapshot.hive;
  const bar = $("handoffBar");
  if (!handoff) {
    bar.replaceChildren(el("span", "", "No handoff yet tonight."));
    return;
  }
  const text = el("span");
  text.append(...leadText(`${handoff.from} → ${handoff.to}:`, handoff.reason));
  bar.replaceChildren(el("span", "handoff-chip", `#${handoff.pr}`), text);
}

// ── the travelling pill ──
let flightT = 0.5;
let frame = null;

function placeFlyer() {
  const flight = view.latest?.hive.flight;
  const flyer = $("stageFlyer");
  if (!flight || !flyer) return;
  const a = BEES[flight.from];
  const b = BEES[flight.to];
  const { mx, my } = curve(a, b);
  const t = flightT;
  const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  const x = (1 - e) * (1 - e) * a.x + 2 * (1 - e) * e * mx + e * e * b.x;
  const y = (1 - e) * (1 - e) * a.y + 2 * (1 - e) * e * my + e * e * b.y;
  flyer.setAttribute("transform", `translate(${x.toFixed(1)}, ${y.toFixed(1)})`);
}

function tick() {
  flightT = (flightT + 0.0085) % 1;
  placeFlyer();
  frame = requestAnimationFrame(tick);
}

/** The loop runs only while motion is on, the tab is shown and a pill is flying. */
function syncLoop() {
  const run = view.motion && !document.hidden && Boolean(view.latest?.hive.flight);
  if (run && frame === null) frame = requestAnimationFrame(tick);
  if (!run && frame !== null) {
    cancelAnimationFrame(frame);
    frame = null;
    flightT = 0.5;
    placeFlyer();
  }
}

// ── PR Inspector ──
function shownPr(snapshot) {
  const { hive } = snapshot;
  if (view.selected !== null && hive.details.some(({ pr }) => pr === view.selected)) return view.selected;
  view.selected = null;
  return hive.inHand;
}

function drawInspector(snapshot) {
  const { hive } = snapshot;
  const pr = shownPr(snapshot);
  const detail = hive.details.find((one) => one.pr === pr);
  const card = $("inspCard");
  const badge = $("inspBadge");
  if (!detail) {
    badge.hidden = true;
    card.replaceChildren(el("p", "empty", "Nothing is in hand. Click a cell of the hive to see a pull request."));
    return;
  }
  const legend = hive.legend.find(({ state }) => state === detail.state);
  badge.hidden = false;
  badge.className = `tag ${TAG_CLASS[detail.state]}`;
  badge.textContent = legend?.label ?? detail.state;

  const top = el("div", "insp-top");
  top.append(el("span", "insp-id", `PR #${detail.pr}${detail.pr === hive.inHand ? " · In hand" : ""}`));
  const title = el("div", "insp-title");
  title.append(safeLink(detail.title ?? `Pull request #${detail.pr}`, detail.link));
  const parts = [top, title, el("p", "insp-desc", detail.summary)];

  if (detail.checks.length > 0) {
    const row = el("div", "checks-row");
    for (const check of detail.checks) {
      const ok = check.status === "pass";
      const words = `${ok ? "✓" : "!"} ${check.name}${check.status === "timeout" ? " (timed out)" : ""}${check.note ? ` · ${check.note}` : ""}`;
      row.append(el("span", `chk ${ok ? "ok" : "bad"}`, words));
    }
    parts.push(row);
  }

  const track = el("div", "step-track");
  track.setAttribute("role", "list");
  track.setAttribute("aria-label", "Steps");
  for (const step of detail.steps) {
    const kind = step.name === "Repair" && step.status === "done" ? "fixed" : STEP_CLASS[step.status];
    const item = el("div", `step ${kind}`);
    item.setAttribute("role", "listitem");
    item.setAttribute("aria-label", `${step.name}: ${step.status}`);
    const dot = el("span", "step-dot", step.mark);
    dot.setAttribute("aria-hidden", "true");
    item.append(dot, document.createTextNode(step.name));
    track.append(item);
  }
  parts.push(track);

  const note = el("div", "insp-note");
  if (detail.message) {
    const split = detail.message.indexOf(": ");
    note.append(...(split < 0 ? leadText(null, detail.message) : leadText(detail.message.slice(0, split + 1), detail.message.slice(split + 2))));
  } else {
    note.append(...leadText(`${legend?.label ?? "State"}:`, detail.summary));
  }
  parts.push(note);

  if (detail.receipt) {
    const box = el("details", "receipt");
    box.open = view.receiptOpen;
    box.addEventListener("toggle", () => {
      view.receiptOpen = box.open;
    });
    box.append(el("summary", "", "Receipt"));
    const list = el("dl");
    for (const [label, value] of detail.receipt.rows) list.append(el("dt", "", label), el("dd", "", value));
    box.append(list);
    parts.push(box);
  }

  if (view.selected !== null && hive.inHand !== null) {
    const follow = el("button", "follow", `Follow PR #${hive.inHand}, the one in hand`);
    follow.type = "button";
    follow.dataset.follow = "true";
    follow.dataset.key = "follow";
    parts.push(follow);
  }
  keepFocus(() => card.replaceChildren(...parts));
}

// ── honeycomb ──
let filterSignature = "";

function drawFilter(snapshot) {
  const { cells, legend } = snapshot.hive;
  const options = [["all", `All ${cells.length} PRs`], ...legend.map(({ state, label, count }) => [state, `${label} (${count})`])];
  const signature = JSON.stringify(options);
  if (signature === filterSignature) return;
  filterSignature = signature;
  const select = $("prFilter");
  select.replaceChildren(...options.map(([value, text]) => {
    const option = el("option", "", text);
    option.value = value;
    return option;
  }));
  if (!options.some(([value]) => value === view.filter)) view.filter = "all";
  select.value = view.filter;
}

function drawComb(snapshot) {
  const { cells, legend } = snapshot.hive;
  const well = $("combWell");
  const width = well.clientWidth || 560;
  const cell = Math.max(30, Math.min(44, Math.floor((width - 30) / 11)));
  const per = Math.max(6, Math.min(12, Math.floor((width - 28 - cell / 2) / (cell + 4))));
  well.style.setProperty("--cell", `${cell}px`);
  const shown = shownPr(snapshot);

  const rows = [];
  for (let index = 0; index < cells.length; index += per) {
    const row = el("div", `comb-row${(index / per) % 2 ? " odd" : ""}`);
    for (const one of cells.slice(index, index + per)) {
      const dim = view.filter !== "all" && one.state !== view.filter;
      const button = el("button", `hex ${CELL_CLASS[one.state]}${dim ? " dim" : ""}${one.pr === shown ? " selected" : ""}`);
      button.type = "button";
      button.dataset.pr = String(one.pr);
      button.dataset.key = `cell-${one.pr}`;
      button.title = one.label;
      button.setAttribute("aria-label", one.label);
      button.setAttribute("aria-pressed", String(one.pr === shown));
      button.append(el("span", "", one.pr), el("i", "", one.mark));
      row.append(button);
    }
    rows.push(row);
  }
  if (rows.length === 0) rows.push(el("p", "empty", "No pull request is in the hive yet."));
  keepFocus(() => well.replaceChildren(...rows));

  $("combSub").textContent = `All ${cells.length} PRs · click a cell to inspect it`;
  $("combLegend").replaceChildren(...legend.map(({ state, label, count }) => {
    const item = el("span");
    const swatch = el("i", `o-${state}`);
    swatch.setAttribute("aria-hidden", "true");
    item.append(swatch, document.createTextNode(`${label} `), el("b", "", count));
    return item;
  }));
}

// ── tabs ──
function prChips(prs, kind) {
  const list = el("div", "chip-list");
  for (const { pr } of prs) {
    const chip = el("button", "pr-chip", `#${pr}`);
    chip.type = "button";
    chip.dataset.pr = String(pr);
    chip.dataset.key = `chip-${kind}-${pr}`;
    chip.setAttribute("aria-label", `Inspect pull request #${pr}`);
    list.append(chip);
  }
  return list;
}

function drawNeeds(snapshot) {
  const rows = snapshot.hive.aside.map((group) => {
    const row = el("div", `need-row${group.prs.length === 0 ? " zero" : ""}`);
    const text = el("div");
    text.append(el("div", "need-title", group.label), el("div", "need-sub", group.hint));
    if (group.prs.length > 0) text.append(prChips(group.prs, group.kind));
    row.append(el("div", "need-num num", group.prs.length), text);
    return row;
  });
  const human = snapshot.hive.cells.filter(({ state }) => state === "human").length;
  $("tab-needs").textContent = `Needs you (${human})`;
  keepFocus(() => $("panel-needs").replaceChildren(...rows));
}

function drawActivity(snapshot) {
  const { activity, dancer } = snapshot.hive;
  const rows = activity.map((line, index) => {
    const row = el("div", `log-row${index === 0 ? " now" : ""}`);
    const dot = el("i", "log-dot");
    dot.setAttribute("aria-hidden", "true");
    const text = el("span");
    text.append(...leadText(`${line.who}:`, line.text));
    row.append(el("span", "log-time", clock(line.time)), dot, text);
    return row;
  });
  if (rows.length === 0) rows.push(el("p", "empty", "Nothing has happened yet."));

  const card = el("div", "rule-card");
  card.style.marginTop = "12px";
  card.append(el("span", "rule-src", "Report"));
  const body = el("div");
  const [name, role] = dancer.name.split(" · ");
  body.append(el("strong", "", `${name} · ${role ?? ""}`));
  const line = el("p", "", dancer.text);
  if (dancer.reportLink === "/report.md") {
    const link = el("a", "", "Read the report");
    link.href = "/report.md";
    line.append(document.createTextNode(" "), link);
  }
  body.append(line);
  card.append(body);
  rows.push(card);
  $("panel-activity").replaceChildren(...rows);
}

function drawHealth(snapshot) {
  const { health, memory, mergeOrder } = snapshot.hive;
  const parts = health.meters.map((meter) => {
    const row = el("div", "meter-row");
    const track = el("div", "meter-track");
    const fill = el("div", "meter-fill");
    fill.style.width = `${meter.limit > 0 ? Math.min(100, (meter.used / meter.limit) * 100) : 0}%`;
    track.append(fill);
    track.setAttribute("role", "img");
    track.setAttribute("aria-label", `${meter.label}: ${meter.text}`);
    row.append(el("span", "", meter.label), track, el("b", "", meter.text));
    return row;
  });

  const chips = el("div", "chips");
  for (const chip of health.chips) {
    chips.append(el("span", `tag ${chip.ok ? "ready" : "action"}`, `${chip.ok ? "✓" : "!"} ${chip.text}`));
  }
  for (const chip of health.chips) if (chip.help) chips.append(el("span", "chip-help", chip.help));
  parts.push(chips);

  if (memory.length === 0) parts.push(el("p", "empty", "No lessons yet. The hive learns from each repair the Guard approves."));
  for (const lesson of memory) {
    const card = el("div", "rule-card");
    const body = el("div");
    const used = lesson.usedBy.length ? `Reused on ${lesson.usedBy.map((pr) => `#${pr}`).join(", ")}.` : "Not reused yet.";
    body.append(el("strong", "", lesson.text), el("p", "", used));
    card.append(el("span", "rule-src", `#${lesson.pr}`), body);
    parts.push(card);
  }

  if (mergeOrder) {
    const card = el("div", "rule-card");
    const body = el("div");
    body.append(el("strong", "", "Merge order, advice only: the crew never merges"), el("p", "", mergeOrder.summary));
    for (const group of mergeOrder.groups) body.append(el("p", "", group));
    body.append(prChips(mergeOrder.order.map((pr) => ({ pr })), "merge"));
    card.append(el("span", "rule-src", "Order"), body);
    parts.push(card);
  }
  keepFocus(() => $("panel-health").replaceChildren(...parts));
}

function selectTab(name, focus) {
  view.tab = name;
  for (const tab of TABS) {
    const button = $(`tab-${tab}`);
    const on = tab === name;
    button.setAttribute("aria-selected", String(on));
    button.tabIndex = on ? 0 : -1;
    $(`panel-${tab}`).hidden = !on;
    if (on && focus) button.focus();
  }
}

// ── footer ──
function drawFooter(snapshot) {
  const { night, hive } = snapshot;
  $("footLeft").textContent = `PR Goalie snapshot · ${clock(snapshot.generatedAt)}${night.folder ? ` · night ${night.folder}` : ""}`;
  const parts = [];
  if (night.lastHeartbeatAgeSec !== null) parts.push(`Last heartbeat ${duration(night.lastHeartbeatAgeSec)} ago`);
  if (hive.status.detail) parts.push(hive.status.detail);
  $("footRight").textContent = parts.join(" · ");
}

// ── the morning report ──
const REPORT_SEEN = "pr-goalie-report-opened:";
let reportSignature = "";
let countFrame = null;

/** Motion is on and the system does not ask for less of it. */
const mayAnimate = () => view.motion && !matchMedia("(prefers-reduced-motion: reduce)").matches;

function drawReportButton(snapshot) {
  const { button } = snapshot.hive.report;
  const knob = $("btnReport");
  knob.className = `report-btn ${button.tone}`;
  knob.textContent = button.label;
  knob.title = button.title;
  knob.setAttribute("aria-disabled", String(!button.enabled));
}

/** A chip that links to GitHub, or plain text when there is no link. */
function linkChip(pr, href, extra = "") {
  const chip = safeLink(`#${pr}`, href);
  chip.className = `pr-chip${extra}`;
  chip.setAttribute("aria-label", `Pull request #${pr} on GitHub`);
  return chip;
}

function reportCard(title, count, wide = false) {
  const card = el("section", `report-card${wide ? " wide" : ""}`);
  const head = el("h3", "", title);
  if (count !== null) head.append(el("b", "", count));
  card.append(head);
  return card;
}

function countUp(nodes) {
  if (countFrame !== null) cancelAnimationFrame(countFrame);
  const start = performance.now();
  const step = (now) => {
    const t = Math.max(0, Math.min(1, (now - start) / 700));
    const eased = 1 - Math.pow(1 - t, 3);
    for (const node of nodes) node.textContent = String(Math.round(Number(node.dataset.value) * eased));
    countFrame = t < 1 ? requestAnimationFrame(step) : null;
  };
  countFrame = requestAnimationFrame(step);
}

function drawReport(snapshot, animate) {
  const { report } = snapshot.hive;
  const signature = JSON.stringify(report);
  if (!animate && signature === reportSignature) return;
  reportSignature = signature;
  const dialog = $("reportDialog");
  dialog.classList.toggle("report-animate", animate);
  $("reportSoFar").hidden = report.final;
  const { date, repo, reviewed, ready, needYou } = report.headline;
  $("reportTitle").textContent = [date ? `The night of ${date}` : "The night", repo].filter(Boolean).join(" · ");

  const numbers = [];
  const kpis = [
    ["queued", "Reviewed", reviewed, "–"],
    ["merge", "Ready to merge", ready, "✓"],
    ["action", "Need you", needYou, "!"],
  ].map(([key, label, value, mark], index) => {
    const card = el("div", `kpi ${key}`);
    card.style.animationDelay = `${index * 70}ms`;
    const top = el("div", "kpi-top");
    const hex = el("span", "kpi-hex", mark);
    hex.setAttribute("aria-hidden", "true");
    top.append(el("span", "kpi-label", label), hex);
    const number = el("div", "kpi-val num", animate ? 0 : value);
    number.dataset.value = String(value);
    numbers.push(number);
    card.append(top, number);
    return card;
  });
  $("reportKpis").replaceChildren(...kpis);

  const ready_ = reportCard("Ready to merge", report.ready.prs.length);
  if (report.ready.prs.length === 0) ready_.append(el("p", "", "Nothing is ready to merge."));
  else {
    const list = el("div", "chip-list");
    for (const { pr, link, repaired } of report.ready.prs) list.append(linkChip(pr, link, repaired ? " repaired" : ""));
    ready_.append(list);
  }
  if (report.ready.mergeOrder) {
    ready_.append(el("p", "", `Merge order, advice only: ${report.ready.mergeOrder.summary}`));
    for (const group of report.ready.mergeOrder.groups) ready_.append(el("p", "", group));
  } else {
    ready_.append(el("p", "", report.final ? "No merge-order advice was worked out." : "Merge-order advice comes once the night is over."));
  }

  const repaired = reportCard("Repaired by the crew", report.repaired.length);
  if (report.repaired.length === 0) repaired.append(el("p", "", "The crew repaired nothing."));
  for (const { pr, link, fixed } of report.repaired) {
    const row = el("div", "rule-card");
    const body = el("div");
    const see = el("button", "receipt-link", "See its receipt in the PR Inspector");
    see.type = "button";
    see.dataset.receipt = String(pr);
    see.dataset.key = `receipt-${pr}`;
    body.append(el("strong", "", fixed), document.createElement("br"), see);
    row.append(linkChip(pr, link, " repaired"), body);
    repaired.append(row);
  }

  const needs = reportCard("Needs you", report.headline.needYou);
  if (report.needsYou.length === 0) needs.append(el("p", "", "Nothing needs you."));
  for (const group of report.needsYou) {
    const row = el("div", "need-row");
    const text = el("div");
    const chips = el("div", "chip-list");
    for (const { pr, link } of group.prs) chips.append(linkChip(pr, link));
    text.append(el("div", "need-title", group.label), el("div", "need-sub", group.hint), chips);
    row.append(el("div", "need-num num", group.prs.length), text);
    needs.append(row);
  }

  const learned = reportCard("What the crew learned", report.lessons.length);
  if (report.lessons.length === 0) learned.append(el("p", "", "The crew learned nothing new."));
  for (const lesson of report.lessons) {
    const row = el("div", "rule-card");
    const body = el("div");
    const used = lesson.usedBy.length ? `Reused on ${lesson.usedBy.map((pr) => `#${pr}`).join(", ")}.` : "Not reused yet.";
    body.append(el("strong", "", lesson.text), el("p", "", used));
    row.append(el("span", "rule-src", `#${lesson.pr}`), body);
    learned.append(row);
  }

  const inNumbers = reportCard("The night in numbers", null, true);
  const list = el("dl", "numbers");
  for (const { label, value } of report.numbers) {
    const item = el("div");
    item.append(el("dt", "", label), el("dd", "", value));
    list.append(item);
  }
  inNumbers.append(list);

  const cards = [ready_, repaired, needs, learned, inNumbers];
  cards.forEach((card, index) => {
    card.style.animationDelay = `${200 + index * 90}ms`;
  });
  keepFocus(() => $("reportBody").replaceChildren(...cards));

  const raw = $("reportRaw");
  if (report.link === "/report.md") {
    const open = el("a", "", "Open report.md");
    open.href = "/report.md";
    open.target = "_blank";
    open.rel = "noopener";
    raw.replaceChildren(open);
  } else {
    raw.replaceChildren(document.createTextNode("report.md is not written yet: the Dancer writes it when the night ends."));
  }
  if (animate) countUp(numbers);
}

/** True when the page was opened at an address that names a pull request or a tab. */
const ASKED_FOR_A_VIEW = (() => {
  const asked = new URLSearchParams(location.hash.slice(1));
  return asked.has("pr") || asked.has("tab");
})();

function openReport() {
  if (!view.latest) return;
  const dialog = $("reportDialog");
  drawReport(view.latest, mayAnimate());
  if (!dialog.open) dialog.showModal();
  $("reportClose").focus();
  syncHash();
}

/** Once for each night, the first time it is seen finished. */
function maybeOpenReport(snapshot) {
  const { report } = snapshot.hive;
  if (!report.final || $("reportDialog").open) return;
  // An address that names a pull request or a tab asked for that view, not for the report.
  if (ASKED_FOR_A_VIEW) return;
  const key = `${REPORT_SEEN}${snapshot.night.folder ?? ""}`;
  try {
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, "yes");
  } catch {
    // Without storage it opens once for this page, which the flag below keeps.
    if (view.reportOpened) return;
  }
  view.reportOpened = true;
  openReport();
}

function draw(snapshot) {
  view.latest = snapshot;
  drawReportButton(snapshot);
  if ($("reportDialog").open) drawReport(snapshot, false);
  maybeOpenReport(snapshot);
  drawTop(snapshot);
  drawKpis(snapshot);
  drawQueen(snapshot);
  drawStage(snapshot);
  drawHandoff(snapshot);
  drawInspector(snapshot);
  drawFilter(snapshot);
  drawComb(snapshot);
  drawNeeds(snapshot);
  drawActivity(snapshot);
  drawHealth(snapshot);
  drawFooter(snapshot);
  if (!view.hashApplied) {
    view.hashApplied = true;
    applyHash(true);
  }
}

function drawMotion() {
  document.body.classList.toggle("motion-off", !view.motion);
  $("btnMotion").setAttribute("aria-pressed", String(view.motion));
  syncLoop();
}

// ── events ──
$("btnMotion").addEventListener("click", () => {
  view.motion = !view.motion;
  try {
    localStorage.setItem(MOTION_KEY, view.motion ? "on" : "off");
  } catch {
    // Not kept, then; the switch still works for this visit.
  }
  drawMotion();
});

$("btnReport").addEventListener("click", (event) => {
  const report = view.latest?.hive.report;
  if (!report) return;
  // A running night shows its report so far, on Shift-click only.
  const preview = event.shiftKey && view.latest.night.status !== "none";
  if (report.button.enabled || preview) openReport();
  else toast(report.button.title);
});

$("reportClose").addEventListener("click", () => $("reportDialog").close());

/** Escape closes the dialog by itself; either way, focus goes back to the button unless a receipt took it. */
$("reportDialog").addEventListener("close", () => {
  if (countFrame !== null) cancelAnimationFrame(countFrame);
  countFrame = null;
  if (view.receiptFocus) view.receiptFocus = false;
  else $("btnReport").focus();
  syncHash();
});

$("reportDialog").addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target.closest("[data-receipt]") : null;
  if (!target) return;
  view.receiptFocus = true;
  $("reportDialog").close();
  inspect(Number(target.dataset.receipt), { receipt: true });
  const receipt = document.querySelector("#inspCard details.receipt");
  const card = $("inspCard");
  card.scrollIntoView({ behavior: mayAnimate() ? "smooth" : "auto", block: "center" });
  (receipt?.querySelector("summary") ?? card).focus?.();
});

$("prFilter").addEventListener("change", (event) => {
  view.filter = event.target.value;
  if (view.latest) drawComb(view.latest);
});

function inspect(pr, { receipt = false } = {}) {
  view.selected = pr;
  view.receiptOpen = receipt;
  syncHash();
  if (!view.latest) return;
  drawInspector(view.latest);
  drawComb(view.latest);
}

// ── deep links: #pr=<number>, #report, #tab=activity|health ──

/** The address as the view stands, so that it can be copied. Set without a history entry. */
function syncHash() {
  const parts = [];
  if (view.selected !== null) parts.push(`pr=${view.selected}`);
  if (view.tab !== "needs") parts.push(`tab=${view.tab}`);
  if ($("reportDialog").open) parts.push("report");
  const hash = parts.length > 0 ? `#${parts.join("&")}` : `${location.pathname}${location.search}`;
  history.replaceState(null, "", hash);
}

/** Opens the views the address names. With `first` false it also closes the report when it is gone. */
function applyHash(first) {
  if (!view.latest) return;
  const params = new URLSearchParams(location.hash.slice(1));
  const tab = params.get("tab");
  if (TABS.includes(tab)) selectTab(tab, false);
  const pr = Number(params.get("pr"));
  if (params.has("pr") && view.latest.hive.details.some((one) => one.pr === pr)) inspect(pr, { receipt: true });
  if (params.has("report")) {
    // Seen: the one-time opening at the end of the night would only repeat it.
    if (!$("reportDialog").open) openReport();
  } else if (!first && $("reportDialog").open) {
    $("reportDialog").close();
  }
}

/** A tab the user chose by hand: it goes into the address too. */
function chooseTab(name, focus) {
  selectTab(name, focus);
  syncHash();
}

window.addEventListener("hashchange", () => applyHash(false));

function chooseBee(id) {
  view.bee = id;
  if (view.latest) drawStage(view.latest);
}

document.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const pr = target.closest("[data-pr]");
  if (pr) return inspect(Number(pr.dataset.pr));
  if (target.closest("[data-follow]")) {
    inspect(null);
    return toast("Following the pull request in hand again");
  }
  const bee = target.closest("[data-bee]");
  if (bee) return chooseBee(bee.dataset.bee);
  const tab = target.closest("[data-subtab]");
  if (tab) return chooseTab(tab.dataset.subtab, false);
  const kpi = target.closest("[data-kpi-filter]");
  if (kpi) {
    view.filter = kpi.dataset.kpiFilter;
    $("prFilter").value = view.filter;
    if (view.latest) drawComb(view.latest);
    $("combWell").scrollIntoView({ behavior: view.motion ? "smooth" : "auto", block: "center" });
  }
});

$("stageSvg").addEventListener("keydown", (event) => {
  const bee = event.target instanceof Element ? event.target.closest("[data-bee]") : null;
  if (!bee || (event.key !== "Enter" && event.key !== " ")) return;
  event.preventDefault();
  chooseBee(bee.dataset.bee);
});

document.querySelector(".subtabs").addEventListener("keydown", (event) => {
  const at = TABS.indexOf(view.tab);
  const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: TABS.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  chooseTab(TABS[(next + TABS.length) % TABS.length], true);
});

document.addEventListener("visibilitychange", syncLoop);

let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => view.latest && drawComb(view.latest), 90);
});

let busy = false;
async function poll() {
  if (busy) return;
  busy = true;
  try {
    const response = await fetch("/api/snapshot", { cache: "no-store" });
    if (!response.ok) throw new Error(`status ${response.status}`);
    draw(localize(await response.json()));
    if (!view.reachable) toast("The dashboard server answers again");
    view.reachable = true;
  } catch {
    if (view.reachable) toast("Cannot reach the dashboard server. Is the command still running?");
    view.reachable = false;
    $("statusPill").className = "live-pill bad";
    $("statusWord").textContent = "Server unreachable";
  } finally {
    busy = false;
  }
}

drawMotion();
selectTab("needs", false);
poll().catch(() => undefined);
setInterval(() => {
  poll().catch(() => undefined);
}, 2000);
