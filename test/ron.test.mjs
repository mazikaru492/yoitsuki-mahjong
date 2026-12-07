import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import Majiang from '../vendor/majiang-core/lib/index.js';
import { actionDeadline, advance, choices, handTiles, publicGame, replyFor, startGame } from '../server/engine.mjs';
import { dispatch } from '../server/rooms.mjs';

const code = 'RNX23456';
const tokens = Array.from({ length: 4 }, (_, i) => String(i + 1).repeat(64));
const ordinaryHand = 'm147p147s147z2347';
const whiteWait = 'm234p345s456z5551';
const greenWait = 'm345p456s678z6661';
const twoSidedWait = 'm23p234s456z55511';
const baseTime = 1000;

function fixture(layout, { draw = 'z1', next = [], last = false, actor = 0, playerCount = 4 } = {}) {
  const players = tokens.slice(0, playerCount).map((token, id) => ({
    name: `Player ${id}`, key: createHash('sha256').update(token).digest('hex'), cpu: false,
  }));
  const game = startGame(players, 'south');
  game.kaiju(0);
  game.qipai();
  const shan = game.model.shan;
  const pool = new Majiang.Shan(game._rule)._pai.sort();
  function remove(tile) {
    const index = pool.indexOf(tile);
    assert.notEqual(index, -1, `Fixture requires too many ${tile} tiles`);
    pool.splice(index, 1);
  }
  const hands = Array.from({ length: playerCount }, (_, wind) => {
    const source = layout[wind] ?? (wind === actor ? (playerCount === 3 ? 'm19p147s147z12367' : ordinaryHand) : null);
    if (!source) return null;
    const hand = Majiang.Shoupai.fromString(source);
    if (wind === actor) hand.zimo(draw);
    const view = handTiles(hand);
    for (const tile of view.tiles) remove(tile);
    if (view.drawn) remove(view.drawn);
    for (const [suit, ...digits] of view.melds) {
      for (const digit of digits.filter(value => /\d/.test(value))) remove(suit + digit);
    }
    return hand;
  });
  next.forEach(remove);
  // Fill unspecified seats from the remaining physical tiles without relying on a random shuffle.
  let sample = 0;
  for (let wind = 0; wind < playerCount; wind++) {
    if (hands[wind]) continue;
    const tiles = Array.from({ length: 13 }, () => pool.splice((sample += 19) % pool.length, 1)[0]);
    hands[wind] = new Majiang.Shoupai(tiles);
  }
  shan._pai = [...pool.slice(0, last ? 14 : undefined), ...next.slice().reverse()];
  shan._baopai = [shan._pai[4]];
  shan._fubaopai = [shan._pai[9]];
  game.model.shoupai = hands;
  game.model.lunban = actor;
  game._diyizimo = false;
  game.call_players('zimo');
  return { code, version: 1, game, players, host: 0, mode: 'south', phaseAt: baseTime, deadline: baseTime + 45000 };
}

function act(room, id, kind, tile) {
  const reply = replyFor(choices(room.game, id), { kind, tile });
  assert.ok(reply, `Expected ${kind} ${tile ?? ''} for player ${id}`);
  room.game.reply(id, reply);
  advance(room, baseTime);
}

function passOthers(room, keep = []) {
  const phase = room.game.phase;
  for (const id of room.players.keys()) {
    if (room.game.phase !== phase) break;
    if (!keep.includes(id) && choices(room.game, id).pass) act(room, id, 'pass');
  }
}

function finishResult(room) {
  const phase = room.game.phase;
  for (const id of room.players.keys()) {
    if (room.game.phase !== phase) break;
    if (choices(room.game, id).next) act(room, id, 'next');
  }
}

function storeFor(room) {
  let state = JSON.stringify(room);
  let revision = 1;
  return {
    async read() { return { data: JSON.parse(state), etag: revision }; },
    async write(_key, data, etag) {
      if (etag !== revision) return false;
      state = JSON.stringify(data);
      revision++;
      return true;
    },
  };
}

const request = (store, id, op, options) => dispatch({ token: tokens[id], code, op, ...options }, store);

