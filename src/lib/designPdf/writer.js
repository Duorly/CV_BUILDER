// Écriture du PDF design direct avec pdfkit, à partir du relevé de capture.js.
//
// Une page A4 par page de l'aperçu ; sur chaque page, comme à l'impression (lib/printPages.js) : le fond
// de la colonne sur toute la hauteur, puis, pour chaque fenêtre de colonne, la tranche du document qui
// lui revient, rognée à la fenêtre. Une ligne de texte, une image, une icône ou un élément vide va sur
// la page qui contient son milieu ; un élément avec contenu (fond, bordure) sur chaque page qu'il touche.
//
// Le texte est écrit glyphe par glyphe à la position relevée dans l'aperçu (opérateur TJ) : mêmes
// coupures de ligne, même justification, même approche que le navigateur, avec les vraies espaces
// entre les mots pour l'extraction du texte. Ligatures désactivées : un glyphe par caractère, donc
// chaque caractère à sa place et le texte extrait sans « ﬁ ».
// Unités : px CSS (la page est mise à l'échelle 72 / 96 au début de chaque page).
// Comme Chrome à l'impression, les boîtes (fonds, bordures, rognages, images, icônes) et les lignes de
// base du texte sont calées sur le pixel CSS entier de la page : mêmes bords nets, au même endroit.

import PDFDocument, { registerStdFonts } from 'pdfkit';
import Helvetica from 'pdfkit/standard-fonts/Helvetica';
import HelveticaBold from 'pdfkit/standard-fonts/HelveticaBold';
import HelveticaBoldOblique from 'pdfkit/standard-fonts/HelveticaBoldOblique';
import HelveticaOblique from 'pdfkit/standard-fonts/HelveticaOblique';
import TimesBold from 'pdfkit/standard-fonts/TimesBold';
import TimesBoldItalic from 'pdfkit/standard-fonts/TimesBoldItalic';
import TimesItalic from 'pdfkit/standard-fonts/TimesItalic';
import TimesRoman from 'pdfkit/standard-fonts/TimesRoman';
import { fitRadii } from './css';

registerStdFonts(
  Helvetica,
  HelveticaBold,
  HelveticaOblique,
  HelveticaBoldOblique,
  TimesRoman,
  TimesBold,
  TimesItalic,
  TimesBoldItalic,
);

const PT_PER_PX = 72 / 96;
const EPS = 0.5;
// Ligatures désactivées (un glyphe par caractère) ; crénage et le reste des réglages de la police conservés.
const FEATURES = { liga: false, clig: false, dlig: false, hlig: false };
// Italique simulé : même inclinaison que Chrome (Skia), 1/4.
const SYNTHETIC_SKEW = 0.25;
// Soulignement des polices standard (métriques AFM d'Helvetica et de Times, pour 1000).
const STANDARD_UNDERLINE = { position: -100, thickness: 50 };
// Poignées d'une courbe de Bézier qui suit un arc de 45° : 4/3 × tan(45° / 4), en fraction du rayon.
const ARC_45 = (4 / 3) * Math.tan(Math.PI / 16);

// Nombre pour le flux PDF : 3 décimales, jamais « -0 » ni notation exponentielle.
export function num(value) {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) || Math.abs(rounded) < 0.0005 ? '0' : String(rounded);
}

// ── Appartenance aux fenêtres ────────────────────────────────────────────

const overlaps = (r, w) => r.bottom > w.y0 + EPS && r.top < w.y1 - EPS && r.right > w.x0 + EPS && r.left < w.x1 - EPS;

export const centerIn = (r, w) => {
  const y = (r.top + r.bottom) / 2;
  const x = (r.left + r.right) / 2;
  return y >= w.y0 && y < w.y1 && x >= w.x0 && x < w.x1;
};

export const belongsTo = (item, win) => (item.rule === 'clip' ? overlaps(item.rect, win) : centerIn(item.rect, win));

// ── Calage au pixel ──────────────────────────────────────────────────────

// Position CSS telle que Chrome la retient (« LayoutUnit » : 1/64 de px, tronqué).
export const layoutUnit = (value) => Math.trunc(value * 64) / 64;

