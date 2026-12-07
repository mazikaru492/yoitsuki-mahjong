import { doraFromIndicators, face, handFromString, isDora, meld, tile, tileName } from './tiles.js';

const root = document.querySelector('#app');
const notice = document.querySelector('#notice');
const announcement = document.querySelector('#announcement');
const help = document.querySelector('#help');
const leave = document.querySelector('#leave');
const fullscreenHelp = document.querySelector('#fullscreen-help');
const fullscreenButton = document.querySelector('[data-action="fullscreen"]');
const fullscreenMode = matchMedia('(display-mode: fullscreen)');
const standaloneMode = matchMedia('(display-mode: standalone)');
const touchMode = matchMedia('(any-pointer: coarse)');
const tableDetail = document.querySelector('#table-detail');
const tableDetailBody = tableDetail.querySelector('.table-detail-body');
const winds = ['東', '南', '西', '北'];
const labels = { chi: 'チー', pon: 'ポン', kan: 'カン', north: '北抜き', ron: 'ロン', tsumo: 'ツモ', abort: '九種九牌', pass: 'スキップ' };
const ronReasons = {
  'own-discard': 'フリテン（待ち牌を自分で捨てています）',
  temporary: '同巡フリテン（この巡にアガリ牌を見逃しました）',
  'riichi-pass': 'リーチ後フリテン（アガリ牌を見逃しました）',
  'no-yaku': '役なし（ロンには役が必要です）',
};
const modeLabel = mode => mode === 'east' ? '東風戦' : '半荘戦';
const tableLabel = () => `${room.players.length === 3 ? '三麻' : '四麻'} ${modeLabel(room.mode)}`;
const number = new Intl.NumberFormat('ja-JP');
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const cleanCode = value => value.trim().toUpperCase().replace(/[\s-]/g, '');
const invite = cleanCode(new URLSearchParams(location.search).get('room') || '');
const codePattern = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;
const preferences = {
  tab: codePattern.test(invite) ? 'join' : 'create',
  name: localStorage.getItem('yoitsuki-name') || '',
  sound: localStorage.getItem('yoitsuki-sound') === 'on',
  largeTiles: localStorage.getItem('yoitsuki-large-tiles') === 'on',
  mode: 'east', playerCount: 4, cpu: true, code: codePattern.test(invite) ? invite : '',
};
let room = null;
let token = null;
let selection = null;
let riichiMode = false;
let callPicker = null;
let otherCallsOpen = false;
let busy = false;
let lastError = '';
let localDeadline = 0;
let handGesture;
let countdown;
let tableMarkup;
let poll;
let noticeTimeout;
let soundContext;
let soundOutput;
let sessionGeneration = 0;
let installRequest = null;
let installationComplete = false;
let installPending = false;

// Each note gives the pitch, start offset, length, volume and optional ending pitch.
const sounds = {
  enabled: [[523, 0, .08, .11], [784, .08, .18, .16]],
  select: [[680, 0, .045, .1, 400]],
  discard: [[375, 0, .085, .28, 145], [1140, .005, .04, .13, 510]],
  deal: [[330, 0, .08, .13], [440, .075, .08, .14], [587, .15, .17, .18]],
  turn: [[659, 0, .10, .09], [880, .08, .13, .12]],
  call: [[392, 0, .11, .18], [587, .08, .19, .2]],
  riichi: [[330, 0, .09, .16], [494, .08, .11, .18], [740, .16, .25, .22]],
  win: [[523, 0, .14, .17], [659, .10, .14, .18], [784, .20, .16, .20], [1047, .30, .40, .25], [523, .30, .34, .12]],
  draw: [[440, 0, .16, .15], [349, .12, .23, .15]],
  finish: [[392, 0, .15, .17], [523, .12, .15, .18], [659, .24, .15, .19], [784, .36, .38, .22]],
};

function secret() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function toast(message) {
  notice.textContent = message;
  announcement.textContent = message;
  notice.hidden = false;
  clearTimeout(noticeTimeout);
  noticeTimeout = setTimeout(() => { notice.hidden = true; }, 4200);
}

async function api(op, input = {}) {
  const response = await fetch('/api/room', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ op, token, code: room?.code, ...input }),
    signal: AbortSignal.timeout(9000),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
  return result;
}

function setRoom(next) {
  const old = room;
  if (old && next.version < old.version) return;
  localDeadline = next.deadline == null ? 0 : performance.now() + next.deadline - next.serverTime;
  if (next.unchanged) {
    if (lastError) {
      lastError = '';
      render();
    }
    return;
  }
  room = next;
  if (old?.game?.phase !== next.game?.phase) {
    cancelHandDrag();
    selection = null;
    riichiMode = false;
    callPicker = null;
    otherCallsOpen = false;
    if (tableDetail.open && (next.game?.result || next.game?.finish)) tableDetail.close('');
    playGameSound(old?.game, next.game);
    if (next.game?.options.ron) {
      notice.hidden = true;
      for (const dialog of [tableDetail, help, leave, fullscreenHelp]) {
        if (dialog.open) dialog.close('');
      }
      const offer = ronOffer(next.game);
      announcement.textContent = offer ? `${tileName(offer.code)}でロンできます。` : 'ロンできます。';
    }
    else if (next.game?.ronBlock) announcement.textContent = ronReasons[next.game.ronBlock];
    else if (next.game?.options.discard) announcement.textContent = 'あなたの手番です。';
    else if (next.game?.options.pass) announcement.textContent = '鳴き・和了を選択できます。';
    else if (next.game?.result) announcement.textContent = '局が終了しました。';
    else if (next.game?.finish) announcement.textContent = '対局が終了しました。';
    else announcement.textContent = '';
  }
  if (old?.version !== next.version || lastError) {
    lastError = '';
    render();
    if (tableDetail.open) updateTableDetail();
  }
}

