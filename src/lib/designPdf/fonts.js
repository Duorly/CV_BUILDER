// Polices du PDF design direct : celles que le navigateur utilise pour l'aperçu.
//
// Les @font-face de la page (polices livrées avec l'app, src/fonts.js) sont lues dans les feuilles
// de style ; pour chaque caractère, la face retenue suit les règles de CSS : première famille de la
// liste qui a le caractère (plages unicode-range, puis glyphe présent), graisse et style les plus
// proches. Le fichier WOFF de la face est téléchargé (même origine) et intégré au PDF en sous-ensemble
// TrueType. Le WOFF2, que fontkit sait lire mais pas réduire en sous-ensemble, est écarté.
// Les familles du système (Helvetica, Arial, Georgia…) deviennent les polices standard du PDF
// (Helvetica, Times), limitées au jeu Windows-1252.

import {
  inRanges,
  inWinAnsi,
  isSpaceSeparator,
  matchFaces,
  parseFontFamilies,
  parseUnicodeRange,
  parseWeightRange,
} from './css';

const SYSTEM_FAMILIES = {
  helvetica: 'sans',
  'helvetica neue': 'sans',
  arial: 'sans',
  'sans-serif': 'sans',
  'system-ui': 'sans',
  '-apple-system': 'sans',
  'segoe ui': 'sans',
  georgia: 'serif',
  'times new roman': 'serif',
  times: 'serif',
  serif: 'serif',
};
// Familles que la police standard reproduit telle quelle (Arial a les chasses d'Helvetica).
const SAME_AS_STANDARD = new Set([
  'helvetica',
  'helvetica neue',
  'arial',
  'sans-serif',
  'system-ui',
  '-apple-system',
  'segoe ui',
  'times new roman',
  'times',
  'serif',
]);
const STANDARD_NAMES = {
  sans: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'],
  serif: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'],
};
export const STANDARD_FONT_FAMILIES = { sans: 'Helvetica', serif: 'Times' };

const BOLD = 600;

