"use strict";
// Draws the hive from /api/snapshot. It decides nothing: every word, count and state comes from
// the snapshot. Text from data always goes in with textContent, never as markup.

const $ = (id) => document.getElementById(id);
const SVG = "http://www.w3.org/2000/svg";
const ROOM_OF = { diagnoser: "diagnoser", fixer: "fixer", reviewer: "reviewer", human: "dancer" };

let latest = null;
let selected = null;
let lastSeq = null;
let noteTimer = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function svg(tag, attributes) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

/** The bee of the mock-up, drawn as nodes. */
function bee(crown, body = "#f2c14e") {
  const drawing = svg("svg", { class: "bee", viewBox: "0 0 50 40", "aria-hidden": "true" });
  for (const cx of ["22", "33"]) {
    drawing.append(svg("ellipse", { class: "w", cx, cy: "12", rx: "8", ry: "9", fill: "#fff", stroke: "#cdbf9f", opacity: ".92" }));
  }
  drawing.append(svg("ellipse", { cx: "27", cy: "25", rx: "15", ry: "10", fill: body }));
  drawing.append(svg("path", { d: "M21 16.5v17M28 15.2v19.6M35 17v16", stroke: "#3a3226", "stroke-width": "3.2", "stroke-linecap": "round" }));
  drawing.append(svg("circle", { cx: "12", cy: "24", r: "6.5", fill: "#3a3226" }));
  drawing.append(svg("circle", { cx: "10", cy: "23", r: "1.3", fill: "#fff" }));
  if (crown) {
    drawing.append(svg("path", { d: "M4.5 16.5l1.5-8 3.8 4.6 3.2-6 2.6 6.4 3.4-3.4-.6 7z", fill: "#b8740f", stroke: "#fff", "stroke-width": ".8" }));
  }
  return drawing;
}

function safeLink(text, href) {
  const isOurs = typeof href === "string" && (href.startsWith("https://github.com/") || href === "/report.md");
  if (!isOurs) return el("span", null, text);
  const a = el("a", null, text);
  a.href = href;
  if (href.startsWith("https://")) {
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  }
  return a;
}

function time(iso) {
  return iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
}