// Calage sur la page d'une tranche dont le document commence à `offset` (px) : coordonnées du document
// arrondies au pixel entier de la page. Horizontalement, le document commence au bord de la page.
export function pageSnap(offset) {
  const y = (value) => Math.round(value + offset) - offset;
  const x = (value) => Math.round(value);
  const rect = (r) => ({ left: x(r.left), top: y(r.top), right: x(r.right), bottom: y(r.bottom) });
  return { x, y, rect };
}

// ── Glyphes ──────────────────────────────────────────────────────────────

// Commandes TJ d'une suite de glyphes : chaque premier glyphe d'un caractère est replacé à la position
// relevée dans l'aperçu (décalage en millièmes de corps), les autres suivent leur chasse.
// glyphs : [{ hex, advance (chasse dans le PDF, px), xAdvance (avec crénage, px), left (px) | null }].
export function glyphCommands(glyphs, start, size) {
  const parts = [];
  let pending = '';
  let pen = start;
  let natural = start;
  for (const glyph of glyphs) {
    const target = glyph.left ?? natural;
    const delta = target - pen;
    if (Math.abs(delta) > 0.01) {
      if (pending) parts.push(`<${pending}>`);
      pending = '';
      parts.push(num((-delta * 1000) / size));
      pen = target;
    }
    pending += glyph.hex;
    pen += glyph.advance;
    natural = target + glyph.xAdvance;
  }
  if (pending) parts.push(`<${pending}>`);
  return parts.join(' ');
}

// Police du PDF d'une face (fonts.js), créée une fois par document. Chaque fichier a sa propre police
// (pdfkit en réunirait deux de même nom, comme les sous-ensembles latin et latin-ext d'une famille).
function pdfFontFor(doc, face, registry) {
  if (registry.has(face.fontKey)) return registry.get(face.fontKey);
  if (face.kind === 'embedded') {
    doc.registerFont(face.fontKey, face.font);
    const name = face.font.postscriptName;
    const same = name ? doc._fontFamilies[name] : null;
    if (same) delete doc._fontFamilies[name];
    doc.font(face.fontKey);
    if (same) doc._fontFamilies[name] = same;
    // Espace ordinaire d'abord : un glyphe partagé (espace et espace insécable) s'extrait en U+0020.
    doc._font.encode(' ', FEATURES);
  } else {
    doc.font(face.name);
  }
  registry.set(face.fontKey, doc._font);
  return doc._font;
}

const faceKey = (face) => `${face.fontKey}|${face.syntheticBold ? 'b' : ''}|${face.syntheticItalic ? 'i' : ''}`;

// Épaisseur du gras simulé (Skia) : 1/24 du corps jusqu'à 9 px, 1/32 à partir de 36 px.
const fakeBoldWidth = (size) => {
  const t = Math.min(1, Math.max(0, (size - 9) / 27));
  return size * (1 / 24 + t * (1 / 32 - 1 / 24));
};

const setFill = (doc, color) => doc.fillColor(color.slice(0, 3), color[3]);
const setStroke = (doc, color) => doc.strokeColor(color.slice(0, 3), color[3]);

// Mots et espaces d'une suite de caractères : [[premier, dernier]] (indices), une espace seule à la fois.
export function wordSpans(chars) {
  const spans = [];
  chars.forEach((char, i) => {
    const space = !char.out.trim();
    const open = spans[spans.length - 1];
    if (!space && open && !open.space) open[1] = i;
    else spans.push(Object.assign([i, i], { space }));
  });
  return spans.map(([first, last]) => [first, last]);
}