function setUrl(code) {
  const url = new URL(location.href);
  if (code) url.searchParams.set('room', code);
  else url.searchParams.delete('room');
  history.replaceState(null, '', url);
}

async function enter(op, data) {
  if (busy) return;
  busy = true;
  const sameSession = op === 'join' && sessionStorage.getItem(`yoitsuki-${data.code}`);
  token = sameSession || secret();
  const generation = ++sessionGeneration;
  const submit = root.querySelector('form button[type=submit]');
  if (submit) submit.disabled = true;
  try {
    const next = await api(op, data);
    if (generation !== sessionGeneration) return;
    localStorage.setItem('yoitsuki-name', preferences.name.trim());
    sessionStorage.setItem(`yoitsuki-${next.code}`, token);
    setUrl(next.code);
    setRoom(next);
    schedulePoll(450);
  } catch (error) {
    if (generation !== sessionGeneration) return;
    const message = error.status ? error.message : '接続できませんでした。もう一度お試しください。';
    root.querySelector('#form-error').textContent = message;
  } finally {
    if (generation === sessionGeneration) busy = false;
    if (submit) submit.disabled = false;
  }
}

function schedulePoll(delay) {
  clearTimeout(poll);
  if (!room || room.game?.finish) return;
  const generation = sessionGeneration;
  const currentCode = room.code;
  const nextDelay = room.game ? (room.players.filter(player => player && !player.cpu).length === 1 ? 650 : 1450) : 2300;
  poll = setTimeout(async () => {
    if (generation !== sessionGeneration) return;
    if (!busy && (!document.hidden || !room.game)) {
      try {
        const knownVersion = room.version;
        const next = await api('sync', { knownVersion });
        if (generation !== sessionGeneration || room?.code !== currentCode) return;
        if (!busy && (!next.unchanged || room.version === knownVersion)) setRoom(next);
      } catch (error) {
        if (generation !== sessionGeneration || room?.code !== currentCode) return;
        if (error.status === 404 || error.status === 403) {
          toast(error.message);
          goHome();
          return;
        }
        if (!lastError) {
          lastError = '再接続中';
          render();
        }
      }
    }
    if (generation === sessionGeneration) schedulePoll(lastError ? 2600 : nextDelay);
  }, delay ?? nextDelay);
}

async function action(op, data = {}) {
  if (busy || !room) return;
  busy = true;
  const generation = sessionGeneration;
  const phase = room.game?.phase;
  try {
    const next = await api(op, { phase, ...data });
    if (generation !== sessionGeneration) return;
    setRoom(next);
    if (data.kind === 'ron' && next.actionStatus === 'accepted' && next.game?.phase === phase) {
      toast('ロンを受け付けました。他家の応答を待っています。');
    }
    if (next.actionStatus === 'expired') toast('操作の受付時間が過ぎました。');
    if (next.actionStatus === 'stale') toast('局面が進んだため、この操作の受付は終了しました。');
    if (next.actionStatus === 'already-answered') toast('この局面の操作は送信済みです。');
    schedulePoll(400);
  } catch (error) {
    if (generation === sessionGeneration) {
      toast(error.status ? error.message : '接続が途切れました。卓の状態を確認しています。');
      schedulePoll(0);
    }
  } finally {
    if (generation === sessionGeneration) busy = false;
  }
}

async function goHome() {
  if (tableDetail.open) tableDetail.close();
  if (room && !room.game) {
    try { await api('leave'); } catch { /* The lobby seat also expires automatically. */ }
    sessionStorage.removeItem(`yoitsuki-${room.code}`);
  }
  if (room) {
    preferences.code = room.code;
    preferences.tab = room.game && !room.game.finish ? 'join' : 'create';
  }
  sessionGeneration++;
  clearTimeout(poll);
  room = null;
  token = null;
  busy = false;
  lastError = '';
  setUrl('');
  render();
}

async function copyInvite() {
  const url = new URL('/', location.origin);
  url.searchParams.set('room', room.code);
  try {
    await navigator.clipboard.writeText(url.toString());
    toast('招待リンクをコピーしました。');
  } catch {
    prompt('招待リンクをコピーしてください。', url.toString());
  }
}

async function copyCode() {
  try {
    await navigator.clipboard.writeText(room.code);
    toast('卓コードをコピーしました。');
  } catch {
    const input = root.querySelector('#room-code');
    input?.focus();
    input?.select();
    toast('表示された卓コードをコピーしてください。');
  }
}

function fullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement;
}

function installedWindow() {
  return !fullscreenElement() && (standaloneMode.matches || fullscreenMode.matches || navigator.standalone === true);
}

function updateInstallButton() {
  const button = root.querySelector('[data-action="install"]');
  if (!button) return;
  button.hidden = installationComplete || installedWindow() || (!installRequest && !touchMode.matches);
  button.disabled = installPending;
}

function updateFullscreen() {
  const active = Boolean(fullscreenElement());
  const installed = installedWindow();
  document.documentElement.classList.toggle('game-only', active || installed);
  fullscreenButton.hidden = installed;
  fullscreenButton.setAttribute('aria-pressed', String(active));
  fullscreenButton.setAttribute('aria-label', active ? '全画面を終了' : '全画面');
  fullscreenButton.querySelector('.fullscreen-label').textContent = active ? '解除' : '全画面';
  updateInstallButton();
}