function ago(seconds) {
  if (seconds === null || seconds === undefined) return "";
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function drawHead({ night, hive }) {
  const alert = $("alert");
  alert.hidden = !hive.alert;
  alert.textContent = hive.alert || "";

  const parts = [night.repo || "no repository yet"];
  if (night.folder) parts.push(`night of ${night.folder}`);
  if (night.startedAt) parts.push(`started ${time(night.startedAt)}, ends ${time(night.deadline)}`);
  if (night.mode && night.mode !== "real") parts.push(`Tirion ${night.mode}: a dry run`);
  $("where").textContent = parts.join(" · ");

  const { before, highlight, after } = hive.headline;
  const headline = $("headline");
  headline.replaceChildren(document.createTextNode(before));
  if (highlight) headline.append(el("em", null, highlight));
  headline.append(document.createTextNode(after));

  $("pill").className = `pill ${night.status}`;
  $("pill-text").textContent = hive.pill;
  const clock = [];
  if (night.timeLeftSec !== null) clock.push(`${ago(night.timeLeftSec)} left`);
  if (night.lastHeartbeatAgeSec !== null) clock.push(`last sign of life ${ago(night.lastHeartbeatAgeSec)} ago`);
  $("clock").textContent = clock.join(" · ");
}

function drawComb({ hive }) {
  const comb = $("comb");
  const rows = [];
  hive.cells.forEach((cell, index) => {
    if (index % 10 === 0) rows.push(el("div", `row${(index / 10) % 2 ? " odd" : ""}`));
    const button = el("button", `cell hex ${cell.state}${cell.pr === shownPr(hive) ? " sel" : ""}`);
    button.type = "button";
    button.setAttribute("aria-label", cell.label);
    button.title = cell.label;
    button.setAttribute("aria-pressed", String(cell.pr === selected));
    const face = el("span", null, String(cell.pr));
    face.append(el("small", null, cell.mark));
    button.append(face);
    button.addEventListener("click", () => {
      selected = cell.pr;
      drawComb(latest);
      drawDetail(latest);
    });
    rows.at(-1).append(button);
  });
  comb.replaceChildren(...(rows.length > 0 ? rows : [el("p", "empty", "The comb is empty.")]));
  $("legend").replaceChildren(...hive.legend.map(({ state, mark, label, count }) => {
    const item = el("span");
    item.append(el("i", `hex sw-${state}`));
    item.append(document.createTextNode(`${mark ? `${mark} ` : ""}${label} `));
    item.append(el("b", null, String(count)));
    return item;
  }));
}

function shownPr(hive) {
  return selected ?? hive.inHand;
}

function drawDetail({ hive }) {
  const pr = shownPr(hive);
  const detail = hive.details.find((one) => one.pr === pr);
  $("inhand-title").textContent = selected === null ? "In hand now" : "Selected cell";
  $("d-follow").hidden = selected === null;
  const title = $("d-title");
  if (!detail) {
    title.textContent = "Nothing in hand";
    $("d-by").textContent = "";
    $("d-trail").replaceChildren();
    $("d-say").hidden = true;
    $("d-receipt").replaceChildren();
    return;
  }
  title.replaceChildren(safeLink(`#${detail.pr}`, detail.link));
  if (detail.title) title.append(document.createTextNode(` · ${detail.title}`));
  $("d-by").textContent = detail.summary;
  $("d-trail").replaceChildren(...detail.steps.map((step) => {
    const box = el("div", step.status);
    box.append(el("i", "hex", step.mark));
    box.append(document.createTextNode(step.name));
    box.title = `${step.name}: ${step.status}`;
    return box;
  }));
  const say = $("d-say");
  say.hidden = !detail.message;
  say.textContent = detail.message || "";
  drawReceipt(detail.receipt);
}

function drawReceipt(receipt) {
  const box = $("d-receipt");
  if (!receipt) {
    box.replaceChildren();
    return;
  }
  const details = el("details", "receipt");
  details.append(el("summary", null, "Receipt"));
  const table = el("table");
  for (const [name, value] of receipt.rows) {
    const row = el("tr");
    row.append(el("td", null, name));
    row.append(el("td", null, value));
    table.append(row);
  }
  details.append(table);
  box.replaceChildren(details);
}

function drawColony({ hive }) {
  $("queen-bee").replaceChildren(bee(true, "#e9a92c"));
  const name = $("queen-name");
  const [bee0, role] = hive.queen.name.split(" · ");
  name.replaceChildren(document.createTextNode(`${bee0} `), el("span", null, `· ${role}`));
  $("queen-text").textContent = hive.queen.text;
  $("queen-state").textContent = hive.queen.state;

  const rooms = hive.rooms.map((room) => {
    const isWorking = room.state === "Working";
    const box = el("div", `room${isWorking ? " live working" : ""}${room.state === "Blocked" ? " blocked" : ""}`);
    box.dataset.room = room.id;
    box.append(el("span", "st tag", room.state));
    box.append(el("h3", null, room.room));
    box.append(el("div", "who", room.bee ? `${room.bee} · ${room.role}` : room.role));
    if (room.id === "entrance") {
      box.append(el("div", "big", String(room.count)));
      box.append(el("p", null, room.text));
      const mini = el("div", "mini");
      for (let i = 0; i < Math.min(room.count, 12); i++) mini.append(el("i", "hex"));
      box.append(mini);
    } else {
      box.append(bee(false));
      box.append(el("p", null, room.text));
    }
    return box;
  });
  const dancer = el("div", "room dancer");
  dancer.dataset.room = "dancer";
  const [dancerBee, dancerRole] = hive.dancer.name.split(" · ");
  dancer.append(el("h3", null, "Dance floor"));
  dancer.append(el("div", "who", `${dancerBee} · ${dancerRole}`));
  dancer.append(bee(false));
  dancer.append(el("p", null, hive.dancer.text));
  if (hive.dancer.reportLink) {
    const p = el("p");
    p.append(safeLink("Open report.md", hive.dancer.reportLink));
    dancer.append(p);
  }
  $("rooms").replaceChildren(...rooms, dancer, $("dot"));
}

function drawHandoff({ handoffs }) {
  const newest = handoffs[0];
  const seen = lastSeq;
  lastSeq = newest ? newest.seq : (lastSeq ?? -1);
  // The first snapshot only sets the mark: a handoff from before the page opened is not new.
  if (!newest || seen === null || newest.seq <= seen) return;
  const names = { diagnoser: "Nurse", fixer: "Builder", reviewer: "Guard", human: "you" };
  $("handoff-note").textContent =
    `${names[newest.from] || newest.from} → ${names[newest.to] || newest.to} (#${newest.pr}): ${newest.reason}`;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { $("handoff-note").textContent = ""; }, 8000);
  travel(ROOM_OF[newest.from], ROOM_OF[newest.to]);
}

function travel(from, to) {
  const rooms = $("rooms");
  const a = rooms.querySelector(`[data-room="${from}"]`);
  const b = rooms.querySelector(`[data-room="${to}"]`);
  const dot = $("dot");
  if (!a || !b) return;
  const centre = (room) => [room.offsetLeft + room.offsetWidth / 2, room.offsetTop + room.offsetHeight / 2];
  const [x1, y1] = centre(a);
  const [x2, y2] = centre(b);
  dot.hidden = false;
  dot.style.transition = "none";
  dot.style.left = `${x1}px`;
  dot.style.top = `${y1}px`;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    dot.style.transition = "";
    dot.style.left = `${x2}px`;
    dot.style.top = `${y2}px`;
  }));
  setTimeout(() => { dot.hidden = true; }, 3000);
}

