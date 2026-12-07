import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import handler from '../api/room.js';
import { advance, choices, publicGame, replyFor, restoreGame, startGame } from '../server/engine.mjs';

const token = () => randomBytes(32).toString('hex');

async function request(body) {
  const response = await handler.fetch(new Request('https://local.test/api/room', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));
  return { status: response.status, view: await response.json() };
}

test('four clients can join concurrently, rejoin and only see their own hand', async () => {
  const keys = Array.from({ length: 5 }, token);
  const created = await request({ op: 'create', token: keys[0], name: '部屋主', mode: 'south', cpu: false });
  assert.equal(created.status, 200);
  const { code } = created.view;
  const post = (id, op, input = {}) => request({ token: keys[id], code, op, ...input });
  assert.equal((await post(0, 'start')).status, 409);
  assert.equal((await post(4, 'sync')).status, 403);
  const guests = await Promise.all([1, 2, 3].map(id => post(id, 'join', { name: `参加者 ${id}` })));
  assert(guests.every(({ status }) => status === 200));
  assert.equal(new Set(guests.map(({ view }) => view.id)).size, 3);
  assert.equal((await post(4, 'join', { name: '追加' })).status, 409);
  assert.equal((await post(1, 'start')).status, 403);
  assert.equal((await post(0, 'start')).status, 200);

  const clients = (await Promise.all([0, 1, 2, 3].map(id => post(id, 'sync')))).map(({ view }) => view);
  const actor = clients.findIndex(view => view.game.options.discard);
  assert(actor >= 0);
  for (const client of clients) {
    assert.equal(client.game.hand.tiles.length, 13);
    assert.equal(client.mode, 'south');
    assert(client.game.seats.every(seat => !Object.hasOwn(seat, 'tiles')));
    assert(!JSON.stringify(client).includes(keys[actor]));
    assert(!Object.hasOwn(client.game, 'wall'));
  }
  assert.equal((await post(3, 'join', { name: '参加者 3' })).view.id, clients[3].id);
  const { options, phase } = clients[actor].game;
  assert.equal((await post(actor, 'act', { phase, kind: 'discard', tile: '--' })).status, 422);
  const move = { phase, kind: 'discard', tile: options.discard.at(-1) };
  const moves = await Promise.all([post(actor, 'act', move), post(actor, 'act', move)]);
  const river = moves.at(-1).view.game.seats[clients[actor].game.wind].river;
  assert.equal(river.length, 1);
});

test('a lobby fills three open seats with CPU players when enabled', async () => {
  const key = token();
  const { view } = await request({ op: 'create', token: key, mode: 'east', cpu: true, name: 'プレイヤー' });
  const started = await request({ op: 'start', token: key, code: view.code });
  assert.equal(started.status, 200);
  assert.equal(started.view.players.filter(player => player.cpu).length, 3);
  assert.equal(started.view.game.remaining, 69);
});

test('sync returns only timing for a known version and the full view after a change', async () => {
  const key = token();
  const { view } = await request({ op: 'create', token: key, mode: 'east', cpu: true, name: 'プレイヤー' });
  const input = { code: view.code, token: key };
  const sync = knownVersion => request({ ...input, op: 'sync', knownVersion });
  const same = await sync(view.version);
  assert.equal(same.status, 200);
  assert.deepEqual(same.view, { unchanged: true, serverTime: same.view.serverTime, deadline: null });
  assert.equal((await request({ ...input, token: token(), op: 'sync', knownVersion: view.version })).status, 403);

  await request({ ...input, op: 'start' });
  const updated = await sync(view.version);
  assert(updated.view.version > view.version);
  assert.equal(updated.view.game.seats.length, 4);
});

test('sanma rooms have three seats and fill only two vacancies with CPU players', async () => {
  const keys = Array.from({ length: 4 }, token);
  const create = (key, cpu) => request({ op: 'create', token: key, mode: 'east', cpu, name: 'プレイヤー', playerCount: 3 });
  const { view: lobby } = await create(keys[0], false);
  const post = (id, op) => request({ token: keys[id], code: lobby.code, op, name: `参加者 ${id}` });
  assert.equal(lobby.players.length, 3);
  assert.equal((await post(0, 'start')).status, 409);
  assert.equal((await post(1, 'join')).status, 200);
  assert.equal((await post(2, 'join')).status, 200);
  assert.equal((await post(3, 'join')).status, 409);
  const { view } = await post(0, 'start');
  assert.equal(view.game.seats.length, 3);
  assert.deepEqual(view.game.scores, [35000, 35000, 35000]);
  assert.equal(view.game.remaining, 54);
  const { view: cpuLobby } = await create(keys[0], true);
  const { view: started } = await request({ op: 'start', token: keys[0], code: cpuLobby.code });
  assert.equal(started.players.filter(player => player.cpu).length, 2);
});

for (const mode of ['east', 'south']) {
  for (const playerCount of [4, 3]) {
    test(`${playerCount}-player ${mode} match finishes with CPU decisions across serialized room updates`, () => {
      const players = Array.from({ length: playerCount }, (_, i) => ({ name: `CPU ${i + 1}`, cpu: true }));
      const room = { game: startGame(players, mode), players, phaseAt: 0, deadline: 0 };
      assert.equal(room.game._rule['場数'], mode === 'east' ? 1 : 2);
      let now = 0;
      for (let i = 0; i < 3300 && room.game._status !== 'jieju'; i++) {
        now += 1000;
        room.game = restoreGame(JSON.parse(JSON.stringify(room.game)));
        assert(advance(room, now));
        const game = publicGame(room.game, 0);
        assert(game.hand.tiles.every(tile => playerCount === 4 || !/^m[0-8]$/.test(tile) || tile === 'm1'));
        assert(game.handNumber <= playerCount);
      }
      const final = publicGame(room.game, 0);
      assert.deepEqual([...final.finish.ranks].sort(), players.map((_, i) => i + 1));
      assert.equal(final.scores.reduce((total, points) => total + points, 0), playerCount === 3 ? 105000 : 100000);
    });
  }
}

test('server action validation distinguishes a riichi discard from a normal discard', () => {
  const game = startGame(Array.from({ length: 4 }, () => ({ name: '試験' })), 'east');
  const room = { game, players: [{}, {}, {}, {}], phaseAt: 0, deadline: 0 };
  advance(room, 1000);
  assert(choices(game, game.model.player_id[game.model.lunban]).discard.length > 0);
  assert.deepEqual(replyFor({ riichi: ['p0_'] }, { kind: 'riichi', tile: 'p0_' }), { dapai: 'p0_*' });
  assert.equal(replyFor({ discard: ['p0_'] }, { kind: 'riichi', tile: 'p0_' }), null);
});