function drawRun(doc, run, item, style, registry, snap) {
  const { face } = run;
  const font = pdfFontFor(doc, face, registry);
  const text = run.chars.map((c) => c.out).join('');
  const [encoded, positions] = face.kind === 'embedded' ? font.encode(text, FEATURES) : font.encode(text);
  if (!encoded.length) return;
  // Un glyphe par point de code : le premier glyphe de chaque caractère reçoit sa position.
  const counts = run.chars.map((c) => Array.from(c.out).length);
  const aligned = encoded.length === counts.reduce((sum, n) => sum + n, 0);
  const lefts = [];
  if (aligned) counts.forEach((n, i) => lefts.push(run.chars[i].left, ...Array(n - 1).fill(null)));
  else lefts.push(run.chars[0].left);
  const size = style.size;
  const scale = size / 1000;
  const spacing = item.letterSpacing;
  const glyphs = encoded.map((hex, i) => ({
    hex,
    advance: positions[i].advanceWidth * scale + spacing,
    xAdvance: positions[i].xAdvance * scale + spacing,
    left: lefts[i] ?? null,
  }));
  // Premier glyphe de chaque caractère (un caractère peut en donner plusieurs).
  let next = 0;
  const starts = counts.map((n) => {
    next += n;
    return next - n;
  });
  const wordGlyphs = (first, last) => glyphs.slice(starts[first], starts[last] + counts[last]);
  if (aligned && face.kind === 'embedded' && item.roundedChars) {
    // Safari arrondit au pixel la position relevée de chaque caractère, ce qui ferait danser les lettres :
    // dans un mot, elles suivent alors les chasses de la police (crénage compris) à partir de la position
    // du mot. Un mot qui s'écarte trop de ces chasses garde la position relevée de chaque caractère.
    // Ailleurs (Chrome), chaque caractère reste à la position relevée, celle où le navigateur le dessine :
    // Chrome sous Linux, par exemple, arrondit les chasses des polices web au pixel.
    const tolerance = Math.max(1.5, 0.12 * size);
    for (const [first, last] of wordSpans(run.chars)) {
      let pen = run.chars[first].left;
      let drift = 0;
      for (let c = first; c <= last; c += 1) {
        drift = Math.max(drift, Math.abs(run.chars[c].left - pen));
        pen = wordGlyphs(c, c).reduce((sum, g) => sum + g.xAdvance, pen);
      }
      if (drift <= tolerance) for (let c = first + 1; c <= last; c += 1) glyphs[starts[c]].left = null;
    }
  }
  const x = run.chars[0].left;
  const baseline = snap.y(item.top + style.baseline);

  if (doc.page.fonts[font.id] == null) doc.page.fonts[font.id] = font.ref();
  doc.save();
  setFill(doc, item.color);
  if (face.syntheticBold) {
    setStroke(doc, item.color);
    doc.lineWidth(fakeBoldWidth(size));
    doc.lineJoin('round');
  }
  doc.addContent('BT');
  // Repère du texte : y vers le haut (la page est en y vers le bas), incliné pour l'italique simulé.
  const matrix = (left) => `1 0 ${face.syntheticItalic ? SYNTHETIC_SKEW : 0} -1 ${num(left)} ${num(baseline)} Tm`;
  doc.addContent(`/${font.id} ${num(size)} Tf`);
  doc.addContent(`${face.syntheticBold ? 2 : 0} Tr`);
  doc.addContent(`${num(spacing)} Tc`);
  if (face.kind === 'standard' && aligned) {
    // Police standard du PDF, aux chasses un peu (Helvetica) ou très (Times pour Georgia) différentes de
    // celles de la police de l'aperçu : chaque mot commence à sa place et s'étire ou se resserre à sa
    // largeur dans l'aperçu (Tz), sans trou entre ses lettres, que l'extraction du texte prendrait pour
    // des espaces.
    for (const [first, last] of wordSpans(run.chars)) {
      const natural = wordGlyphs(first, last).reduce((sum, g) => sum + g.advance, 0);
      const width = run.chars[last].right - run.chars[first].left;
      const stretch = natural > 0 && width > 0 ? Math.min(2, Math.max(0.5, width / natural)) : 1;
      doc.addContent(matrix(run.chars[first].left));
      doc.addContent(`${num(stretch * 100)} Tz`);
      doc.addContent(`[<${wordGlyphs(first, last).map((g) => g.hex).join('')}>] TJ`);
    }
  } else {
    doc.addContent(matrix(x));
    doc.addContent(`[${glyphCommands(glyphs, x, size)}] TJ`);
  }
  doc.addContent('ET');
  doc.restore();
}