function drawAside({ hive }) {
  const total = hive.aside.reduce((sum, group) => sum + group.prs.length, 0);
  $("aside-count").textContent = `${total} pull request${total === 1 ? "" : "s"}`;
  $("aside").replaceChildren(...hive.aside.map((group) => {
    const row = el("div", `reason${group.prs.length === 0 ? " zero" : ""}`);
    row.append(el("b", "n", String(group.prs.length)));
    const text = el("p", null, group.label);
    const list = el("span");
    if (group.prs.length === 0) list.textContent = "none so far tonight";
    group.prs.forEach(({ pr, link }, index) => {
      if (index > 0) list.append(document.createTextNode(", "));
      list.append(safeLink(`#${pr}`, link));
    });
    text.append(list);
    row.append(text);
    return row;
  }));
}

function drawMemory({ hive }) {
  const uses = hive.memory.reduce((sum, lesson) => sum + lesson.usedBy.length, 0);
  $("memory-count").textContent = `${hive.memory.length} lesson${hive.memory.length === 1 ? "" : "s"}, used ${uses} time${uses === 1 ? "" : "s"}`;
  $("memory").replaceChildren(...(hive.memory.length === 0
    ? [el("p", "empty", "Nothing learned yet.")]
    : hive.memory.map((lesson) => {
      const note = el("div", "note");
      note.append(el("b", null, `From #${lesson.pr}`));
      note.append(document.createTextNode(` · ${lesson.text}`));
      if (lesson.usedBy.length > 0) note.append(el("i", null, ` Used on ${lesson.usedBy.map((pr) => `#${pr}`).join(", ")}.`));
      return note;
    })));
}

function drawHealth({ hive }) {
  const chips = [];
  for (const chip of hive.health.chips) {
    chips.push(el("span", chip.ok ? null : "bad", `${chip.ok ? "✓" : "!"} ${chip.text}`));
    if (chip.help) chips.push(el("span", "help", chip.help));
  }
  $("chips").replaceChildren(...chips);
  $("meters").replaceChildren(...hive.health.meters.map((meter) => {
    const row = el("div", "meter");
    row.append(document.createTextNode(meter.label));
    const track = el("span");
    const fill = el("i");
    fill.style.width = `${meter.limit > 0 ? Math.min(100, (meter.used / meter.limit) * 100) : 0}%`;
    track.append(fill);
    row.append(track);
    row.append(el("b", null, meter.text));
    return row;
  }));
}

function drawMerge({ hive }) {
  const advice = hive.mergeOrder;
  $("merge").hidden = !advice;
  if (!advice) return;
  const body = [el("p", null, advice.summary)];
  for (const group of advice.groups) body.push(el("p", null, group));
  if (advice.order.length > 0) {
    body.push(el("p", null, "Suggested order:"));
    const list = el("ol");
    for (const pr of advice.order) list.append(el("li", null, `#${pr}`));
    body.push(list);
  }
  $("merge-body").replaceChildren(...body);
}

function drawLog({ logTail }) {
  const log = $("log");
  const following = log.scrollHeight - log.scrollTop - log.clientHeight < 30;
  log.textContent = logTail.join("\n");
  if (following) log.scrollTop = log.scrollHeight;
}

function draw(snapshot) {
  latest = snapshot;
  if (selected !== null && !snapshot.hive.details.some((one) => one.pr === selected)) selected = null;
  drawHead(snapshot);
  drawComb(snapshot);
  drawDetail(snapshot);
  drawColony(snapshot);
  drawHandoff(snapshot);
  drawAside(snapshot);
  drawMemory(snapshot);
  drawHealth(snapshot);
  drawMerge(snapshot);
  drawLog(snapshot);
}

let busy = false;
async function poll() {
  if (busy) return;
  busy = true;
  try {
    const response = await fetch("/api/snapshot", { cache: "no-store" });
    if (!response.ok) throw new Error(`status ${response.status}`);
    draw(await response.json());
  } catch {
    const alert = $("alert");
    alert.hidden = false;
    alert.textContent = "Cannot reach the dashboard server. Is the command still running?";
  } finally {
    busy = false;
  }
}

$("d-follow").addEventListener("click", () => {
  selected = null;
  if (latest) {
    drawComb(latest);
    drawDetail(latest);
  }
});
poll().catch(() => undefined);
setInterval(() => {
  poll().catch(() => undefined);
}, 2000);
