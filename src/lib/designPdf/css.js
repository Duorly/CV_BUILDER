// Lecture des valeurs CSS calculées utiles au PDF design direct : couleurs, coins arrondis,
// familles de polices, plages Unicode des @font-face, graisses. Fonctions pures (testées sans
// navigateur, src/lib/__tests__/designPdf.test.js).

// « rgb(17, 24, 39) », « rgba(0, 0, 0, 0.1) », « rgb(17 24 39 / 50%) » → [r, g, b, a] (a de 0 à 1),
// null si la couleur est transparente ou illisible.
export function parseColor(value) {
  const text = String(value || '').trim().toLowerCase();
  if (!text || text === 'transparent' || text === 'none') return null;
  const hex = text.match(/^#([0-9a-f]{3,8})$/);
  if (hex) {
    let digits = hex[1];
    if (digits.length === 3 || digits.length === 4) digits = [...digits].map((d) => d + d).join('');
    if (digits.length !== 6 && digits.length !== 8) return null;
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16));
    const a = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1;
    return a > 0 ? [r, g, b, a] : null;
  }
  const fn = text.match(/^rgba?\(([^)]*)\)$/);
  if (!fn) return null;
  const parts = fn[1].split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const channel = (part) => (part.endsWith('%') ? (parseFloat(part) * 255) / 100 : parseFloat(part));
  const [r, g, b] = parts.slice(0, 3).map(channel);
  let a = 1;
  if (parts[3] !== undefined) a = parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
  if (![r, g, b, a].every(Number.isFinite) || a <= 0) return null;
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return [clamp(r), clamp(g), clamp(b), Math.min(1, a)];
}

// Liste de familles calculée (« "Open Sans", Helvetica, Arial, sans-serif ») → noms sans guillemets.
export function parseFontFamilies(value) {
  const families = [];
  let current = '';
  let quote = null;
  for (const ch of String(value || '')) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ',') {
      families.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  families.push(current.trim());
  return families.filter(Boolean);
}

// « U+0000-00FF, U+0131, U+02?? » → [[0, 255], [305, 305], [512, 767]]. Sans plage : tout Unicode.
export function parseUnicodeRange(value) {
  const text = String(value || '').trim();
  if (!text) return [[0, 0x10ffff]];
  const ranges = [];
  for (const part of text.split(',')) {
    const m = part.trim().match(/^u\+([0-9a-f?]+)(?:-([0-9a-f]+))?$/i);
    if (!m) continue;
    if (m[1].includes('?')) {
      ranges.push([parseInt(m[1].replace(/\?/g, '0'), 16), parseInt(m[1].replace(/\?/g, 'f'), 16)]);
    } else {
      const start = parseInt(m[1], 16);
      ranges.push([start, m[2] ? parseInt(m[2], 16) : start]);
    }
  }
  return ranges.length ? ranges : [[0, 0x10ffff]];
}

export const inRanges = (ranges, codePoint) => ranges.some(([start, end]) => codePoint >= start && codePoint <= end);

// Graisse d'un @font-face : « 400 », « 100 900 » (police variable), « bold » → [min, max].
export function parseWeightRange(value) {
  const words = String(value || '400')
    .trim()
    .split(/\s+/)
    .map((w) => (w === 'normal' ? 400 : w === 'bold' ? 700 : Number(w)))
    .filter(Number.isFinite);
  if (!words.length) return [400, 400];
  return [Math.min(...words), Math.max(...words)];
}

// Graisse retenue parmi celles disponibles, selon l'algorithme de CSS Fonts (§ 5.2) : la plus proche
// au-dessus pour les graisses fortes, en dessous pour les légères, 400 ↔ 500 entre les deux.
export function pickWeight(ranges, desired) {
  if (!ranges.length) return null;
  if (ranges.some(([min, max]) => desired >= min && desired <= max)) return desired;
  const above = (limit = Infinity) => {
    const mins = ranges.map(([min]) => min).filter((min) => min > desired && min <= limit);
    return mins.length ? Math.min(...mins) : null;
  };
  const below = () => {
    const maxes = ranges.map(([, max]) => max).filter((max) => max < desired);
    return maxes.length ? Math.max(...maxes) : null;
  };
  if (desired >= 400 && desired <= 500) return above(500) ?? below() ?? above();
  if (desired < 400) return below() ?? above();
  return above() ?? below();
}

// Faces d'une famille (mêmes descripteurs, plages Unicode différentes) retenues pour une graisse et
// un style : le style d'abord (italique, sinon oblique, sinon droit), puis la graisse.
// faces : [{ weight: [min, max], style: 'normal' | 'italic' | 'oblique', … }].
export function matchFaces(faces, weight, italic) {
  const order = italic ? ['italic', 'oblique', 'normal'] : ['normal', 'oblique', 'italic'];
  for (const style of order) {
    const pool = faces.filter((face) => face.style === style);
    if (!pool.length) continue;
    const chosen = pickWeight(
      pool.map((face) => face.weight),
      weight,
    );
    return pool.filter((face) => chosen >= face.weight[0] && chosen <= face.weight[1]);
  }
  return [];
}

