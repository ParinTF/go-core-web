// Bridge to engine.wasm (web/engine/src/ffi.rs). Used by worker.js and by the node tests.

export const PASS = 81;
const STATE_BYTES = 168;
const ERROR_CAP = 256;

/** The page drops replies to requests older than its latest one (e.g. a search from before New game). */
export const acceptReply = (latestId, reply) => reply.id === latestId;

export async function loadEngine(wasmBytes, modelBytes) {
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const x = instance.exports;
  // Views are rebuilt on every call: memory.grow detaches old ArrayBuffers.
  const bytes = (ptr, n) => new Uint8Array(x.memory.buffer, ptr, n);
  const stateBuf = x.alloc(STATE_BYTES);
  const deadBuf = x.alloc(81);
  const errBuf = x.alloc(ERROR_CAP);
  const lastError = () => new TextDecoder().decode(bytes(errBuf, x.last_error(errBuf, ERROR_CAP)));
  const result = (code) => (code === 0 ? { ok: true, error: null } : { ok: false, error: lastError() });

  const model = new Uint8Array(modelBytes);
  const modelPtr = x.alloc(model.length);
  bytes(modelPtr, model.length).set(model);
  const loaded = x.load_model(modelPtr, model.length);
  x.dealloc(modelPtr, model.length);
  if (loaded !== 0) throw new Error(`model failed to load: ${lastError()}`);

  return {
    newGame: (komi) => x.new_game(komi),
    play: (point) => result(x.play(point)),
    botMove: (playouts, seed) => result(x.bot_move(playouts, BigInt(seed))),
    winProb: () => x.win_prob(),
    state() {
      x.state(stateBuf);
      const s = bytes(stateBuf, STATE_BYTES);
      return {
        board: Array.from(s.subarray(0, 81)),
        toPlay: s[81],
        passes: s[82],
        ply: s[83] | (s[84] << 8),
        lastMove: s[85] === 255 ? null : s[85],
        legal: Array.from(s.subarray(86, 168), (v) => v === 1),
      };
    },
    suggestDead() {
      x.suggest_dead(deadBuf);
      return Array.from(bytes(deadBuf, 81), (v) => v === 1);
    },
    score(dead) {
      bytes(deadBuf, 81).set(dead.map((d) => (d ? 1 : 0)));
      return x.score(deadBuf);
    },
    scoreTerritory(dead) {
      bytes(deadBuf, 81).set(dead.map((d) => (d ? 1 : 0)));
      return x.score_territory(deadBuf);
    },
  };
}