async function installApp() {
  if (installPending || installationComplete || installedWindow()) return;
  if (!installRequest) {
    fullscreenHelp.showModal();
    return;
  }
  const request = installRequest;
  installRequest = null;
  installPending = true;
  updateInstallButton();
  try {
    const choice = await request.prompt();
    if (choice?.outcome === 'accepted') installationComplete = true;
  } catch {
    fullscreenHelp.showModal();
  } finally {
    installPending = false;
    updateInstallButton();
  }
}

async function toggleFullscreen() {
  const rootElement = document.documentElement;
  if (fullscreenElement()) {
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    try { await exit?.call(document); } catch { toast('全画面を終了できませんでした。'); }
    return;
  }
  try {
    if (document.fullscreenEnabled && rootElement.requestFullscreen) {
      await rootElement.requestFullscreen({ navigationUI: 'hide' });
    } else if (document.webkitFullscreenEnabled && rootElement.webkitRequestFullscreen) {
      await rootElement.webkitRequestFullscreen();
    } else fullscreenHelp.showModal();
  } catch {
    fullscreenHelp.showModal();
  }
}

function updateSound() {
  const button = document.querySelector('[data-action="sound"]');
  button.setAttribute('aria-pressed', String(preferences.sound));
  button.textContent = `音声 ${preferences.sound ? 'ON' : 'OFF'}`;
}

async function unlockSound() {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!preferences.sound || !Audio) return;
  try {
    if (!soundContext) {
      soundContext = new Audio();
      soundOutput = soundContext.createGain();
      soundOutput.connect(soundContext.destination);
    }
    soundOutput.gain.value = .75;
    if (soundContext.state !== 'running') await soundContext.resume();
  } catch { /* Audio is optional on devices that cannot start playback. */ }
}

function playSound(name, delay = 0) {
  if (!preferences.sound || !soundContext || soundContext.state !== 'running') return;
  const now = soundContext.currentTime + delay;
  for (const [pitch, offset, length, volume, endPitch] of sounds[name]) {
    const start = now + offset;
    const oscillator = soundContext.createOscillator();
    const envelope = soundContext.createGain();
    oscillator.type = 'triangle';
    oscillator.frequency.setValueAtTime(pitch, start);
    if (endPitch) oscillator.frequency.exponentialRampToValueAtTime(endPitch, start + length);
    envelope.gain.setValueAtTime(.001, start);
    envelope.gain.exponentialRampToValueAtTime(volume, start + .006);
    envelope.gain.exponentialRampToValueAtTime(.001, start + length);
    oscillator.connect(envelope).connect(soundOutput);
    oscillator.start(start);
    oscillator.stop(start + length);
    oscillator.onended = () => { oscillator.disconnect(); envelope.disconnect(); };
  }
}

function playGameSound(previous, game) {
  if (!game) return;
  if (game.finish) { playSound('finish'); return; }
  if (game.result) { playSound(game.status === 'hule' ? 'win' : 'draw'); return; }
  let cue;
  if (!previous || previous.result || previous.round !== game.round ||
      previous.handNumber !== game.handNumber || previous.honba !== game.honba) {
    cue = 'deal';
  } else if (game.seats.some((seat, i) => seat.riichi && !previous.seats[i].riichi)) {
    cue = 'riichi';
  } else if (game.status === 'babei' || game.seats.some((seat, i) => seat.north !== previous.seats[i].north || seat.melds.join(',') !== previous.seats[i].melds.join(','))) {
    cue = 'call';
  } else if (game.seats.some((seat, i) => seat.river.length > previous.seats[i].river.length)) {
    cue = 'discard';
  }
  if (cue) playSound(cue);
  if (game.options.discard && (!previous?.options.discard || previous.current !== game.current)) {
    playSound('turn', cue ? .24 : 0);
  }
}

function lobbyArt() {
  return `<div class="art" aria-hidden="true">
    <div class="art-disc"></div><div class="art-grid"></div>
    <span class="art-corner c1"></span><span class="art-corner c2"></span><span class="art-corner c3"></span><span class="art-corner c4"></span>
    <span class="art-tile art-tile-one">${tile('p1')}</span>
    <span class="art-tile art-tile-two">${tile('z1')}</span>
    <span class="art-tile art-tile-three">${tile('m5')}</span>
    <div class="art-caption"><span>三麻・四麻</span><span class="art-stamp">雀<br>卓</span></div>
  </div>`;
}

function home() {
  const create = preferences.tab === 'create';
  return `<section class="lobby">
    <div class="masthead"><p class="eyebrow"><span></span> 三人・四人打ちリーチ麻雀</p><h1>宵月<span>麻雀</span></h1><p class="intro">友達を誘って、ひと卓囲もう。</p></div>
    ${lobbyArt()}
    <section class="entry-panel" aria-label="卓の作成と入室">
      <div class="entry-tabs" aria-label="操作を選ぶ">
        <button type="button" class="tab ${create ? 'selected-tab' : ''}" data-action="tab" data-value="create" aria-pressed="${create}">卓を作る</button>
        <button type="button" class="tab ${!create ? 'selected-tab' : ''}" data-action="tab" data-value="join" aria-pressed="${!create}">卓に入る</button>
      </div>
      <form id="entry-form" class="entry-form">
        <label class="field">表示名<input name="name" maxlength="32" placeholder="名前を入力" autocomplete="nickname" required value="${escape(preferences.name)}"></label>
        ${create ? `<fieldset class="mode-field"><legend>対局人数</legend><div class="mode-picks">
          <label><input type="radio" name="playerCount" value="4" ${preferences.playerCount === 4 ? 'checked' : ''}><span><b>四人麻雀</b></span></label>
          <label><input type="radio" name="playerCount" value="3" ${preferences.playerCount === 3 ? 'checked' : ''}><span><b>三人麻雀</b></span></label>
        </div></fieldset>
        <fieldset class="mode-field"><legend>対局形式</legend><div class="mode-picks">
          <label><input type="radio" name="mode" value="east" ${preferences.mode === 'east' ? 'checked' : ''}><span><b>東風戦</b><small>東場</small></span></label>
          <label><input type="radio" name="mode" value="south" ${preferences.mode === 'south' ? 'checked' : ''}><span><b>半荘戦</b><small>東場・南場</small></span></label>
        </div></fieldset>
        <label class="switch"><span>空席をCPUで補う</span><input type="checkbox" name="cpu" ${preferences.cpu ? 'checked' : ''}><i aria-hidden="true"></i></label>` :
        `<label class="field">卓コード<input class="code-input" name="code" maxlength="11" placeholder="8文字のコード" autocapitalize="characters" autocomplete="off" spellcheck="false" required value="${escape(preferences.code)}"></label>`}
        <p id="form-error" class="form-error" role="alert"></p>
        <button class="primary main-button" type="submit">${create ? '卓を作成する' : '入室する'}</button>
      </form>
      <button class="quiet install-button" type="button" data-action="install" hidden>ホーム画面に追加</button>
    </section>
  </section>`;
}