function underlineMetrics(face, size) {
  if (face.kind === 'embedded') {
    const { underlinePosition, underlineThickness, unitsPerEm } = face.font;
    if (unitsPerEm && underlineThickness) {
      return { offset: (-underlinePosition * size) / unitsPerEm, thickness: (underlineThickness * size) / unitsPerEm };
    }
  }
  return { offset: (-STANDARD_UNDERLINE.position * size) / 1000, thickness: (STANDARD_UNDERLINE.thickness * size) / 1000 };
}

function drawText(doc, item, style, registry, snap) {
  const runs = [];
  let run = null;
  for (const char of item.chars) {
    if (!char.face) {
      run = null; // caractère qu'aucune police du PDF n'a : omis (signalé par la fenêtre Télécharger)
      continue;
    }
    const key = faceKey(char.face);
    if (!run || run.key !== key) {
      run = { key, face: char.face, chars: [] };
      runs.push(run);
    }
    run.chars.push(char);
  }
  for (const r of runs) drawRun(doc, r, item, style, registry, snap);

  const decoration = item.decoration;
  const shown = item.chars.filter((c) => c.face && c.out.trim());
  if (!decoration?.color || !shown.length) return;
  const { offset, thickness } = underlineMetrics(shown[0].face, style.size);
  const left = shown[0].left;
  const right = shown[shown.length - 1].right;
  doc.save();
  setFill(doc, decoration.color);
  doc.rect(left, snap.y(item.top + style.baseline) + offset, right - left, Math.max(0.75, thickness)).fill();
  doc.restore();
}

// ── Boîtes ───────────────────────────────────────────────────────────────

// Chemin d'un rectangle aux coins arrondis (rayons elliptiques, ordre CSS : haut-gauche, haut-droit,
// bas-droit, bas-gauche ; null : coins droits).
function boxPath(doc, rect, cornerRadii) {
  const x = rect.left;
  const y = rect.top;
  const w = rect.right - rect.left;
  const h = rect.bottom - rect.top;
  const radii = fitRadii(cornerRadii, w, h);
  if (!radii) {
    doc.rect(x, y, w, h);
    return;
  }
  const [[tlx, tly], [trx, try_], [brx, bry], [blx, bly]] = radii;
  doc.moveTo(x + tlx, y);
  doc.lineTo(x + w - trx, y);
  corner(doc, x + w - trx, y + try_, trx, try_, -90);
  doc.lineTo(x + w, y + h - bry);
  corner(doc, x + w - brx, y + h - bry, brx, bry, 0);
  doc.lineTo(x + blx, y + h);
  corner(doc, x + blx, y + h - bly, blx, bly, 90);
  doc.lineTo(x, y + tly);
  corner(doc, x + tlx, y + tly, tlx, tly, 180);
  doc.closePath();
}

// Quart d'ellipse de centre (cx, cy) à partir de l'angle `from` (degrés, y vers le bas), en deux courbes
// de 45° comme Chrome : un petit rond (puce de 5 px) garde sa rondeur dans les lecteurs qui découpent
// chaque courbe en quelques segments.
function corner(doc, cx, cy, rx, ry, from) {
  if (!rx || !ry) return;
  const point = (deg) => {
    const a = (deg * Math.PI) / 180;
    return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a), dx: -rx * Math.sin(a), dy: ry * Math.cos(a) };
  };
  for (const start of [from, from + 45]) {
    const p0 = point(start);
    const p3 = point(start + 45);
    const [c1x, c1y] = [p0.x + ARC_45 * p0.dx, p0.y + ARC_45 * p0.dy];
    const [c2x, c2y] = [p3.x - ARC_45 * p3.dx, p3.y - ARC_45 * p3.dy];
    doc.bezierCurveTo(c1x, c1y, c2x, c2y, p3.x, p3.y);
  }
}

