"use strict";
// Draws the snapshot. It decides nothing: every figure and every state comes from /api/snapshot.
// Text from data is always set with textContent, never as markup.

const $ = (id) => document.getElementById(id);
const ICONS = { done: "✔", current: "▶", failed: "✖", skipped: "–", pending: "○" };
const STATE_WORDS = { idle: "○ idle", working: "● working", waiting: "◔ waiting", blocked: "⚠ blocked" };
const VERDICT_MARK = { ready: "✔ ready", repaired: "✚ repaired", "needs-human": "⚠ needs-human", outdated: "– outdated" };
const SETUP_MARK = { ok: "✔ ok", missing: "✖ missing", unknown: "? unknown" };
const BLOCKED_TAG = {
  "tirion-paused": "PAUSED",
  "budget-used": "BUDGET",
  "tirion-failed": "TIRION FAILED",
  "reviewer-veto": "REVIEWER",
};
const BAR = ["ready", "repaired", "needsHuman", "outdated", "failed", "inProgress", "queued"];
const BAR_CLASS = { needsHuman: "needs-human" };
const BAR_WORDS = {
  ready: "ready", repaired: "repaired", needsHuman: "needs-human", outdated: "outdated",
  failed: "failed", inProgress: "in progress", queued: "queued",
};

let latest = null;
let lastSeq = null;
let noteTimer = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function fill(parent, children) {
  parent.replaceChildren(...children);
}

function duration(seconds) {
  if (seconds === null || seconds === undefined) return "–";
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
}

