import { TEXT } from "./i18n.js?v=6b32617be8c9";
import { acceptReply, PASS } from "./engine.js?v=6b32617be8c9";
import { newRecord, addMove, finish as finishRecord, send } from "./record.js?v=6b32617be8c9";
import { COLLECTOR_URL } from "./config.js?v=6b32617be8c9";

const SEED = 42;
const COLS = "ABCDEFGHJ";
const SVG = "http://www.w3.org/2000/svg";
const $ = (id) => document.getElementById(id);

// each language has its own page (built by web/build.py); the page says which one it is
const lang = document.documentElement.lang === "zh-Hans" ? "zh" : document.documentElement.lang;
let worker = null;
let ready = null;      // Promise that settles when the current worker has loaded the engine
let latestId = 0;
let waiting = null;    // {id, resolve, reject} of the one request in flight
let state = null;
let phase = "loading"; // loading | play | thinking | review | over
let human = 1;
let scoring = "area"; // area | territory, fixed at New game like komi
let dead = null;       // boolean[81] during review
let status = "loading";
let detail = "";
let modelInfo = { modelSha256: "", assets: "" }; // from the worker's version.json
let record = null;      // the game being played, sent once when it ends

const t = () => TEXT[lang] || TEXT.en;
const fmt = (template, values) => template.replace(/\{(\w+)\}/g, (_, k) => values[k]);

// --- worker ---------------------------------------------------------------

function startWorker() {
  if (worker) worker.terminate();
  if (waiting) waiting.reject(new Error("restarted"));
  waiting = null;
  worker = new Worker("worker.js?v=6b32617be8c9", { type: "module" });
  ready = new Promise((resolve, reject) => {
    const fail = (err) => { // a crash after load must not leave the page "thinking" forever
      reject(err);
      if (waiting) { const w = waiting; waiting = null; w.reject(err); }
      loadFailed(err);
    };
    worker.onmessage = ({ data }) => {
      if (data.type === "ready") {
        modelInfo = { modelSha256: data.modelSha256, assets: data.assets };
        return resolve();
      }
      if (!("id" in data)) return fail(new Error(data.reason));
      if (!waiting || !acceptReply(latestId, data)) return; // stale reply from an old request
      const w = waiting;
      waiting = null;
      w.resolve(data);
    };
    worker.onerror = (e) => fail(new Error(e.message || "worker failed"));
  });
  worker.postMessage({ type: "init" });
  return ready;
}

function request(msg) {
  const id = ++latestId;
  return new Promise((resolve, reject) => {
    waiting = { id, resolve, reject };
    worker.postMessage({ ...msg, id });
  });
}

// --- game flow ------------------------------------------------------------

async function newGame() {
  human = Number($("color").value);
  dead = null;
  detail = "";
  if (phase === "thinking") { // the only way to stop a search is to drop its worker
    phase = "loading";
    status = "loading";
    render();
    try {
      await startWorker();
    } catch (e) {
      return loadFailed(e);
    }
  }
  const komi = Number($("komi").value);
  scoring = $("scoring").value;
  state = (await request({ type: "new", komi })).state;
  record = newRecord({ ...modelInfo, level: Number($("level").value), komi, human });
  phase = "play";
  status = "yourTurn";
  render();
  if (state.toPlay !== human) await botTurn();
}

async function humanMove(point) {
  if (phase !== "play" || state.toPlay !== human) return;
  phase = "thinking"; // blocks further clicks until the engine answers
  const reply = await request({ type: "play", point });
  if (reply.type === "error") {
    phase = "play";
    detail = reply.reason === "point is occupied" ? t().occupied
      : reply.reason === "positional superko violation" ? t().superko : reply.reason;
    return render();
  }
  state = reply.state;
  addMove(record, point, null);
  detail = "";
  if (state.passes >= 2) return startReview();
  await botTurn();
}

async function botTurn() {
  phase = "thinking";
  status = "thinking";
  render();
  let reply;
  try {
    reply = await request({ type: "bot", playouts: Number($("level").value), seed: SEED });
  } catch {
    return; // New game restarted the worker mid-search
  }
  state = reply.state;
  addMove(record, state.lastMove, reply.winProb);
  const botWin = human === 1 ? 1 - reply.winProb : reply.winProb;
  detail = (state.lastMove === PASS ? t().botPassed + " · " : "") + fmt(t().botWinRate, { p: Math.round(botWin * 100) });
  if (state.passes >= 2) return startReview();
  phase = "play";
  status = "yourTurn";
  render();
}

async function startReview() {
  dead = (await request({ type: "review" })).dead;
  phase = "review";
  status = "review";
  render();
}

function toggleGroup(point) {
  const color = state.board[point];
  if (!color) return;
  const value = !dead[point];
  const stack = [point];
  const seen = new Set(stack);
  while (stack.length) {
    const p = stack.pop();
    dead[p] = value;
    for (const n of neighbors(p)) {
      if (!seen.has(n) && state.board[n] === color) { seen.add(n); stack.push(n); }
    }
  }
  render();
}