test('sanma exposes north extraction and draws a replacement without discarding or revealing kan dora', () => {
  const room = fixture({ 1: 'p123456s123789z1', 2: 'p234789s234678z2' }, { playerCount: 3, draw: 'z4', next: ['s9'] });
  const wall = room.game.model.shan;
  const remaining = wall.paishu;
  const indicators = wall.baopai;
  const before = publicGame(room.game, 0);
  assert.equal(before.options.north, true);
  act(room, 0, 'north');
  passOthers(room);
  const after = publicGame(room.game, 0);
  assert.equal(after.status, 'babeizimo');
  assert.equal(after.current, 0);
  assert.equal(after.hand.drawn, 's9');
  assert.equal(after.seats[0].north, 1);
  assert.deepEqual(after.seats[0].river, []);
  assert.deepEqual(after.dora, indicators);
  assert.equal(after.remaining, remaining - 1);
});

test('sanma lets both opponents ron an exposed north and settles without counting it as extracted', () => {
  const room = fixture({ 1: 'p123456s123789z4', 2: 'p234789s234678z4' }, { playerCount: 3, draw: 'z4' });
  act(room, 0, 'north');
  assert.equal(room.game._status, 'babei');
  assert.deepEqual(publicGame(room.game, 1).options, { ron: true, pass: true });
  assert.deepEqual(publicGame(room.game, 2).options, { ron: true, pass: true });
  act(room, 2, 'ron');
  act(room, 1, 'ron');
  const first = publicGame(room.game, 1);
  assert.equal(first.result.l, 1);
  assert.equal(first.result.baojia, 0);
  assert.equal(first.seats[0].north, 0);
  assert(first.result.hupai.some(yaku => yaku.name === '槍北'));
  finishResult(room);
  const second = publicGame(room.game, 2);
  assert.equal(second.result.l, 2);
  assert.equal(second.scores.length, 3);
  assert.equal(second.result.scoresAfter.reduce((sum, score) => sum + score, 0), 105000);
});

test('sanma keeps pon across the west-to-east turn boundary, with no chi or north extraction after pon', () => {
  const room = fixture({ 0: 'm19p4556s147z1234', 1: 'p346789s234678z2' }, { playerCount: 3, actor: 2, draw: 'p5' });
  act(room, 2, 'discard', 'p5_');
  const call = choices(room.game, 0);
  assert.equal(call.chi, undefined);
  assert.ok(call.pon?.length);
  act(room, 0, 'pon', call.pon[0]);
  passOthers(room);
  const view = publicGame(room.game, 0);
  assert.equal(view.status, 'fulou');
  assert.equal(view.current, 0);
  assert.equal(view.hand.melds.length, 1);
  assert.equal(view.options.north, undefined);
});

test('sanma scores tsumo loss, honba and extracted north including indicator bonuses', () => {
  const game = startGame(Array.from({ length: 3 }, () => ({ name: '試験' })), 'east');
  const { hule, hule_param } = Majiang.Util;
  const hand = Majiang.Shoupai.fromString('m1199p1122s3344z11');
  const params = { rule: game._rule, lizhi: 1, changbang: 1, lizhibang: 1 };
  const child = hule(hand, null, hule_param({ ...params, menfeng: 1 }));
  const parent = hule(hand, null, hule_param({ ...params, menfeng: 0 }));
  assert.deepEqual(child.fenpei, [-3300, 6000, -1700]);
  assert.deepEqual(parent.fenpei, [7600, -3300, -3300]);
  const north = hule(hand, null, hule_param({ ...params, menfeng: 1, baopai: ['z3', 'm1'], beipai: 1 }));
  assert.deepEqual(north.hupai.filter(yaku => ['ドラ', '抜きドラ'].includes(yaku.name)), [
    { name: 'ドラ', fanshu: 3 }, { name: '抜きドラ', fanshu: 1 },
  ]);
  const ron = hule(hand.clone().dapai('z1_'), 'z1=', hule_param({ ...params, menfeng: 2 }));
  assert.deepEqual(ron.fenpei, [-(ron.defen + 200), 0, ron.defen + 1200]);
});