// Rayons des quatre coins (haut-gauche, haut-droit, bas-droit, bas-gauche) en px, réduits comme le fait
// CSS quand leur somme dépasse un côté. values : border-*-radius calculés (« 50% », « 3px », « 4px 8px »).
export function resolveRadii(values, width, height) {
  const radii = values.map((value) => {
    const [h, v = h] = String(value || '0')
      .trim()
      .split(/\s+/);
    const len = (part, size) => (part.endsWith('%') ? (parseFloat(part) * size) / 100 : parseFloat(part) || 0);
    return [Math.max(0, len(h, width)), Math.max(0, len(v, height))];
  });
  if (radii.every(([rx, ry]) => rx <= 0 || ry <= 0)) return null;
  return fitRadii(radii, width, height).map(([rx, ry]) => (rx > 0 && ry > 0 ? [rx, ry] : [0, 0]));
}

// Rayons [[rx, ry] × 4] réduits ensemble quand deux coins voisins se chevauchent sur un côté d'une
// boîte width × height, comme en CSS (un rond reste un rond une fois la boîte calée au pixel).
export function fitRadii(radii, width, height) {
  if (!radii) return null;
  const [tl, tr, br, bl] = radii;
  const ratios = [
    width / (tl[0] + tr[0]),
    width / (bl[0] + br[0]),
    height / (tl[1] + bl[1]),
    height / (tr[1] + br[1]),
  ].filter(Number.isFinite);
  const f = Math.min(1, ...ratios);
  return f < 1 ? radii.map(([rx, ry]) => [rx * f, ry * f]) : radii;
}

// Rayons intérieurs (bord intérieur d'une bordure, zone de rognage d'un overflow) : chaque rayon
// diminue de l'épaisseur des bordures adjacentes. widths : [haut, droite, bas, gauche].
export function innerRadii(radii, [top, right, bottom, left]) {
  if (!radii) return null;
  const [tl, tr, br, bl] = radii;
  const inner = [
    [tl[0] - left, tl[1] - top],
    [tr[0] - right, tr[1] - top],
    [br[0] - right, br[1] - bottom],
    [bl[0] - left, bl[1] - bottom],
  ].map(([rx, ry]) => (rx > 0 && ry > 0 ? [rx, ry] : [0, 0]));
  return inner.some(([rx]) => rx > 0) ? inner : null;
}

// text-transform appliqué à un caractère (« capitalize » : en début de mot seulement).
export function transformText(ch, transform, lang, wordStart = false) {
  if (transform === 'uppercase' || (transform === 'capitalize' && wordStart)) return ch.toLocaleUpperCase(lang || undefined);
  if (transform === 'lowercase') return ch.toLocaleLowerCase(lang || undefined);
  return ch;
}

// Espaces (séparateurs Unicode « Zs ») : remplacées par une espace ordinaire quand la police n'a pas
// leur glyphe (U+202F dans Inter, par exemple) ; leur position vient de l'aperçu de toute façon.
export const isSpaceSeparator = (codePoint) =>
  codePoint === 0x20 ||
  codePoint === 0xa0 ||
  codePoint === 0x1680 ||
  (codePoint >= 0x2000 && codePoint <= 0x200a) ||
  codePoint === 0x202f ||
  codePoint === 0x205f ||
  codePoint === 0x3000;

// Caractères sans dessin : ni écrits ni comptés comme manquants (espace sans chasse, trait d'union
// conditionnel, marques de direction, sélecteurs de variante…).
export const isInvisibleChar = (codePoint) =>
  codePoint < 0x20 ||
  (codePoint >= 0x7f && codePoint < 0xa0) ||
  codePoint === 0xad ||
  (codePoint >= 0x200b && codePoint <= 0x200f) ||
  (codePoint >= 0x2028 && codePoint <= 0x202e) ||
  (codePoint >= 0x2060 && codePoint <= 0x2064) ||
  (codePoint >= 0xfe00 && codePoint <= 0xfe0f) ||
  codePoint === 0xfeff;

// Caractères des polices standard du PDF (Helvetica, Times : jeu Windows-1252).
const WIN_ANSI_EXTRA = new Set([
  0x152, 0x153, 0x160, 0x161, 0x178, 0x17d, 0x17e, 0x192, 0x2c6, 0x2dc, 0x2013, 0x2014, 0x2018, 0x2019, 0x201a, 0x201c,
  0x201d, 0x201e, 0x2020, 0x2021, 0x2022, 0x2026, 0x2030, 0x2039, 0x203a, 0x20ac, 0x2122,
]);
export const inWinAnsi = (codePoint) =>
  (codePoint >= 0x20 && codePoint <= 0x7e) || (codePoint >= 0xa0 && codePoint <= 0xff) || WIN_ANSI_EXTRA.has(codePoint);