function safeLink(text, href) {
  if (typeof href !== "string" || !href.startsWith("https://github.com/")) return el("span", null, text);
  const a = el("a", null, text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function drawTop(snapshot) {
  const { night } = snapshot;
  $("repo").textContent = night.repo ? `${night.repo}${night.mode ? ` · tirion ${night.mode}` : ""}` : "";
  const pill = $("status");
  pill.textContent = night.status;
  pill.className = `pill ${night.status}`;
  $("countdown").textContent = night.timeLeftSec === null ? "" : `time left ${duration(night.timeLeftSec)}`;
  $("heartbeat").textContent =
    night.lastHeartbeatAgeSec === null ? "" : `last heartbeat ${duration(night.lastHeartbeatAgeSec)} ago`;
  const banner = $("banner");
  const text = night.banner || snapshot.message || (night.resumed ? resumedText(night.resumed) : "");
  banner.hidden = text === "";
  banner.textContent = text;
  banner.className = night.status === "finished" ? "finished" : "";
}

function resumedText({ pr, step }) {
  return pr === null ? "Resumed after a restart." : `Resumed after a restart at PR ${pr}, step ${step}.`;
}

function drawSetup({ setup }) {
  const missing = setup.filter(({ status }) => status === "missing").length;
  $("setup").open = missing > 0;
  $("setup-summary").textContent = missing > 0 ? `(${missing} missing)` : "(all ok)";
  fill($("setup-list"), setup.map((item) => {
    const li = el("li", null, `${SETUP_MARK[item.status]}  ${item.label}`);
    if (item.status !== "ok") li.append(el("span", "help", `  ${item.help}`));
    return li;
  }));
}

function drawCrew({ agents }) {
  const crew = $("crew");
  const cards = agents.map((agent) => {
    const card = el("div", `card ${agent.state}`);
    card.dataset.agent = agent.id;
    card.append(el("div", "name", agent.name));
    card.append(el("div", "state", `${STATE_WORDS[agent.state]}${agent.pr ? ` · PR ${agent.pr}` : ""}`));
    if (agent.reason) card.append(el("div", "reason", agent.reason));
    card.append(el("div", "action", agent.lastAction || "nothing yet"));
    return card;
  });
  fill(crew, [...cards, $("dot")]);
}

const AGENT_OF = { diagnoser: "diagnoser", reviewer: "reviewer", fixer: "fixer", human: null };

function drawHandoffs({ handoffs }) {
  const newest = handoffs[0];
  const seen = lastSeq;
  lastSeq = newest ? newest.seq : (lastSeq ?? -1);
  // The first snapshot only sets the mark: a handoff from before the page opened is not new.
  if (!newest || seen === null || newest.seq <= seen) return;
  const note = `${newest.from} → ${newest.to} (PR ${newest.pr}): ${newest.reason}${newest.overruled ? ` [${newest.overruled}]` : ""}`;
  $("handoff-note").textContent = note;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { $("handoff-note").textContent = ""; }, 8000);
  travel(AGENT_OF[newest.from], AGENT_OF[newest.to] ?? "fixer");
}

function travel(from, to) {
  const crew = $("crew");
  const a = crew.querySelector(`[data-agent="${from}"]`);
  const b = crew.querySelector(`[data-agent="${to}"]`);
  const dot = $("dot");
  if (!a || !b) return;
  const centre = (card) => [card.offsetLeft + card.offsetWidth / 2, card.offsetTop + card.offsetHeight / 2];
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

function drawPipeline({ current }) {
  $("current-title").textContent = current
    ? `PR ${current.pr}${current.title ? ` · ${current.title}` : ""}${current.step ? ` · ${current.step} for ${duration(current.stepSeconds)}` : ""}`
    : "nothing";
  const steps = current ? current.steps : [];
  fill($("pipeline"), steps.map((step) => {
    const li = el("li", step.status);
    li.append(el("span", "icon", ICONS[step.status]));
    li.append(el("span", null, step.name));
    li.append(el("span", "result", step.result || step.status));
    return li;
  }));
}

function drawQueue({ counts }) {
  const total = BAR.reduce((sum, key) => sum + counts[key], 0);
  fill($("bar"), BAR.filter((key) => counts[key] > 0).map((key) => {
    const part = el("span", `c-${BAR_CLASS[key] || key}`);
    part.style.width = `${(counts[key] / total) * 100}%`;
    part.title = `${BAR_WORDS[key]}: ${counts[key]}`;
    return part;
  }));
  fill($("legend"), BAR.map((key) => {
    const li = el("li");
    li.append(el("span", `swatch c-${BAR_CLASS[key] || key}`));
    li.append(document.createTextNode(`${BAR_WORDS[key]} ${counts[key]}`));
    return li;
  }));
}

function drawHelp({ blocked, needsHuman }) {
  const active = blocked.filter((item) => item.active).length;
  $("help-count").textContent = `(${active + needsHuman.length} to look at)`;
  fill($("blocked"), blocked.length === 0 ? [el("li", "empty", "Nothing is blocked.")] : blocked.map((item) => {
    const li = el("li");
    li.append(el("span", item.active ? "tag" : "tag old", BLOCKED_TAG[item.kind] || item.kind));
    const when = new Date(item.time).toLocaleTimeString();
    li.append(document.createTextNode(`${when}${item.pr ? ` · PR ${item.pr}` : ""} · ${item.reason}`));
    if (item.until) li.append(document.createTextNode(` Repairs start again at ${new Date(item.until).toLocaleTimeString()}.`));
    return li;
  }));
  fill($("needs-human"), needsHuman.length === 0 ? [el("li", "empty", "No pull request needs a person.")] : needsHuman.map((item) => {
    const li = el("li");
    li.append(el("span", "tag", "HUMAN"));
    li.append(safeLink(`PR ${item.pr}`, item.link));
    li.append(document.createTextNode(` · ${item.reason}`));
    return li;
  }));
}

function drawPulls({ pulls }) {
  const wanted = $("filter").value;
  const rows = pulls.filter((pull) => (
    wanted === "all" || (wanted === "waiting" ? pull.verdict === null : pull.verdict === wanted)
  ));
  fill($("pulls"), rows.map((pull) => {
    const tr = el("tr");
    const number = el("td");
    number.append(safeLink(String(pull.pr), pull.link));
    tr.append(number);
    tr.append(el("td", null, pull.verdict ? VERDICT_MARK[pull.verdict] : `… ${pull.state}`));
    tr.append(el("td", null, pull.reason));
    tr.append(el("td", null, pull.minutes === null ? "" : String(pull.minutes)));
    return tr;
  }));
}

function drawLessons({ lessons }) {
  const items = lessons.stored.map((lesson) => el("li", null, `From PR ${lesson.pr}: ${lesson.text}`));
  for (const use of lessons.used) {
    items.push(el("li", "muted", `PR ${use.pr} used the lesson from PR ${use.fromPr}.`));
  }
  fill($("lessons"), items.length === 0 ? [el("li", "empty", "Nothing learned yet.")] : items);
}

function drawBudgets({ budgets }) {
  const meters = [
    ["Tirion runs this hour", budgets.tirionHour],
    ["Tirion runs this night", budgets.tirionNight],
    ["Model calls", budgets.modelCalls],
  ];
  fill($("budgets"), meters.map(([label, { used, limit }]) => {
    const ratio = limit > 0 ? used / limit : 0;
    const box = el("div", "meter");
    box.append(el("div", "small", `${label}: ${used} of ${limit}${ratio >= 1 ? " (used up)" : ""}`));
    const track = el("div", "track");
    const bar = el("div", `fill${ratio >= 1 ? " full" : ratio >= 0.75 ? " high" : ""}`);
    bar.style.width = `${Math.min(100, ratio * 100)}%`;
    track.append(bar);
    box.append(track);
    return box;
  }));
}

function drawLog({ logTail }) {
  const log = $("log");
  const following = log.scrollHeight - log.scrollTop - log.clientHeight < 30;
  log.textContent = logTail.join("\n");
  if (following) log.scrollTop = log.scrollHeight;
}

function draw(snapshot) {
  latest = snapshot;
  drawTop(snapshot);
  drawSetup(snapshot);
  drawCrew(snapshot);
  drawHandoffs(snapshot);
  drawPipeline(snapshot);
  drawQueue(snapshot);
  drawHelp(snapshot);
  drawPulls(snapshot);
  drawLessons(snapshot);
  drawBudgets(snapshot);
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
    const banner = $("banner");
    banner.hidden = false;
    banner.textContent = "Cannot reach the dashboard server. Is the command still running?";
  } finally {
    busy = false;
  }
}

$("filter").addEventListener("change", () => { if (latest) drawPulls(latest); });
poll();
setInterval(poll, 2000);
