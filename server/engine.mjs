import { randomInt } from 'node:crypto';
import Majiang from '../vendor/majiang-core/lib/index.js';

const { Game, Shan, Shoupai, He, Util, rule } = Majiang;
const active = new Set(['zimo', 'gangzimo', 'babeizimo', 'fulou']);
const results = new Set(['hule', 'pingju']);
const reactions = new Set(['dapai', 'gang', 'babei']);
const reactionGrace = 1500;

class RoomGame extends Game {
  call_players(status) {
    this._status = status;
    this._reply = Array(this.seat_count).fill(null);
    this.phase = (this.phase || 0) + 1;
  }

  notify_players() {}

  qipai() {
    this._ronBlocks = [];
    const wall = new Shan(this._rule);
    const tiles = wall._pai;
    for (let i = tiles.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
    }
    wall._baopai = [tiles[4]];
    wall._fubaopai = this._rule['裏ドラあり'] ? [tiles[9]] : null;
    super.qipai(wall);
  }

  reply_dapai() {
    this._ronBlocks = this.model.player_id.map((_, wind) => ronBlock(this, wind));
    super.reply_dapai();
  }

  reply_gang() {
    const winds = this.model.player_id.map((_, wind) => wind);
    this._ronBlocks = winds.map(wind => ronBlock(this, wind));
    if (this.seat_count === 4 && !concealedKan(this) && this._rule['最大同時和了数'] === 2) {
      const winners = winds.filter(wind => wind !== this.model.lunban
        && this.get_reply(wind).hule && this.allow_hule(wind));
      if (winners.length === 3) {
        const hands = this.model.shoupai.map((hand, wind) => winners.includes(wind) ? hand.toString() : '');
        return this.pingju('三家和', hands);
      }
    }
    super.reply_gang();
  }
}

function concealedKan(game) {
  return game._status === 'gang' && /^[mpsz]\d{4}$/.test(game._gang);
}

function ronBlock(game, wind) {
  const { lunban, shoupai, he } = game.model;
  if (!reactions.has(game._status) || wind === lunban || concealedKan(game)) return null;
  const hand = shoupai[wind];
  const tile = game._status === 'babei' ? 'z4'
    : game._status === 'gang' ? game._gang[0] + game._gang.at(-1) : game._dapai.slice(0, 2);
  if (Util.xiangting(hand.clone().zimo(tile)) !== -1 || game.allow_hule(wind)) return null;
  if (Util.tingpai(hand).some(wait => he[wind].find(wait))) return 'own-discard';
  if (!game._neng_rong[wind]) return hand.lizhi ? 'riichi-pass' : 'temporary';
  return 'no-yaku';
}

export function restoreGame(state) {
  Object.setPrototypeOf(state, RoomGame.prototype);
  if (state.model.shan) Object.setPrototypeOf(state.model.shan, Shan.prototype);
  for (const hand of state.model.shoupai) Object.setPrototypeOf(hand, Shoupai.prototype);
  for (const river of state.model.he) Object.setPrototypeOf(river, He.prototype);
  return state;
}

export function startGame(players, mode) {
  const settings = players.length === 3
    ? { '対局人数': 3, '配給原点': 35000, '返し点': 40000, '順位点': ['20.0', '0.0', '-20.0'], '赤牌': { m: 0, p: 1, s: 1 } }
    : {};
  const game = new RoomGame([], undefined, rule({ ...settings, '場数': mode === 'east' ? 1 : 2 }), '宵月麻雀');
  game._sync = true;
  game.model.player = players.map(player => player.name);
  game.kaiju(randomInt(players.length));
  return game;
}

export function choices(game, id) {
  const status = game._status;
  const { lunban, player_id } = game.model;
  if (game._reply[id]) return {};
  if (results.has(status)) return { next: true };
  if (active.has(status) && id === player_id[lunban]) {
    if (status === 'fulou' && game._gang) return {};
    const options = { discard: game.get_dapai() };
    if (status === 'fulou') return options;
    if (game.allow_hule()) options.tsumo = true;
    if (game.allow_pingju()) options.abort = true;
    const riichi = game.allow_lizhi();
    if (riichi?.length) options.riichi = riichi;
    const kan = game.get_gang_mianzi();
    if (kan.length) options.kan = kan;
    if (game.allow_babei()) options.north = true;
    return options;
  }
  if (!reactions.has(status) || id === player_id[lunban] || concealedKan(game)) return {};
  const wind = player_id.indexOf(id);
  const calls = {};
  if (game.allow_hule(wind)) calls.ron = true;
  if (status === 'dapai') {
    for (const [kind, values] of [
      ['chi', game.seat_count === 4 && wind === (lunban + 1) % 4 ? game.get_chi_mianzi(wind) : []],
      ['pon', game.get_peng_mianzi(wind)], ['kan', game.get_gang_mianzi(wind)],
    ]) {
      if (values.length) calls[kind] = values;
    }
  }
  if (Object.keys(calls).length) calls.pass = true;
  return calls;
}

export function replyFor(options, { kind, tile }) {
  const allowed = options[kind];
  if (allowed !== true && (!Array.isArray(allowed) || !allowed.includes(tile))) return null;
  switch (kind) {
    case 'discard': return { dapai: tile };
    case 'riichi': return { dapai: tile + '*' };
    case 'tsumo':
    case 'ron': return { hule: '-' };
    case 'kan': return options.discard ? { gang: tile } : { fulou: tile };
    case 'chi':
    case 'pon': return { fulou: tile };
    case 'abort': return { daopai: '-' };
    case 'north': return { babei: true };
    case 'pass':
    case 'next': return {};
    default: return null;
  }
}