function drawBox(doc, item, snap) {
  const { background, borders } = item;
  const rect = snap.rect(item.rect);
  const radii = fitRadii(item.radii, rect.right - rect.left, rect.bottom - rect.top);
  if (background) {
    doc.save();
    boxPath(doc, rect, radii);
    setFill(doc, background);
    doc.fill();
    doc.restore();
  }
  if (!borders) return;
  const [top, right, bottom, left] = borders;
  const same = (a, b) => a && b && a.width === b.width && a.color.join() === b.color.join();
  doc.save();
  if (radii && same(top, right) && same(top, bottom) && same(top, left)) {
    // Bordure régulière d'une boîte arrondie : anneau entre le bord extérieur et le bord intérieur.
    const w = top.width;
    const inner = { left: rect.left + w, top: rect.top + w, right: rect.right - w, bottom: rect.bottom - w };
    const innerRadii = radii.map(([rx, ry]) => (rx > w && ry > w ? [rx - w, ry - w] : [0, 0]));
    boxPath(doc, rect, radii);
    if (inner.right > inner.left && inner.bottom > inner.top) {
      boxPath(doc, inner, innerRadii.some(([rx]) => rx) ? innerRadii : null);
    }
    setFill(doc, top.color);
    doc.fill('even-odd');
  } else {
    const width = rect.right - rect.left;
    const height = rect.bottom - rect.top;
    const strips = [
      top && [rect.left, rect.top, width, top.width, top.color],
      bottom && [rect.left, rect.bottom - bottom.width, width, bottom.width, bottom.color],
      left && [rect.left, rect.top, left.width, height, left.color],
      right && [rect.right - right.width, rect.top, right.width, height, right.color],
    ].filter(Boolean);
    for (const [x, y, w, h, color] of strips) {
      setFill(doc, color);
      doc.rect(x, y, w, h).fill();
    }
  }
  doc.restore();
}

// ── Images et icônes ─────────────────────────────────────────────────────

// Image au format que pdfkit lit (JPEG, PNG) : celle de l'aperçu telle quelle, sinon redessinée en PNG.
function imageSource(item) {
  if (/^data:image\/(jpeg|jpg|png);base64,/i.test(item.src)) return item.src;
  const img = item.element;
  const canvas = img.ownerDocument.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext('2d').drawImage(img, 0, 0);
  return canvas.toDataURL('image/png');
}

function drawImage(doc, item, snap) {
  let src;
  try {
    src = imageSource(item);
  } catch (error) {
    console.warn('Image non reprise dans le PDF', error);
    return;
  }
  doc.save();
  boxPath(doc, snap.rect(item.clip.rect), item.clip.radii);
  doc.clip();
  const dest = snap.rect({
    left: item.dest.left,
    top: item.dest.top,
    right: item.dest.left + item.dest.width,
    bottom: item.dest.top + item.dest.height,
  });
  doc.image(src, dest.left, dest.top, { width: dest.right - dest.left, height: dest.bottom - dest.top });
  doc.restore();
}

function tracePoints(doc, points, close) {
  const values = points
    .trim()
    .split(/[\s,]+/)
    .map(Number)
    .filter(Number.isFinite);
  if (values.length < 4) return false;
  doc.moveTo(values[0], values[1]);
  for (let i = 2; i + 1 < values.length; i += 2) doc.lineTo(values[i], values[i + 1]);
  if (close) doc.closePath();
  return true;
}

function traceShape(doc, shape) {
  const g = shape.geometry;
  switch (shape.tag) {
    case 'path':
      if (!shape.d.trim()) return false;
      doc.path(shape.d);
      return true;
    case 'circle':
      if (g.r <= 0) return false;
      doc.circle(g.cx, g.cy, g.r);
      return true;
    case 'ellipse':
      if (g.rx <= 0 || g.ry <= 0) return false;
      doc.ellipse(g.cx, g.cy, g.rx, g.ry);
      return true;
    case 'rect': {
      if (g.width <= 0 || g.height <= 0) return false;
      const r = Math.min(g.rx || g.ry, g.width / 2, g.height / 2);
      if (r > 0) doc.roundedRect(g.x, g.y, g.width, g.height, r);
      else doc.rect(g.x, g.y, g.width, g.height);
      return true;
    }
    case 'line':
      doc.moveTo(g.x1, g.y1).lineTo(g.x2, g.y2);
      return true;
    case 'polyline':
      return tracePoints(doc, shape.points, false);
    case 'polygon':
      return tracePoints(doc, shape.points, true);
    default:
      return false;
  }
}