test('discard → sync → ron → settlement works through dispatch and never exposes an opponent hand', async (t) => {
  t.mock.method(Date, 'now', () => baseTime);
  const room = fixture({ 1: whiteWait });
  const store = storeFor(room);
  const discard = await request(store, 0, 'act', { phase: room.game.phase, kind: 'discard', tile: 'z1_' });
  assert.equal(discard.actionStatus, 'accepted');
  assert.equal(discard.game.options.ron, undefined);
  const south = await request(store, 1, 'sync');
  assert.equal(south.game.options.ron, true);
  assert.equal(south.game.ronBlock, null);
  assert.ok(south.game.seats.every(seat => !Object.hasOwn(seat, 'hand')));
  const ron = await request(store, 1, 'act', { phase: south.game.phase, kind: 'ron' });
  assert.equal(ron.actionStatus, 'accepted');
  assert.equal(ron.game.result.l, 1);
  assert.equal(ron.game.result.baojia, 0);
  assert.ok(ron.game.result.hupai.some(yaku => yaku.name.includes('白')));
  assert.equal(ron.game.result.scoresAfter[1], 25000 + ron.game.result.defen);
  assert.equal(ron.game.result.scoresAfter[0], 25000 - ron.game.result.defen);
});

test('concurrent ron requests survive a competing write and both add their points once', async (t) => {
  t.mock.method(Date, 'now', () => baseTime);
  const room = fixture({ 1: whiteWait, 2: greenWait });
  act(room, 0, 'discard', 'z1_');
  passOthers(room, [1, 2]);
  const phase = room.game.phase;
  const store = storeFor(room);
  const replies = await Promise.all([1, 2].map(id => request(store, id, 'act', { phase, kind: 'ron' })));
  assert.deepEqual(replies.map(response => response.actionStatus), ['accepted', 'accepted']);
  const first = await request(store, 3, 'sync');
  assert.equal(first.game.result.l, 1);
  const duplicate = await request(store, 2, 'act', { phase, kind: 'ron' });
  assert.equal(duplicate.actionStatus, 'stale');
  for (const id of [0, 1, 2, 3]) await request(store, id, 'act', { phase: first.game.phase, kind: 'next' });
  const second = await request(store, 3, 'sync');
  assert.equal(second.game.result.l, 2);
  const firstPoints = first.game.result.defen;
  const secondPoints = second.game.result.defen;
  assert.deepEqual(second.game.result.scoresAfter, [25000 - firstPoints - secondPoints, 25000 + firstPoints, 25000 + secondPoints, 25000]);
  for (const id of [0, 1, 2, 3]) await request(store, id, 'act', { phase: second.game.phase, kind: 'next' });
  const next = await request(store, 3, 'sync');
  assert.deepEqual(next.game.scores, second.game.result.scoresAfter);
});

test('a CPU ron keeps the reaction open for a human who can also win', () => {
  const room = fixture({ 1: whiteWait, 2: greenWait });
  room.players[2].cpu = true;
  const { game } = room;
  act(room, 0, 'discard', 'z1_');
  passOthers(room, [1, 2]);
  advance(room, baseTime + 1000);
  assert.equal(game._status, 'dapai');
  assert.equal(choices(game, 1).ron, true);
  act(room, 1, 'ron');
  assert.equal(publicGame(game, 1).result.l, 1);
  finishResult(room);
  assert.equal(publicGame(game, 2).result.l, 2);
});

test('an earlier discarded wait blocks ron on the other wait but still permits tsumo', () => {
  const room = fixture({ 1: twoSidedWait }, { draw: 'm4', next: ['m4'] });
  const { game } = room;
  game.model.he[1].dapai('m1');
  game._neng_rong[1] = false;
  act(room, 0, 'discard', 'm4_');
  passOthers(room);
  assert.equal(publicGame(game, 1).ronBlock, 'own-discard');
  assert.equal(choices(game, 1).ron, undefined);
  assert.equal(choices(game, 1).tsumo, true);
  act(room, 1, 'tsumo');
  assert.equal(publicGame(game, 1).result.baojia, null);
});