function waiting() {
  const occupied = room.players.filter(Boolean).length;
  const capacity = room.players.length;
  const isHost = room.host === room.id;
  return `<section class="waiting">
    <div class="waiting-title"><p class="eyebrow"><span></span> ${tableLabel()}</p><h1>対局待ち</h1><p class="intro">${lastError || `${occupied} / ${capacity} 人が着席中`}</p></div>
    <div class="seat-list">${room.players.map((player, i) => `<div class="lobby-seat ${player ? 'occupied' : ''}"><span class="seat-icon">${player ? escape([...player.name][0]) : '・'}</span><span><b>${player ? escape(player.name) : '空席'}</b><small>${i === room.host ? '部屋主' : i === room.id ? 'あなた' : player ? '着席済み' : '参加待ち'}</small></span></div>`).join('')}</div>
    <div class="invite-card"><label class="field" for="room-code">卓コード</label>
      <div class="invite-row"><input id="room-code" class="room-code" readonly value="${escape(room.code)}" aria-label="卓コード"><button type="button" class="secondary" data-action="copy-code">コピー</button></div>
      <button type="button" class="quiet" data-action="copy">招待リンクをコピー</button>
    </div>
    <div class="waiting-actions"><button type="button" class="quiet" data-action="home">退室する</button>${isHost ? `<button type="button" class="primary" data-action="start" ${!room.cpuAllowed && occupied < capacity ? 'disabled' : ''}>対局開始</button>` : '<span class="dim">部屋主の開始操作を待っています</span>'}</div>
    ${room.cpuAllowed && occupied < capacity ? '<p class="dim waiting-note">対局開始時に空席へCPUが入ります。</p>' : ''}
  </section>`;
}

function opponent(seat, position, dora) {
  const player = room.players[seat.id];
  const current = room.game.current === seat.id && !room.game.result && !room.game.finish;
  return `<div class="player player-${position} ${current ? 'active-player' : ''}">
    <div class="seat-name"><span class="wind ${seat.wind === 0 ? 'east-wind' : ''}">${winds[seat.wind]}</span><span class="player-name">${escape(player.name)}</span>${seat.id === room.id ? '<small>自分</small>' : player.cpu ? '<small>CPU</small>' : ''}</div>
    <div class="seat-score">${number.format(room.game.scores[seat.id])}${seat.riichi ? '<span class="riichi-state">立直</span>' : ''}</div>
    ${seat.north ? `<div class="north-count" aria-label="抜きドラの北 ${seat.north}枚">北 ×${seat.north}</div>` : ''}
    ${position !== 'self' ? `<div class="opponent-hand" aria-label="手牌${seat.count}枚">${'<i></i>'.repeat(seat.count)}</div>` : ''}
    ${position !== 'self' && seat.melds.length ? `<div class="opponent-melds">${seat.melds.map(code => meld(code, dora)).join('')}</div>` : ''}
  </div>`;
}

function riverTiles(seat, dora) {
  const { last } = room.game;
  return seat.river.map((code, i) => {
    const classes = [code.includes('*') ? 'declared' : '', /[+=-]$/.test(code) ? 'taken' : '', last?.l === seat.wind && i === seat.river.length - 1 ? 'last-tile' : ''];
    return `<span class="river-slot ${classes.join(' ')}">${tile(code.slice(0, 2), '', dora)}</span>`;
  }).join('');
}

function river(seat, position, dora) {
  return `<div class="river river-${position}" aria-label="${winds[seat.wind]}家の捨て牌">${riverTiles(seat, dora)}</div>`;
}

function updateTableDetail() {
  const game = room?.game;
  if (!game) return;
  const scroll = tableDetailBody.scrollTop;
  // Use the settled totals on result screens and current totals while playing.
  const scores = game.result?.scoresAfter ?? game.scores;
  const dora = doraFromIndicators(game.dora, game.seats.length);
  const summary = `<p class="detail-summary">卓 ${room.code}・${winds[game.round]}${game.handNumber}局・${game.honba}本場・供託${game.sticks}・山${game.remaining}枚</p>`;
  tableDetailBody.innerHTML = summary + game.seats.map(seat => {
    const player = room.players[seat.id];
    const diff = scores[seat.id] - scores[room.id];
    const score = `${number.format(scores[seat.id])}点`;
    const difference = seat.id === room.id ? '自分' : `自分比 ${diff > 0 ? '+' : ''}${number.format(diff)}`;
    return `<section class="detail-seat" aria-label="${winds[seat.wind]}家">
      <h2>${winds[seat.wind]} ${escape(player.name)}${seat.riichi ? '<span class="riichi-state">立直</span>' : ''}</h2>
      <p>${score}<span>${difference}</span></p>
      <div class="detail-river" aria-label="捨て牌">${riverTiles(seat, dora) || '<span class="dim">捨て牌なし</span>'}</div>
    </section>`;
  }).join('');
  tableDetailBody.scrollTop = scroll;
}