function drawSvg(doc, item, snap) {
  doc.save();
  doc.translate(snap.x(item.rect.left), snap.y(item.rect.top));
  for (const shape of item.shapes) {
    const fill = shape.tag === 'line' ? null : shape.fill;
    const stroke = shape.stroke && shape.strokeWidth > 0 ? shape.stroke : null;
    if (!fill && !stroke) continue;
    doc.save();
    doc.transform(...shape.matrix);
    if (traceShape(doc, shape)) {
      if (fill) setFill(doc, fill);
      if (stroke) {
        setStroke(doc, stroke);
        doc.lineWidth(shape.strokeWidth);
        doc.lineCap(/^(round|square)$/.test(shape.lineCap) ? shape.lineCap : 'butt');
        doc.lineJoin(/^(round|bevel)$/.test(shape.lineJoin) ? shape.lineJoin : 'miter');
      }
      if (fill && stroke) doc.fillAndStroke(null, null, shape.fillRule);
      else if (fill) doc.fill(shape.fillRule);
      else doc.stroke();
    }
    doc.restore();
  }
  doc.restore();
}

// ── Document ─────────────────────────────────────────────────────────────

function drawItem(doc, item, styles, registry, snap) {
  if (item.clips?.length) {
    doc.save();
    for (const clip of item.clips) {
      boxPath(doc, snap.rect(clip.rect), clip.radii);
      doc.clip();
    }
  }
  if (item.kind === 'box') drawBox(doc, item, snap);
  else if (item.kind === 'text') drawText(doc, item, styles.get(item.style), registry, snap);
  else if (item.kind === 'image') drawImage(doc, item, snap);
  else if (item.kind === 'svg') drawSvg(doc, item, snap);
  if (item.clips?.length) doc.restore();
}

// Écrit le PDF. capture : captureDesign() dont chaque caractère porte sa face (char.face, char.out ;
// index.js). meta : { title, author, subject, lang }. → Promise<Blob>.
export function writeDesignPdf(capture, meta = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      autoFirstPage: false,
      compress: true,
      displayTitle: Boolean(meta.title),
      lang: meta.lang || undefined,
      info: {
        ...(meta.title ? { Title: meta.title } : {}),
        ...(meta.author ? { Author: meta.author } : {}),
        ...(meta.subject ? { Subject: meta.subject } : {}),
        Creator: 'CV Builder',
        Producer: 'CV Builder',
      },
    });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk)));
    doc.on('end', () => resolve(new Blob(chunks, { type: 'application/pdf' })));
    doc.on('error', reject);
    try {
      const styles = new Map(capture.styles.map((style) => [style.key, style]));
      const registry = new Map();
      for (const windows of capture.pages) {
        doc.addPage({ size: 'A4', margin: 0 });
        doc.save();
        doc.scale(PT_PER_PX);
        if (capture.band) drawBox(doc, capture.band, pageSnap(0));
        for (const win of windows) {
          if (win.y1 - win.y0 <= EPS) continue;
          doc.save();
          const bottom = win.pageY + win.y1 - win.y0;
          const frame = pageSnap(0).rect({ left: win.x0, top: win.pageY, right: win.x1, bottom });
          doc.rect(frame.left, frame.top, frame.right - frame.left, frame.bottom - frame.top).clip();
          // Repère de l'aperçu : la tranche [y0, y1) de la colonne commence à pageY sur la page.
          const offset = win.pageY - win.y0;
          doc.translate(0, offset);
          // Décalage de la tranche à l'impression : fenêtre placée à pageY, copie du document à -y0
          // (lib/printPages.js), chacun arrondi par Chrome au 1/64 de px.
          const snap = pageSnap(layoutUnit(win.pageY) + layoutUnit(-win.y0));
          for (const item of capture.items) if (belongsTo(item, win)) drawItem(doc, item, styles, registry, snap);
          for (const link of capture.links) {
            if (!centerIn(link.rect, win)) continue;
            const { left, top, right, bottom } = link.rect;
            doc.link(left, top, right - left, bottom - top, link.href);
          }
          doc.restore();
        }
        doc.restore();
      }
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}