// « url("…woff2") format("woff2"), url("…woff") format("woff") » → URL absolue du WOFF, TTF ou OTF.
export function fontFileUrl(src, base) {
  const re = /url\(\s*(['"]?)(.*?)\1\s*\)(?:\s*format\(\s*(['"]?)(.*?)\3\s*\))?/gi;
  for (const [, , url, , format = ''] of String(src || '').matchAll(re)) {
    const kind = (format || url.split(/[?#]/)[0].split('.').pop() || '').toLowerCase();
    if (/^(woff|truetype|opentype|ttf|otf)$/.test(kind)) {
      try {
        return new URL(url, base).href;
      } catch {
        // URL illisible : face ignorée.
      }
    }
  }
  return null;
}

// Faces déclarées par les feuilles de style de la page : Map(famille en minuscules → [face]).
// face : { family, weight: [min, max], style, ranges, url, order }.
export function fontFaceIndex(doc = document) {
  const index = new Map();
  let order = 0;
  const visit = (rules, base) => {
    for (const rule of rules) {
      if (rule.type === 5 /* CSSRule.FONT_FACE_RULE */) {
        const style = rule.style;
        const family = parseFontFamilies(style.getPropertyValue('font-family'))[0];
        const url = fontFileUrl(style.getPropertyValue('src'), base);
        if (!family || !url) continue;
        const slope = style.getPropertyValue('font-style').trim().split(/\s+/)[0] || 'normal';
        const face = {
          family,
          weight: parseWeightRange(style.getPropertyValue('font-weight')),
          style: slope === 'italic' || slope === 'oblique' ? slope : 'normal',
          ranges: parseUnicodeRange(style.getPropertyValue('unicode-range')),
          url,
          order: (order += 1),
        };
        const key = family.toLowerCase();
        if (!index.has(key)) index.set(key, []);
        index.get(key).push(face);
      } else if (rule.cssRules) {
        if (rule.media?.mediaText && !doc.defaultView?.matchMedia(rule.media.mediaText).matches) continue;
        visit(rule.cssRules, base);
      }
    }
  };
  for (const sheet of doc.styleSheets) {
    if (sheet.disabled) continue;
    let rules;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // feuille d'une autre origine
    }
    if (rules) visit(rules, sheet.href || doc.baseURI);
  }
  return index;
}

// Fichiers de police déjà lus, d'un PDF à l'autre : Map(url → Promise<police fontkit>).
const fontFiles = new Map();

// fontkit 2 lit la boîte d'un glyphe TrueType sans vérifier qu'il a un contour : pour un glyphe vide
// placé en dernier dans le fichier (l'espace insécable d'IBM Plex Serif), il lit hors du fichier et
// échoue. Un glyphe vide a une boîte nulle. Correctif posé une fois sur la classe des glyphes TrueType.
const GUARDED = Symbol('designPdf.emptyGlyphGuard');
export function guardEmptyGlyphs(font) {
  if (!font?.loca?.offsets || !font.numGlyphs) return font;
  const proto = Object.getPrototypeOf(font.getGlyph(0));
  if (!proto || proto[GUARDED] || typeof proto._getCBox !== 'function') return font;
  const read = proto._getCBox;
  proto._getCBox = function guardedCBox(internal) {
    const offsets = this._font?.loca?.offsets;
    if (offsets && offsets[this.id] === offsets[this.id + 1]) {
      const Box = this._font.bbox.constructor;
      return Object.freeze(new Box(0, 0, 0, 0));
    }
    return read.call(this, internal);
  };
  proto[GUARDED] = true;
  return font;
}

export function loadFontFile(url, createFont) {
  if (!fontFiles.has(url)) {
    const promise = fetch(url)
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.arrayBuffer();
      })
      .then((buffer) => createFont(new Uint8Array(buffer)));
    // Un échec (réseau coupé) n'est pas retenu : le prochain essai relit le fichier.
    promise.catch(() => fontFiles.delete(url));
    fontFiles.set(url, promise);
  }
  return fontFiles.get(url);
}

// Résolution des faces, caractère par caractère, mémorisée.
// index : fontFaceIndex() ; load(url) → Promise<police fontkit>.
// style : { key, families, weight, italic, synthesis: { weight, style } } (capture.js).
// resolve(style, codePoint) → { face, codePoint } (codePoint remplacé par une espace ordinaire si la police
// n'a pas cette espace) ou null si aucune police du PDF ne peut écrire le caractère.
// face : { fontKey, kind: 'embedded' | 'standard', font (fontkit) | name (police standard),
//          syntheticBold, syntheticItalic, substitute: null | { from, to } }.
export function createFontResolver({ index, load }) {
  const memo = new Map();

  // Gras et italique synthétisés comme dans Chrome pour une police web : la face retenue n'atteint pas
  // le gras (600) demandé, ou elle est droite alors que l'italique est demandé (font-synthesis).
  const embedded = (entry, font, style) => ({
    fontKey: entry.url,
    kind: 'embedded',
    font,
    syntheticBold: Boolean(style.synthesis?.weight) && style.weight >= BOLD && entry.weight[1] < BOLD,
    syntheticItalic: Boolean(style.synthesis?.style) && style.italic && entry.style === 'normal',
    substitute: null,
  });

  const standard = (generic, name, style) => {
    const fontName = STANDARD_NAMES[generic][(style.weight >= BOLD ? 1 : 0) + (style.italic ? 2 : 0)];
    return {
      fontKey: fontName,
      kind: 'standard',
      name: fontName,
      syntheticBold: false,
      syntheticItalic: false,
      substitute: SAME_AS_STANDARD.has(name.toLowerCase()) ? null : { from: name, to: STANDARD_FONT_FAMILIES[generic] },
    };
  };

  const find = async (style, codePoint) => {
    for (const name of style.families) {
      const family = name.toLowerCase();
      const declared = index.get(family);
      if (declared?.length) {
        const set = matchFaces(declared, style.weight, style.italic)
          .filter((face) => inRanges(face.ranges, codePoint))
          .sort((a, b) => b.order - a.order);
        for (const entry of set) {
          const font = await load(entry.url);
          if (font?.hasGlyphForCodePoint(codePoint)) return embedded(entry, font, style);
        }
        continue;
      }
      const generic = SYSTEM_FAMILIES[family];
      if (generic && inWinAnsi(codePoint)) return standard(generic, name, style);
    }
    return null;
  };

  return function resolve(style, codePoint) {
    const key = `${style.key}|${codePoint}`;
    if (!memo.has(key)) {
      memo.set(
        key,
        (async () => {
          const face = await find(style, codePoint);
          if (face) return { face, codePoint };
          if (codePoint !== 0x20 && isSpaceSeparator(codePoint)) {
            const space = await find(style, 0x20);
            if (space) return { face: space, codePoint: 0x20 };
          }
          return null;
        })(),
      );
    }
    return memo.get(key);
  };
}