function personalHand(game, dora) {
  const { hand, options } = game;
  const legal = riichiMode ? options.riichi : options.discard;
  const tiles = [...hand.tiles, ...(hand.drawn ? [hand.drawn] : [])];
  return `<div class="hand-area"><div class="my-tiles" aria-label="自分の手牌">${tiles.map((code, i) => {
    const drawn = hand.drawn && i === tiles.length - 1;
    const discard = drawn ? `${code}_` : code;
    const canPlay = legal?.includes(discard);
    const glow = isDora(code, dora);
    return `<button type="button" class="tile hand-tile ${drawn ? 'drawn' : ''} ${code[1] === '0' ? 'aka' : ''} ${glow ? 'dora-tile' : ''} ${selection?.index === i ? 'chosen' : ''}" data-action="tile" data-index="${i}" data-value="${discard}" aria-label="${tileName(code)}${drawn ? '・ツモ牌' : ''}${glow ? '・ドラ' : ''}" aria-pressed="${selection?.index === i}" ${canPlay ? '' : 'disabled'}>${face(code)}</button>`;
  }).join('')}</div>${hand.melds.length ? `<div class="my-melds" aria-label="自分の副露">${hand.melds.map(code => meld(code, dora)).join('')}</div>` : ''}</div>`;
}

function controls(game, dora) {
  const opts = game.options;
  const choose = ['tsumo', 'ron', 'north', 'kan', 'pon', 'chi', 'abort', 'pass'].filter(kind => opts[kind]);
  const choiceButton = kind => {
    const label = kind === 'pass' && opts.ron ? 'ロン見逃し' : labels[kind];
    const style = kind === 'ron' ? 'primary ron-action' : kind === 'tsumo' ? 'primary' : kind === 'pass' ? 'quiet' : 'secondary';
    return `<button type="button" class="${style}" data-action="choice" data-value="${kind}">${label}</button>`;
  };
  const otherCalls = opts.ron ? choose.filter(kind => kind !== 'ron' && kind !== 'pass') : [];
  const menu = otherCalls.length ? `<button type="button" class="secondary" data-action="other-calls" aria-expanded="${otherCallsOpen}">鳴き</button>` : '';
  const actions = choose.filter(kind => !otherCalls.includes(kind)).map(choiceButton).join('') + menu;
  const riichi = opts.riichi ? `<button type="button" class="secondary ${riichiMode ? 'engaged' : ''}" data-action="riichi" aria-pressed="${riichiMode}">${riichiMode ? 'リーチ取消' : 'リーチ'}</button>` : '';
  const discard = opts.discard ? `<button type="button" class="primary" data-action="discard" ${selection ? '' : 'disabled'}>${riichiMode ? 'リーチ宣言' : '打牌'}</button>` : '';
  const currentSeat = game.seats.find(seat => seat.id === game.current);
  let hint = lastError || (currentSeat && !game.result && !game.finish
    ? `${winds[currentSeat.wind]}家${game.status === 'dapai' ? 'の打牌' : game.status === 'gang' ? 'のカン' : game.status === 'babei' ? 'の北抜き' : 'の手番'}`
    : '進行を待っています');
  let state = '';
  if (opts.ron) { hint = 'ロン可能'; state = 'can-ron'; }
  else if (riichiMode) { hint = 'リーチ宣言'; state = 'declaring-riichi'; }
  else if (opts.discard) { hint = 'あなたの手番'; state = 'your-turn'; }
  else if (opts.pass) { hint = '鳴き・和了'; state = 'can-call'; }
  const offer = opts.ron ? ronOffer(game) : null;
  const selected = selection ? `<span class="selected-name">${tileName(selection.tile)}を選択中</span>` : '';
  const reason = ronReasons[game.ronBlock];
  const meldChoices = opts[callPicker];
  let picker = '';
  const back = '<button type="button" class="quiet" data-action="close-picker">戻る</button>';
  if (otherCallsOpen && otherCalls.length) {
    picker = `<div class="call-picker"><strong>鳴き方を選択</strong>${otherCalls.map(choiceButton).join('')}${back}</div>`;
  } else if (Array.isArray(meldChoices)) {
    picker = `<div class="call-picker"><strong>${labels[callPicker]}する組み合わせ</strong>${meldChoices.map(code => `<button class="secondary" type="button" data-action="meld" data-value="${code}">${meld(code, dora)}</button>`).join('')}${back}</div>`;
  }
  const target = offer ? `<span class="ron-target">${winds[offer.wind]}家 ${tile(offer.code, '', dora)}${offer.label ? ` ${offer.label}` : ''}</span>` : '';
  return `<div class="turn-controls ${state}"><div class="turn-info"><div class="turn-hint"><strong>${hint}</strong>${target}${opts.discard || opts.pass ? '<span id="countdown" class="countdown"></span>' : ''}</div>${selected}${reason ? `<p class="ron-reason">${reason}</p>` : ''}</div><div class="game-actions">${riichi}${actions}${discard}</div>${picker}</div>`;
}