for (const riichi of [false, true]) {
  test(`a passed ron ${riichi ? 'remains blocked under riichi' : 'is blocked until the next own turn'}`, () => {
    const room = fixture({ 2: twoSidedWait + (riichi ? '*' : '') }, { draw: 'm4', next: ['m4', 's9', 'm1'] });
    const { game } = room;
    if (riichi) game._lizhi[2] = 1;
    act(room, 0, 'discard', 'm4_');
    assert.equal(choices(game, 2).ron, true);
    act(room, 2, 'pass');
    passOthers(room);
    act(room, 1, 'discard', 'm4_');
    passOthers(room);
    assert.equal(publicGame(game, 2).ronBlock, riichi ? 'riichi-pass' : 'temporary');
    act(room, 2, 'discard', 's9_');
    passOthers(room);
    act(room, 3, 'discard', 'm1_');
    assert.equal(choices(game, 2).ron === true, !riichi);
    assert.equal(publicGame(game, 2).ronBlock, riichi ? 'riichi-pass' : null);
  });
}

test('dora alone does not allow ron and only the affected player sees the reason', () => {
  const room = fixture({ 1: 'm123p456s789z1,z333+' });
  const { game } = room;
  game.model.shan._baopai = ['z2'];
  act(room, 0, 'discard', 'z1_');
  passOthers(room);
  assert.equal(choices(game, 1).ron, undefined);
  assert.equal(publicGame(game, 1).ronBlock, 'no-yaku');
  assert.equal(publicGame(game, 0).ronBlock, null);
});

test('open tanyao permits ron on a red five', () => {
  const room = fixture({ 1: 'm234p456s678p5,s222+' }, { draw: 'p0' });
  const { game } = room;
  act(room, 0, 'discard', 'p0_');
  act(room, 1, 'ron');
  passOthers(room);
  assert.ok(publicGame(game, 1).result.hupai.some(yaku => yaku.name === '断幺九'));
  assert.equal(publicGame(game, 1).result.baojia, 0);
});

test('ron overrides a pon on the same discard', () => {
  const room = fixture({ 1: 'm147p147s147z1123', 2: whiteWait });
  const { game } = room;
  act(room, 0, 'discard', 'z1_');
  act(room, 1, 'pon', choices(game, 1).pon[0]);
  act(room, 2, 'ron');
  passOthers(room);
  assert.equal(publicGame(game, 2).result.l, 2);
  assert.equal(game.model.shoupai[1]._fulou.length, 0);
});

test('a riichi declaration deposits 1000 points and its wait can win without a second yaku', () => {
  const room = fixture({ 0: 'm123p456s789z2333' }, { draw: 'z7', next: ['z2'] });
  const { game } = room;
  act(room, 0, 'riichi', 'z7_');
  passOthers(room);
  assert.equal(game.model.defen[0], 24000);
  assert.equal(game.model.lizhibang, 1);
  act(room, 1, 'discard', 'z2_');
  act(room, 0, 'ron');
  passOthers(room);
  const result = publicGame(game, 0).result;
  assert.ok(result.hupai.some(yaku => yaku.name === '立直'));
  assert.equal(result.scoresAfter[0], 25000 + result.defen);
});

test('the final discard can grant houtei as the only yaku', () => {
  const room = fixture({ 1: 'm123p456s789z1,z333+' }, { last: true });
  const { game } = room;
  act(room, 0, 'discard', 'z1_');
  act(room, 1, 'ron');
  passOthers(room);
  assert.ok(publicGame(game, 1).result.hupai.some(yaku => yaku.name === '河底撈魚'));
});

