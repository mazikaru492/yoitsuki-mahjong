const kanji = '一二三四五六七八九';
const honors = '東南西北白發中';
const spots = [[], [5], [1, 9], [1, 5, 9], [1, 3, 7, 9], [1, 3, 5, 7, 9], [1, 3, 4, 6, 7, 9], [1, 3, 4, 5, 6, 7, 9], [1, 2, 3, 4, 6, 7, 8, 9], [1, 2, 3, 4, 5, 6, 7, 8, 9]];
const faces = new Map();

export function doraFromIndicators(indicators, playerCount = 4) {
  return new Set(indicators.map(([suit, digit]) => {
    const n = Number(digit) || 5;
    if (suit === 'm' && playerCount === 3) return n === 1 ? 'm9' : 'm1';
    if (suit !== 'z') return suit + (n % 9 + 1);
    return suit + (n <= 4 ? n % 4 + 1 : (n - 4) % 3 + 5);
  }));
}

export function isDora(code, dora) {
  return Boolean(dora && (code[1] === '0' || dora.has(code)));
}

export function tileName(code) {
  const [suit, digit] = code;
  if (suit === 'z') return honors[Number(digit) - 1];
  const suffix = { m: '萬', p: '筒', s: '索' }[suit];
  return `${digit === '0' ? '赤五' : kanji[Number(digit) - 1]}${suffix}`;
}

export function face(code) {
  if (!faces.has(code)) faces.set(code, makeFace(code));
  return faces.get(code);
}

function makeFace(code) {
  if (code === '__') return '';
  const [suit, digit] = code;
  const n = Number(digit) || 5;
  if (suit === 'z') return n === 5 ? '<i class="white-dragon"></i>' : `<b class="honor honor-${n}">${honors[n - 1]}</b>`;
  if (suit === 'm') return `<span class="man"><b>${kanji[n - 1]}</b><i>萬</i></span>`;
  if (suit === 's' && n === 1) return '<span class="bird">雀</span>';
  return `<span class="pips ${suit === 'p' ? 'circles' : 'bamboo'} size-${n}">${spots[n].map((s, i) => `<i class="p${s} ${digit === '0' || (n % 2 && i === Math.floor(n / 2)) ? 'red' : ''}"></i>`).join('')}</span>`;
}

export function tile(code, extra = '', dora) {
  if (code === '__') return '<span class="tile back" aria-hidden="true"></span>';
  const glow = isDora(code, dora);
  const name = tileName(code) + (glow ? '・ドラ' : '');
  return `<span class="tile ${code[1] === '0' ? 'aka' : ''} ${extra} ${glow ? 'dora-tile' : ''}" title="${name}" aria-label="${name}" role="img">${face(code)}</span>`;
}

export function meld(code, dora) {
  const [suit, ...marks] = code;
  const tiles = [];
  for (const mark of marks) {
    if (mark === '_') tiles.push({ code: '__', turned: false });
    else if (/[0-9]/.test(mark)) tiles.push({ code: suit + mark, turned: false });
    else if (tiles.length) tiles.at(-1).turned = true;
  }
  return `<span class="meld">${tiles.map(item => tile(item.code, item.turned ? 'called' : '', dora)).join('')}</span>`;
}

export function handFromString(value, dora) {
  if (!value) return '';
  const [initial, ...sets] = value.split(',');
  const tiles = [...initial.matchAll(/([mpsz])(\d+)/g)]
    .flatMap(([, suit, digits]) => [...digits].map(digit => tile(suit + digit, '', dora)));
  return tiles.join('') + sets.filter(Boolean).map(code => meld(code, dora)).join('');
}
