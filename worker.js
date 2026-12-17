// Module worker: owns the engine and the game, so bot searches never block the page.
import { loadEngine } from "./engine.js?v=6b32617be8c9";

let engine = null;
let version = null;

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

async function init() {
  const get = async (name) => {
    const r = await fetch(name);
    if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
    return r;
  };
  let wasm, model;
  [wasm, model, version] = await Promise.all([
    get("engine.wasm?v=6b32617be8c9").then((r) => r.arrayBuffer()),
    get("v25.gcnn?v=6b32617be8c9").then((r) => r.arrayBuffer()),
    get("version.json?v=6b32617be8c9").then((r) => r.json()),
  ]);
  const sha = hex(await crypto.subtle.digest("SHA-256", model));
  if (sha !== version.model_sha256) throw new Error("model checksum mismatch");
  engine = await loadEngine(wasm, model);
}

const stateReply = (id) => ({ id, type: "state", state: engine.state(), winProb: engine.winProb() });

function handle(msg) {
  const { id } = msg;
  switch (msg.type) {
    case "new":
      engine.newGame(msg.komi);
      return stateReply(id);
    case "play":
    case "bot": {
      const r = msg.type === "play" ? engine.play(msg.point) : engine.botMove(msg.playouts, msg.seed);
      return r.ok ? stateReply(id) : { id, type: "error", reason: r.error };
    }
    case "review":
      return { id, type: "dead", dead: engine.suggestDead() };
    case "score":
      return { id, type: "score", blackMinusWhite: engine.score(msg.dead), territory: engine.scoreTerritory(msg.dead) };
    default:
      return { id, type: "error", reason: `unknown request ${msg.type}` };
  }
}

self.onmessage = async ({ data }) => {
  if (data.type === "init") {
    try {
      await init();
      self.postMessage({ type: "ready", modelSha256: version.model_sha256, assets: version.assets });
    } catch (e) {
      self.postMessage({ type: "error", reason: String(e.message || e) });
    }
    return;
  }
  try {
    self.postMessage(handle(data));
  } catch (e) { // e.g. a wasm trap: the engine state is unknown, so the page treats this as fatal
    self.postMessage({ type: "error", reason: String(e.message || e) });
  }
};