function ronOffer(game) {
  if (game.status === 'babei' && game.call) return { wind: game.call.l, code: 'z4', label: '北抜き' };
  if (game.status === 'gang' && game.call) {
    return { wind: game.call.l, code: game.call.m[0] + game.call.m.at(-1), label: '槍槓' };
  }
  if (game.last) return { wind: game.last.l, code: game.last.p.slice(0, 2) };
}

function resultPanel(game, dora) {
  if (game.finish) {
    const places = room.players.map((player, id) => ({ player, id, rank: game.finish.ranks[id], points: game.finish.points[id] })).sort((a, b) => a.rank - b.rank);
    return `<section class="result-panel" aria-label="最終順位"><p class="eyebrow"><span></span> ${tableLabel()} 終了</p><h2>最終順位</h2>${places.map(({ player, id, rank, points }) => `<div class="result-row"><b>${rank}位</b><span>${escape(player.name)}${id === room.id ? '（自分）' : ''}</span><strong>${number.format(game.scores[id])}</strong><small>${Number(points) > 0 ? '+' : ''}${points}</small></div>`).join('')}<button class="primary result-button" data-action="home">ロビーへ戻る</button></section>`;
  }
  if (!game.result) return '';
  const result = game.result;
  const win = game.status === 'hule';
  const winner = win ? room.players[game.seats[result.l].id] : null;
  const title = win ? `${result.baojia == null ? 'ツモ' : 'ロン'}　${escape(winner.name)}` : escape(result.name);
  const winningDora = result.fubaopai?.length ? new Set([...dora, ...doraFromIndicators(result.fubaopai, game.seats.length)]) : dora;
  return `<section class="result-panel" aria-label="局の結果"><p class="eyebrow"><span></span> ${winds[game.round]}${game.handNumber}局 結果</p><h2>${title}</h2>
    ${win ? `<p class="win-score"><strong>${number.format(result.defen)} <small>点</small></strong><span>${result.damanguan ? '役満' : `${result.fanshu}翻 ${result.fu}符`}</span></p><div class="result-hand">${handFromString(result.shoupai, winningDora)}</div><p class="yaku-list">${result.hupai.map(yaku => escape(yaku.name)).join('・')}</p>${result.fubaopai?.length ? `<div class="ura"><span>裏ドラ表示</span>${result.fubaopai.map(p => tile(p)).join('')}</div>` : ''}` :
    `<div class="draw-hands">${result.shoupai.map((hand, wind) => hand ? `<div><strong>${winds[wind]}家</strong><span>${handFromString(hand, dora)}</span></div>` : '').join('')}</div>`}
    ${game.seats.map(seat => `<div class="result-row"><b>${winds[seat.wind]}</b><span>${escape(room.players[seat.id].name)}</span><strong>${number.format(result.scoresAfter[seat.id])}</strong><small class="${result.fenpei[seat.wind] > 0 ? 'plus' : ''}">${result.fenpei[seat.wind] > 0 ? '+' : ''}${number.format(result.fenpei[seat.wind])}</small></div>`).join('')}
    ${game.options.next ? '<button class="primary result-button" data-action="next">次へ</button>' : '<p class="dim">他の参加者を待っています</p>'}
  </section>`;
}

function tablePositions() {
  return room.players.length === 3 ? ['self', 'right', 'left'] : ['self', 'right', 'top', 'left'];
}

function tableRegions() {
  const game = room.game;
  const dora = doraFromIndicators(game.dora, game.seats.length);
  const relative = tablePositions().map((position, i) => [(game.wind + i) % game.seats.length, position]);
  const players = Object.fromEntries(relative.map(([seat, position]) => [`.player-${position}`, opponent(game.seats[seat], position, dora)]));
  const rivers = Object.fromEntries(relative.map(([seat, position]) => [`.river-${position}`, river(game.seats[seat], position, dora)]));
  return {
    '.match-bar': `<div class="match-bar"><div><b>${tableLabel()}</b><span>卓 ${room.code}</span></div>
      <div class="match-tools">
        <button type="button" class="quiet size-toggle" data-action="tile-size" aria-pressed="${preferences.largeTiles}">牌を拡大</button>
        <button type="button" class="quiet" data-action="home">ロビーへ</button>
      </div>
    </div>`,
    ...players,
    ...rivers,
    '.center': `<button type="button" class="center" data-action="table-detail" aria-haspopup="dialog" aria-controls="table-detail">
          <span class="round-name">${winds[game.round]}<em>${game.handNumber}</em>局</span><span class="round-detail">${game.honba} 本場 <span>供託 ${game.sticks}</span></span>
          <span class="dora"><span>ドラ<span class="dora-label-suffix">表示牌</span></span> ${game.dora.map(code => tile(code)).join('')}</span><span class="remaining">山 <b>${game.remaining}</b> 枚</span>
          <span class="detail-link">捨て牌・点差</span>
        </button>`,
    '.table-result': `<div class="table-result">${resultPanel(game, dora)}</div>`,
    '.hand-area': personalHand(game, dora),
    '.turn-controls': controls(game, dora),
  };
}

function table(regions) {
  const positions = tablePositions();
  return `<section class="match ${positions.length === 3 ? 'sanma' : ''}" aria-label="麻雀卓">
    ${regions['.match-bar']}
    <div class="board">
      ${positions.map(position => regions[`.player-${position}`]).join('')}
      <div class="rivers">${positions.map(position => regions[`.river-${position}`]).join('')}${regions['.center']}</div>
      ${regions['.table-result']}
      <div class="table-controls">${regions['.hand-area']}${regions['.turn-controls']}</div>
    </div>
  </section>`;
}

