import { createHash, randomBytes, randomInt } from 'node:crypto';
import { actionDeadline, advance, choices, publicGame, replyFor, restoreGame, startGame } from './engine.mjs';
import { roomStore } from './store.mjs';

const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const roomCode = () => Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
const validCode = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;
const validToken = /^[a-f0-9]{64}$/;
const hashToken = token => createHash('sha256').update(token).digest('hex');

class RoomError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function newPlayer(name, token) {
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (!cleanName || [...cleanName].length > 16 || /[\p{Cc}\p{Cf}]/u.test(cleanName)) {
    throw new RoomError(400, '名前は1～16文字で入力してください。');
  }
  return { name: cleanName, key: hashToken(token), cpu: false };
}

function roomView(room, id) {
  return {
    code: room.code, mode: room.mode, host: room.host, cpuAllowed: room.cpuAllowed,
    id, version: room.version, serverTime: Date.now(), deadline: room.deadline,
    players: room.players.map(player => player ? { name: player.name, cpu: player.cpu } : null),
    game: room.game ? publicGame(room.game, id) : null,
  };
}

async function createRoom(store, body, token) {
  if (!['east', 'south'].includes(body.mode)) throw new RoomError(400, '対局形式を選択してください。');
  const playerCount = body.playerCount === undefined ? 4 : body.playerCount;
  if (playerCount !== 3 && playerCount !== 4) throw new RoomError(400, '対局人数を選択してください。');
  const player = newPlayer(body.name, token);
  for (let attempt = 0; attempt < 4; attempt++) {
    const room = {
      code: roomCode(), version: 1, mode: body.mode, host: 0, cpuAllowed: body.cpu === true,
      players: [player, ...Array(playerCount - 1).fill(null)], game: null, deadline: null, phaseAt: null,
    };
    if (await store.write(room.code, room)) return roomView(room, 0);
  }
  throw new RoomError(503, '卓を作成できませんでした。もう一度お試しください。');
}

function mutate(room, body, key, receivedAt, now) {
  let changed = false;
  let actionStatus;
  let id = room.players.findIndex(player => player?.key === key);
  if (body.op === 'join' && id < 0) {
    if (room.game) throw new RoomError(409, 'この卓は対局中です。');
    id = room.players.indexOf(null);
    if (id < 0) throw new RoomError(409, 'この卓は満席です。');
    room.players[id] = newPlayer(body.name, body.token);
    changed = true;
  }
  if (id < 0) throw new RoomError(403, 'この卓に入室してください。');
  if (body.op === 'leave') {
    if (room.game) return { id, changed: false, left: true };
    room.players[id] = null;
    if (room.host === id) room.host = room.players.findIndex(Boolean);
    if (room.host < 0) room.closed = true;
    return { id, changed: true, left: true };
  }
  if (body.op === 'start') {
    if (room.host !== id) throw new RoomError(403, '部屋主だけが対局を開始できます。');
    if (room.game) return { id, changed };
    if (!room.cpuAllowed && room.players.some(player => !player)) throw new RoomError(409, `${room.players.length}人揃うと対局できます。`);
    room.players = room.players.map((player, index) => player || { name: `CPU ${index + 1}`, cpu: true });
    room.game = startGame(room.players, room.mode);
    room.phaseAt = now;
    room.deadline = now;
    changed = true;
  }
  if (room.game) {
    const game = restoreGame(room.game);
    if (body.op === 'act') {
      if (game.phase !== body.phase) actionStatus = 'stale';
      else if (game._reply[id]) actionStatus = 'already-answered';
      else if (receivedAt >= actionDeadline(room)) actionStatus = 'expired';
      else {
        const reply = replyFor(choices(game, id), body);
        if (!reply) throw new RoomError(422, 'その操作は現在選べません。');
        game.reply(id, reply);
        changed = true;
        actionStatus = 'accepted';
      }
    }
    changed = advance(room, now) || changed;
  } else if (body.op === 'act') throw new RoomError(409, '対局開始をお待ちください。');
  return { id, changed, actionStatus };
}

export async function dispatch(body, store = roomStore()) {
  const receivedAt = Date.now();
  if (!body || !['create', 'join', 'sync', 'start', 'act', 'leave'].includes(body.op) || typeof body.token !== 'string' || !validToken.test(body.token)) {
    throw new RoomError(400, 'リクエストを確認してください。');
  }
  if (body.op === 'create') return createRoom(store, body, body.token);
  if (typeof body.code !== 'string' || !validCode.test(body.code)) throw new RoomError(400, '卓コードを確認してください。');
  const key = hashToken(body.token);
  for (let attempt = 0; attempt < 7; attempt++) {
    const snapshot = await store.read(body.code);
    if (!snapshot || snapshot.data.closed) throw new RoomError(404, '卓が見つかりません。招待リンクを確認してください。');
    const room = snapshot.data;
    const { id, changed, left, actionStatus } = mutate(room, body, key, receivedAt, Date.now());
    if (changed) {
      room.version++;
      if (!await store.write(body.code, room, snapshot.etag)) continue;
    }
    if (left) return { left: true };
    if (body.op === 'sync' && body.knownVersion === room.version) {
      return { unchanged: true, serverTime: Date.now(), deadline: room.deadline };
    }
    const view = roomView(room, id);
    return actionStatus ? { ...view, actionStatus } : view;
  }
  throw new RoomError(503, '卓を更新しています。少し待ってからお試しください。');
}