async function countScore() {
  const reply = await request({ type: "score", dead });
  finishAndSend("score", reply.blackMinusWhite); // training data stays on area scoring, the bot's rules
  const diff = scoring === "territory" ? reply.territory : reply.blackMinusWhite;
  const winner = diff > 0 ? 1 : diff < 0 ? 2 : 0;
  finish(`${winner ? `${winner === 1 ? "B" : "W"}+${Math.abs(diff)}` : "0"} · ${t()[scoring]}`, winner);
}

function resign() {
  if (phase !== "play") return;
  finishAndSend("resign", null);
  finish(human === 1 ? "W+R" : "B+R", 3 - human);
}

function finishAndSend(end, blackMinusWhite) {
  const r = record;
  record = null; // one send per game, however often Count is clicked
  if (!r || !r.moves.length) return;
  finishRecord(r, end, blackMinusWhite);
  if (COLLECTOR_URL && $("share").checked) send(r, COLLECTOR_URL);
}

function finish(result, winner) {
  phase = "over";
  status = { result, winner };
  render();
}

function loadFailed(e) {
  phase = "loading";
  status = "loadFailed";
  detail = String(e.message || e);
  render();
}

const neighbors = (p) => {
  const r = Math.floor(p / 9), c = p % 9, out = [];
  if (r > 0) out.push(p - 9);
  if (r < 8) out.push(p + 9);
  if (c > 0) out.push(p - 1);
  if (c < 8) out.push(p + 1);
  return out;
};

// --- drawing --------------------------------------------------------------

function el(name, attrs, parent) {
  const node = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  parent.appendChild(node);
  return node;
}

function drawBoard() {
  const svg = $("board");
  svg.replaceChildren();
  for (let i = 1; i <= 9; i++) {
    el("line", { x1: 1, y1: i, x2: 9, y2: i, class: "line" }, svg);
    el("line", { x1: i, y1: 1, x2: i, y2: 9, class: "line" }, svg);
    el("text", { x: i, y: 9.6, class: "label" }, svg).textContent = COLS[i - 1];
    el("text", { x: 0.4, y: i, class: "label" }, svg).textContent = 10 - i;
  }
  for (const [x, y] of [[3, 3], [7, 3], [5, 5], [3, 7], [7, 7]]) el("circle", { cx: x, cy: y, r: 0.08, class: "star" }, svg);
  if (!state) return;
  state.board.forEach((v, p) => {
    const x = (p % 9) + 1, y = Math.floor(p / 9) + 1;
    if (v) {
      const cls = `stone ${v === 1 ? "b" : "w"}${dead && dead[p] ? " dead" : ""}`;
      el("circle", { cx: x, cy: y, r: 0.46, class: cls }, svg);
    }
    if (p === state.lastMove) el("circle", { cx: x, cy: y, r: 0.2, class: "last" }, svg);
    const hit = el("rect", { x: x - 0.5, y: y - 0.5, width: 1, height: 1, class: "hit" }, svg);
    hit.setAttribute("aria-label", `${COLS[p % 9]}${9 - Math.floor(p / 9)}`);
    hit.addEventListener("click", () => (phase === "review" ? toggleGroup(p) : humanMove(p)));
  });
}

function render() {
  document.querySelectorAll("[data-t]").forEach((n) => { n.textContent = t()[n.dataset.t]; });
  document.title = t().pageTitle;
  const busy = phase === "thinking" || phase === "loading";
  $("board").classList.toggle("busy", busy);
  $("pass").disabled = $("resign").disabled = phase !== "play";
  $("count").hidden = phase !== "review";
  $("retry").hidden = status !== "loadFailed" && status !== "unsupported";
  $("new").disabled = phase === "loading";
  if (typeof status === "object") {
    const verdict = status.winner === 0 ? t().draw : status.winner === human ? t().youWin : t().youLose;
    $("status").textContent = `${fmt(t().result, { r: status.result })} · ${verdict}`;
  } else {
    const color = human === 1 ? t().blackShort : t().white;
    $("status").textContent = status === "yourTurn" ? `${t().yourTurn} (${color})` : t()[status];
  }
  $("detail").textContent = detail;
  drawBoard();
}

// --- wiring ---------------------------------------------------------------

$("new").addEventListener("click", newGame);
$("pass").addEventListener("click", () => humanMove(PASS));
$("resign").addEventListener("click", resign);
$("count").addEventListener("click", countScore);
$("retry").addEventListener("click", () => location.reload());
$("shareLabel").hidden = !COLLECTOR_URL;
$("share").checked = localStorage.getItem("shareGames") !== "0";
$("share").addEventListener("change", () => localStorage.setItem("shareGames", $("share").checked ? "1" : "0"));
$("lang").addEventListener("change", () => { location.href = new URL($("lang").value, document.baseURI).href; });

if (typeof WebAssembly !== "object" || typeof Worker !== "function") {
  status = "unsupported";
  render();
} else {
  render();
  startWorker().then(newGame, loadFailed);
}