function render() {
  const focused = document.activeElement;
  const focus = focused?.dataset.action && root.contains(focused)
    ? { action: focused.dataset.action, value: focused.dataset.value, index: focused.dataset.index } : null;
  document.body.classList.toggle('in-match', Boolean(room?.game));
  document.body.classList.toggle('large-tiles', preferences.largeTiles);
  if (room?.game) {
    const regions = tableRegions();
    if (tableMarkup) {
      const scrollPositions = [];
      for (const [selector, markup] of Object.entries(regions)) {
        if (markup === tableMarkup[selector]) continue;
        const element = root.querySelector(selector);
        if (selector === '.hand-area') {
          cancelHandDrag();
          scrollPositions.push({ selector, left: element.scrollLeft });
        } else if (selector.startsWith('.river-')) {
          const top = element.scrollTop;
          scrollPositions.push({
            selector, top, count: element.childElementCount,
            atEnd: element.scrollHeight - element.clientHeight - top <= 8,
          });
        }
      }
      for (const [selector, markup] of Object.entries(regions)) {
        if (markup !== tableMarkup[selector]) root.querySelector(selector).outerHTML = markup;
      }
      for (const { selector, left, top, count, atEnd } of scrollPositions) {
        const element = root.querySelector(selector);
        if (left !== undefined) element.scrollLeft = left;
        else if (atEnd && element.childElementCount > count) element.scrollTop = element.scrollHeight;
        else if (element.childElementCount >= count) element.scrollTop = top;
      }
    } else {
      root.innerHTML = table(regions);
      for (const river of root.querySelectorAll('.river')) river.scrollTop = river.scrollHeight;
    }
    tableMarkup = regions;
  } else {
    tableMarkup = null;
    root.innerHTML = room ? waiting() : home();
    updateInstallButton();
  }
  if (focus && !focused.isConnected) {
    [...root.querySelectorAll('[data-action]')].find(el => el.dataset.action === focus.action && el.dataset.index === focus.index && el.dataset.value === focus.value)?.focus({ preventScroll: true });
  }
  countdown = root.querySelector('#countdown');
  updateTimer();
}

function updateTimer() {
  if (!document.hidden && countdown && localDeadline) {
    const seconds = Math.max(0, Math.ceil((localDeadline - performance.now()) / 1000));
    const label = `残り ${seconds}秒`;
    if (countdown.textContent !== label) {
      countdown.textContent = label;
      countdown.classList.toggle('urgent', seconds <= 4);
    }
  }
}

root.addEventListener('input', event => {
  const input = event.target;
  if (input.name === 'name') preferences.name = input.value;
  if (input.name === 'code') preferences.code = input.value;
  if (input.name === 'mode') preferences.mode = input.value;
  if (input.name === 'playerCount') preferences.playerCount = Number(input.value);
  if (input.name === 'cpu') preferences.cpu = input.checked;
});

root.addEventListener('submit', event => {
  if (event.target.id !== 'entry-form') return;
  event.preventDefault();
  const name = preferences.name.trim();
  const error = root.querySelector('#form-error');
  if (!name || [...name].length > 16) { error.textContent = '名前は1～16文字で入力してください。'; return; }
  if (preferences.tab === 'join') {
    const code = cleanCode(preferences.code);
    if (!codePattern.test(code)) { error.textContent = '8文字の卓コードを入力してください。'; return; }
    enter('join', { name, code });
  } else enter('create', { name, mode: preferences.mode, playerCount: preferences.playerCount, cpu: preferences.cpu });
});

document.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0) return;
  cancelHandDrag();
  const area = event.target.closest('.hand-area');
  const button = !busy && event.target.closest('.hand-tile:not(:disabled)');
  handGesture = area ? {
    area, button, id: event.pointerId, x: event.clientX, y: event.clientY,
    scroll: area.scrollLeft, phase: room?.game?.phase,
  } : null;
}, { passive: true });

function dropTarget(x, y) {
  return document.elementFromPoint(x, y)?.closest('.river-self, .center');
}

function cancelHandDrag() {
  const gesture = handGesture;
  if (!gesture) return;
  gesture.button = null;
  if (!gesture.ghost) return;
  cancelAnimationFrame(gesture.frame);
  gesture.ghost.remove();
  gesture.ghost = null;
  gesture.board.classList.remove('dragging-tile');
  gesture.target?.classList.remove('drop-hover');
}

function discardTile(tile) {
  const kind = riichiMode ? 'riichi' : 'discard';
  if (room?.game?.options[kind]?.includes(tile)) action('act', { kind, tile });
}

document.addEventListener('pointermove', event => {
  const gesture = handGesture;
  if (!gesture || gesture.id !== event.pointerId) return;
  const { clientX: x, clientY: y } = event;
  if (!gesture.moved && Math.hypot(x - gesture.x, y - gesture.y) < 8) return;
  gesture.moved = true;
  if (!gesture.button?.isConnected || busy) return;
  if (!gesture.ghost) {
    const dx = Math.abs(x - gesture.x);
    const dy = y - gesture.y;
    if (event.pointerType !== 'mouse' && Math.abs(dy) <= dx) {
      gesture.button = null;
      return;
    }
    const rect = gesture.button.getBoundingClientRect();
    const ghost = document.createElement('span');
    ghost.className = `tile drag-tile${gesture.button.classList.contains('aka') ? ' aka' : ''}${gesture.button.classList.contains('dora-tile') ? ' dora-tile' : ''}`;
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.setProperty('--tile-width', `${rect.width}px`);
    ghost.innerHTML = gesture.button.innerHTML;
    gesture.ghost = ghost;
    gesture.offsetX = Math.min(rect.width, Math.max(0, gesture.x - rect.left));
    gesture.offsetY = Math.min(rect.height, Math.max(0, gesture.y - rect.top));
    gesture.board = gesture.button.closest('.board');
    gesture.board.classList.add('dragging-tile');
    gesture.button.setPointerCapture(event.pointerId);
    document.body.append(ghost);
  }
  gesture.clientX = x;
  gesture.clientY = y;
  if (gesture.frame) return;
  gesture.frame = requestAnimationFrame(() => {
    gesture.frame = 0;
    const target = dropTarget(gesture.clientX, gesture.clientY);
    if (target !== gesture.target) {
      gesture.target?.classList.remove('drop-hover');
      target?.classList.add('drop-hover');
      gesture.target = target;
    }
    gesture.ghost.style.transform = `translate3d(${gesture.clientX - gesture.offsetX}px, ${gesture.clientY - gesture.offsetY}px, 0)`;
  });
}, { passive: true });