function cpuReply(game, id, options) {
  if (options.ron || options.tsumo) return { hule: '-' };
  if (options.abort) return { daopai: '-' };
  if (options.north) return { babei: true };
  const hand = game.model.shoupai[game.model.player_id.indexOf(id)];
  if (options.discard) {
    if (options.kan?.some(meld => !/[+=-]/.test(meld))) {
      return { gang: options.kan.find(meld => !/[+=-]/.test(meld)) };
    }
    let best = options.discard.at(-1);
    let bestValue = -Infinity;
    for (const tile of options.riichi || options.discard) {
      const remaining = hand.clone().dapai(tile);
      const waits = Util.tingpai(remaining) || [];
      const copies = waits.reduce((total, wait) => {
        const riverCopies = game.model.he.flatMap(river => river._pai)
          .filter(p => normalize(p) === wait && !/[+=-]$/.test(p)).length;
        return total + Math.max(0, 4 - riverCopies - remaining._bingpai[wait[0]][+wait[1]]);
      }, 0);
      const value = -Util.xiangting(remaining) * 100 + copies - (tile[1] === '0' ? 3 : 0);
      if (value >= bestValue) {
        best = tile;
        bestValue = value;
      }
    }
    return { dapai: best + (options.riichi ? '*' : '') };
  }
  if (options.pon) {
    const wind = game.model.player_id.indexOf(id);
    const valueHonor = meld => meld[0] === 'z' && (
      +meld[1] >= 5 || +meld[1] === wind + 1 || +meld[1] === game.model.zhuangfeng + 1
    );
    const meld = options.pon.find(valueHonor);
    if (meld) return { fulou: meld };
  }
  return {};
}

function normalize(tile) {
  return tile[0] + (tile[1] === '0' ? '5' : tile[1]);
}

export function actionDeadline(room) {
  return room.deadline + (reactions.has(room.game._status) ? reactionGrace : 0);
}

export function advance(room, now) {
  const game = room.game;
  let dirty = false;
  while (game._status !== 'jieju') {
    const status = game._status;
    for (let id = 0; id < room.players.length; id++) {
      if (game._reply[id]) continue;
      const options = choices(game, id);
      if (!Object.keys(options).length || options.next && room.players[id].cpu) {
        game.reply(id, {});
      } else if (room.players[id].cpu && now >= room.phaseAt + 620) {
        game.reply(id, cpuReply(game, id, options));
      } else if (now >= actionDeadline(room)) {
        const tile = options.discard?.at(-1);
        game.reply(id, tile ? { dapai: tile } : {});
      } else continue;
      dirty = true;
    }
    if (game._reply.some(reply => !reply)) break;
    game.next();
    room.phaseAt = now;
    room.deadline = now + (results.has(game._status) ? 35000 : active.has(game._status) ? 45000 : 12000);
    dirty = true;
  }
  return dirty;
}

export function handTiles(hand) {
  const drawn = hand._zimo?.length === 2 ? hand._zimo : null;
  const tiles = [];
  for (const suit of ['m', 'p', 's', 'z']) {
    const counts = hand._bingpai[suit];
    for (let number = 1; number < counts.length; number++) {
      const red = suit !== 'z' && number === 5 ? counts[0] : 0;
      if (red) tiles.push(...Array(red).fill(suit + '0'));
      tiles.push(...Array(counts[number] - red).fill(suit + number));
    }
  }
  if (drawn) tiles.splice(tiles.lastIndexOf(drawn), 1);
  return { tiles, drawn, melds: [...hand._fulou] };
}

export function publicGame(game, id) {
  const { defen, shan, player_id, lunban, zhuangfeng, jushu, changbang, lizhibang, shoupai, he } = game.model;
  const wind = player_id.indexOf(id);
  const lastHand = game._paipu.log.at(-1);
  const last = lastHand?.findLast(event => event.dapai)?.dapai;
  const lastCall = lastHand?.at(-1);
  const status = game._status;
  const result = results.has(status) ? lastHand.at(-1)[status] : null;
  return {
    wind, phase: game.phase, status, current: player_id[lunban], round: zhuangfeng,
    handNumber: jushu + 1, honba: changbang, sticks: lizhibang,
    scores: defen, remaining: shan.paishu, dora: shan.baopai, last,
    call: lastCall?.fulou || lastCall?.gang || lastCall?.babei || null,
    hand: handTiles(shoupai[wind]), options: choices(game, id),
    ronBlock: reactions.has(status) ? ronBlock(game, wind) : active.has(status) ? game._ronBlocks?.[wind] ?? null : null,
    seats: player_id.map((id, l) => ({
      wind: l, id, river: [...he[l]._pai], riichi: Boolean(game._lizhi[l]),
      ...(game._beipai ? { north: game._beipai[l] } : {}),
      melds: shoupai[l]._fulou.map(meld => (/^[mpsz]\d{4}$/.test(meld) && l !== wind ? meld[0] + meld.slice(2, 4).padStart(3, '_').padEnd(4, '_') : meld)),
      count: handTiles(shoupai[l]).tiles.length + Number(shoupai[l]._zimo?.length === 2),
    })),
    result: result && {
      ...result, scoresAfter: defen.map((points, player) => points + result.fenpei[player_id.indexOf(player)]),
    },
    finish: status === 'jieju' ? { ranks: game._paipu.rank, points: game._paipu.point } : null,
  };
}
