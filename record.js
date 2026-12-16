// One finished game as the collector stores it (schema 1, see the GC-35 spec). No personal data.

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export function newRecord({ modelSha256, assets, level, komi, human }) {
  return {
    schema: 1,
    game_id: hex(crypto.getRandomValues(new Uint8Array(16))),
    model_sha256: modelSha256,
    assets,
    level,
    komi,
    human,
    moves: [],
    bot_black_win: [], // the bot's Black win chance after each of its moves; null on the player's moves
    end: null,
    black_minus_white: null,
    client_time: new Date().toISOString(),
  };
}

export function addMove(record, point, botBlackWin) {
  record.moves.push(point);
  record.bot_black_win.push(botBlackWin === null ? null : Math.round(botBlackWin * 1e4) / 1e4);
}

export function finish(record, end, blackMinusWhite) {
  record.end = end;
  record.black_minus_white = blackMinusWhite;
}

/** Fire and forget: a lost game record must never disturb play. */
export async function send(record, url) {
  if (!url) return;
  try {
    // text/plain + no-cors: no preflight, which Apps Script cannot answer; the reply is unreadable anyway
    await fetch(url, { method: "POST", mode: "no-cors", headers: { "Content-Type": "text/plain" }, body: JSON.stringify(record) });
  } catch {
    // offline, blocked or quota: drop it
  }
}