document.addEventListener('pointerup', event => {
  const gesture = handGesture;
  if (!gesture || gesture.id !== event.pointerId) return;
  if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) >= 8) gesture.moved = true;
  const dropped = gesture.ghost && gesture.button.isConnected && gesture.phase === room?.game?.phase
    && dropTarget(event.clientX, event.clientY);
  const value = gesture.button?.dataset?.value;
  cancelHandDrag();
  if (dropped) {
    if (preferences.sound && soundContext?.state !== 'running') unlockSound();
    discardTile(value);
  }
}, { passive: true });

document.addEventListener('pointercancel', event => {
  if (handGesture?.id !== event.pointerId) return;
  handGesture.moved = true;
  cancelHandDrag();
}, { passive: true });
window.addEventListener('blur', cancelHandDrag);

document.addEventListener('click', event => {
  const gesture = handGesture;
  handGesture = null;
  if (event.detail && gesture && (gesture.moved || Math.abs(gesture.area.scrollLeft - gesture.scroll) >= 4)) return;
  const button = event.target.closest('button[data-action]');
  if (!button || button.disabled) return;
  const { action: type, value, index } = button.dataset;
  if (type === 'help') { help.showModal(); return; }
  if (type === 'fullscreen') { toggleFullscreen(); return; }
  if (type === 'install') { installApp(); return; }
  if (type === 'sound') {
    preferences.sound = !preferences.sound;
    localStorage.setItem('yoitsuki-sound', preferences.sound ? 'on' : 'off');
    if (preferences.sound) unlockSound().then(() => playSound('enabled'));
    else if (soundOutput) soundOutput.gain.value = 0;
    updateSound();
    return;
  }
  if (preferences.sound && soundContext?.state !== 'running') unlockSound();
  if (type === 'tile-size') {
    preferences.largeTiles = !preferences.largeTiles;
    localStorage.setItem('yoitsuki-large-tiles', preferences.largeTiles ? 'on' : 'off');
    render();
    return;
  }
  if (busy) return;
  const opts = room?.game?.options || {};
  switch (type) {
    case 'home':
      if (room?.game && !room.game.finish) { leave.showModal(); return; }
      goHome(); break;
    case 'tab': preferences.tab = value; render(); break;
    case 'table-detail': updateTableDetail(); tableDetail.showModal(); break;
    case 'copy': copyInvite(); break;
    case 'copy-code': copyCode(); break;
    case 'start': action('start'); break;
    case 'riichi': riichiMode = !riichiMode; selection = null; render(); break;
    case 'tile':
      if (selection?.index === Number(index)) break;
      selection = { tile: value, index: Number(index) }; playSound('select'); render();
      break;
    case 'discard':
      if (selection) discardTile(selection.tile);
      break;
    case 'choice':
      otherCallsOpen = false;
      if (Array.isArray(opts[value]) && opts[value].length > 1) { callPicker = value; render(); }
      else action('act', { kind: value, tile: opts[value]?.[0] });
      break;
    case 'other-calls': otherCallsOpen = !otherCallsOpen; callPicker = null; render(); break;
    case 'meld': action('act', { kind: callPicker, tile: value }); break;
    case 'close-picker': callPicker = null; otherCallsOpen = false; render(); break;
    case 'next': action('act', { kind: 'next' }); break;
  }
});

document.addEventListener('visibilitychange', () => { if (!document.hidden && room) schedulePoll(0); });
leave.addEventListener('close', () => {
  const choice = leave.returnValue;
  leave.returnValue = '';
  if (choice === 'leave') goHome();
});
document.addEventListener('fullscreenchange', updateFullscreen);
document.addEventListener('webkitfullscreenchange', updateFullscreen);
fullscreenMode.addEventListener?.('change', updateFullscreen);
standaloneMode.addEventListener?.('change', updateFullscreen);
touchMode.addEventListener?.('change', updateInstallButton);
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installRequest = event;
  updateInstallButton();
});
window.addEventListener('appinstalled', () => {
  installationComplete = true;
  installRequest = null;
  updateInstallButton();
});
updateFullscreen();
updateSound();
render();
setInterval(updateTimer, 250);

if (preferences.code && sessionStorage.getItem(`yoitsuki-${preferences.code}`)) {
  const previous = sessionStorage.getItem(`yoitsuki-${preferences.code}`);
  const code = preferences.code;
  const generation = ++sessionGeneration;
  token = previous;
  api('sync', { code }).then(next => {
    if (generation !== sessionGeneration) return;
    setRoom(next);
    schedulePoll();
  }).catch(error => {
    if (generation !== sessionGeneration) return;
    if (error.status === 404 || error.status === 403) sessionStorage.removeItem(`yoitsuki-${code}`);
  });
}