test('added kan allows chankan and three simultaneous claims use the triple-ron draw rule', () => {
  const hands = { 0: 'p147s147z1234,m444+', 1: 'm23p123s123z11222', 2: 'm56p456s456z44333', 3: 'm35p789s789z55666' };
  for (const winners of [[1], [1, 2, 3]]) {
    const room = fixture(hands, { draw: 'm4' });
    const { game } = room;
    act(room, 0, 'kan', 'm444+4');
    assert.equal(game._status, 'gang');
    for (const id of winners) act(room, id, 'ron');
    passOthers(room);
    const result = publicGame(game, 1).result;
    if (winners.length === 1) assert.ok(result.hupai.some(yaku => yaku.name === '槍槓'));
    else {
      assert.equal(result.name, '三家和');
      assert.deepEqual(result.fenpei, [0, 0, 0, 0]);
    }
  }
});

test('a concealed kan moves to the replacement draw and turns over a kan dora', () => {
  const room = fixture({ 0: 'm111p147s147z2347' }, { draw: 'm1' });
  const { game } = room;
  act(room, 0, 'kan', 'm1111');
  assert.equal(game._status, 'gangzimo');
  assert.equal(game.model.shan.baopai.length, 2);
  assert.equal(choices(game, 0).discard.length > 0, true);
});

test('an open kan on a discard advances to a replacement draw for the caller', () => {
  const room = fixture({ 1: 'm147p147s147z1113' });
  const { game } = room;
  act(room, 0, 'discard', 'z1_');
  act(room, 1, 'kan', choices(game, 1).kan[0]);
  passOthers(room);
  assert.equal(game._status, 'gangzimo');
  assert.equal(game.model.lunban, 1);
  assert.equal(game.model.shoupai[1]._fulou.length, 1);
  assert.ok(choices(game, 1).discard.length > 0);
});

test('a final discard with no win scores exhaustive draw and proceeds to the next hand', () => {
  const room = fixture({ 1: whiteWait }, { draw: 'p4', last: true });
  const { game } = room;
  for (const river of game.model.he) river.dapai('s5');
  act(room, 0, 'discard', 'p4_');
  passOthers(room);
  const result = publicGame(game, 1).result;
  assert.equal(result.name, '荒牌平局');
  assert.deepEqual(result.fenpei, [-1000, 3000, -1000, -1000]);
  finishResult(room);
  assert.equal(game.model.jushu, 1);
  assert.deepEqual(game.model.defen, [24000, 28000, 24000, 24000]);
});

test('a nondealer ron in south four closes the match and computes final ranks', () => {
  const room = fixture({ 1: whiteWait });
  const { game } = room;
  game.model.zhuangfeng = 1;
  game.model.jushu = 3;
  game.model.player_id = [3, 0, 1, 2];
  game.model.defen = [29900, 24000, 23100, 23000];
  act(room, 3, 'discard', 'z1_');
  act(room, 0, 'ron');
  passOthers(room);
  finishResult(room);
  const final = publicGame(game, 0);
  assert.equal(final.status, 'jieju');
  assert.equal(final.finish.ranks[0], 1);
  assert.equal(final.scores.reduce((sum, score) => sum + score), 100000);
});

test('a ron received during the network grace is accepted even when the storage read finishes later', async (t) => {
  const room = fixture({ 1: whiteWait });
  act(room, 0, 'discard', 'z1_');
  passOthers(room, [1]);
  const store = storeFor(room);
  let now = room.deadline + 500;
  t.mock.method(Date, 'now', () => now);
  const read = store.read;
  store.read = async () => { now = actionDeadline(room) + 10; return read(); };
  const response = await request(store, 1, 'act', { phase: room.game.phase, kind: 'ron' });
  assert.equal(response.actionStatus, 'accepted');
  assert.equal(response.game.result.l, 1);
});

test('a ron received after the deadline returns expired and does not settle a win', async (t) => {
  const room = fixture({ 1: whiteWait });
  act(room, 0, 'discard', 'z1_');
  passOthers(room, [1]);
  t.mock.method(Date, 'now', () => actionDeadline(room));
  const response = await request(storeFor(room), 1, 'act', { phase: room.game.phase, kind: 'ron' });
  assert.equal(response.actionStatus, 'expired');
  assert.equal(response.game.result, null);
  assert.equal(response.game.options.ron, undefined);
});
