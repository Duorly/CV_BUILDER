// Relevé d'un CV en couleur affiché (.resume-container) pour le PDF design direct.
//
// Le PDF reprend exactement la mise en page du navigateur : mêmes pages que l'impression
// (paginateDesign / pageWindows, lib/pageGeometry.js), et, sur chaque page, ce que montrerait la
// fenêtre imprimée de chaque colonne (lib/printPages.js). Ce module lit le document une fois :
//   - les fonds, bordures et coins arrondis de chaque élément, et de ses pseudo-éléments ::before /
//     ::after (puces, filets), relevés dans une copie où ils deviennent de vrais éléments ;
//   - le texte, caractère par caractère : position de chacun dans l'aperçu, ligne par ligne, avec sa
//     police, sa taille, sa couleur ; la ligne de base vient d'une sonde par style ;
//   - les images (photo), les icônes SVG et les liens.
// Positions en px CSS, relatives au coin haut gauche du document. Ce qui est rogné à l'écran
// (libellés réservés aux lecteurs d'écran, .resume-sr-only) n'est pas relevé : Chrome ne
// l'imprime pas non plus.
// Comme à l'impression, la page est blanche et le fond de la colonne est .print-sidebar-bg, sur toute
// la hauteur de chaque page : le fond propre du document et ses pseudo-éléments (décor de l'aperçu)
// ne sont pas repris.

import {
  ELEMENT_NODE,
  MEASURE_SKIP,
  PAGE_HEIGHT_MM,
  PX_PER_MM,
  TEXT_NODE,
  isAtomic,
  pageWindows,
  paginateDesign,
} from '../pageGeometry';
import {
  innerRadii,
  isInvisibleChar,
  parseColor,
  parseFontFamilies,
  resolveRadii,
  transformText,
} from './css';

export const PAGE_HEIGHT_PX = PAGE_HEIGHT_MM * PX_PER_MM;
const EPS = 0.5;
const SVG_NS = 'http://www.w3.org/2000/svg';
const BAND_CLASS = 'print-sidebar-bg';
const SHAPES = new Set(['path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon']);
const LINK_PROTOCOL = /^(https?:|mailto:|tel:)/i;
const PSEUDO_ATTR = 'data-pdf-pseudo';

const isPainted = (r) => r.width > EPS || r.height > EPS;
const unionRect = (rects) =>
  rects.length
    ? {
        left: Math.min(...rects.map((r) => r.left)),
        top: Math.min(...rects.map((r) => r.top)),
        right: Math.max(...rects.map((r) => r.right)),
        bottom: Math.max(...rects.map((r) => r.bottom)),
      }
    : null;
const intersects = (a, b) => a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;
const px = (value) => parseFloat(value) || 0;

// Repère : positions relatives à `origin` (rectangle de la racine à l'écran).
const relTo = (origin) => (r) => ({
  left: r.left - origin.left,
  top: r.top - origin.top,
  right: r.right - origin.left,
  bottom: r.bottom - origin.top,
});

// ── Boîtes : fond, bordures, coins ───────────────────────────────────────

const SIDES = ['Top', 'Right', 'Bottom', 'Left'];

function borderWidths(cs) {
  return SIDES.map((side) => (/^(none|hidden)$/.test(cs[`border${side}Style`]) ? 0 : px(cs[`border${side}Width`])));
}

// Fond et bordures d'une boîte (null si elle ne dessine rien). rule : 'clip' (élément avec contenu :
// dessiné, rogné, sur chaque page qu'il touche) ou 'center' (élément vide ou insécable : sur la page
// qui contient son milieu), comme ses fenêtres d'impression (lib/printPages.js).
function boxItem(rect, cs, rule) {
  const background = parseColor(cs.backgroundColor);
  const widths = borderWidths(cs);
  const borders = SIDES.map((side, i) => {
    const color = parseColor(cs[`border${side}Color`]);
    return widths[i] > 0 && color ? { width: widths[i], color } : null;
  });
  if (!background && !borders.some(Boolean)) return null;
  const width = rect.right - rect.left;
  const height = rect.bottom - rect.top;
  if (width <= 0 || height <= 0) return null;
  const radii = resolveRadii(
    [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius],
    width,
    height,
  );
  return { kind: 'box', rect, background, borders: borders.some(Boolean) ? borders : null, radii, rule };
}

// Zone de rognage qu'un élément impose à son contenu : overflow (boîte de remplissage, coins
// intérieurs) et propriété clip des éléments positionnés. → [{ rect, radii }].
function clipsOf(cs, box) {
  const clips = [];
  if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
    const [top, right, bottom, left] = borderWidths(cs);
    const rect = { left: box.left + left, top: box.top + top, right: box.right - right, bottom: box.bottom - bottom };
    const radii = resolveRadii(
      [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius],
      box.right - box.left,
      box.bottom - box.top,
    );
    clips.push({ rect, radii: innerRadii(radii, [top, right, bottom, left]) });
  }
  const clip = /^rect\((.*)\)$/.exec(cs.clip || '');
  if (clip && /^(absolute|fixed)$/.test(cs.position)) {
    const [t, r, b, l] = clip[1].split(/[\s,]+/);
    const edge = (value, fallback) => (value === 'auto' ? fallback : px(value));
    const width = box.right - box.left;
    const height = box.bottom - box.top;
    clips.push({
      rect: {
        left: box.left + edge(l, 0),
        top: box.top + edge(t, 0),
        right: box.left + edge(r, width),
        bottom: box.top + edge(b, height),
      },
      radii: null,
    });
  }
  return clips;
}

const clipped = (rect, clips) => clips.some((clip) => !intersects(rect, clip.rect));

// ── Texte ────────────────────────────────────────────────────────────────

// Style de police d'un texte, partagé par tous les textes de même police (clé) : sert à la sonde de
// ligne de base et au choix des polices du PDF (fonts.js).
function fontStyle(cs, styles) {
  const weight = Number(cs.fontWeight) || (cs.fontWeight === 'bold' ? 700 : 400);
  const italic = /italic|oblique/.test(cs.fontStyle);
  const size = px(cs.fontSize);
  // font-synthesis (gras et italique simulés quand la police ne les a pas) : propriétés détaillées,
  // sinon raccourci ; autorisée si le navigateur ne donne ni l'un ni l'autre.
  const allowed = (longhand, word) =>
    longhand ? longhand !== 'none' : cs.fontSynthesis ? cs.fontSynthesis.includes(word) : true;
  const synthesis = { weight: allowed(cs.fontSynthesisWeight, 'weight'), style: allowed(cs.fontSynthesisStyle, 'style') };
  const key = [cs.fontFamily, weight, italic ? 'i' : 'n', size, synthesis.weight ? 'w' : '', synthesis.style ? 's' : ''].join(
    '|',
  );
  if (!styles.has(key)) {
    styles.set(key, {
      key,
      fontFamily: cs.fontFamily,
      families: parseFontFamilies(cs.fontFamily),
      weight,
      italic,
      size,
      synthesis,
      baseline: null,
    });
  }
  return key;
}

// Soulignement qui s'applique au texte d'un élément : déclaré sur lui ou sur un ancêtre, sans
// traverser un élément « inline-block » ni un élément hors flux (règles de propagation de CSS).
function decorationOf(element, stop, cache) {
  if (cache.has(element)) return cache.get(element);
  let result = null;
  for (let node = element; node && node !== stop; node = node.parentElement) {
    const cs = getComputedStyle(node);
    if (/underline/.test(cs.textDecorationLine)) {
      result = { color: parseColor(cs.textDecorationColor) || parseColor(cs.color) };
      break;
    }
    if (/^inline-/.test(cs.display) || /^(absolute|fixed)$/.test(cs.position) || cs.float !== 'none') break;
  }
  cache.set(element, result);
  return result;
}

// Safari donne la position de chaque caractère arrondie au pixel (Range.getClientRects), d'où des pas
// inégaux sur une suite de « x » (6, 7, 7, 6…) ; Chrome la donne au 1/64 de px, là où il dessine le texte
// (sous Linux, il arrondit les chasses des polices web, mais toutes de la même façon). Deux tailles, au cas
// où une chasse tomberait juste sur un pixel entier.
function roundsCharPositions(root) {
  const doc = root.ownerDocument;
  const range = doc.createRange();
  return [13.37, 11.13].some((size) => {
    const probe = doc.createElement('span');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText =
      'position:absolute;left:0;top:0;white-space:pre;letter-spacing:0;word-spacing:0;text-transform:none;' +
      `font-size:${size}px`;
    probe.textContent = 'x'.repeat(10);
    root.appendChild(probe);
    try {
      const lefts = [];
      for (let i = 0; i < 10; i += 1) {
        range.setStart(probe.firstChild, i);
        range.setEnd(probe.firstChild, i + 1);
        const rect = range.getClientRects()[0];
        if (!rect) return false;
        lefts.push(rect.left);
      }
      const steps = lefts.slice(1).map((left, i) => left - lefts[i]);
      return Math.max(...steps) - Math.min(...steps) > 0.5;
    } finally {
      probe.remove();
    }
  });
}

// Caractères d'un nœud texte, avec leur position, regroupés en lignes.
function textItems(node, ctx, clips) {
  const parent = node.parentElement;
  const cs = getComputedStyle(parent);
  if (cs.visibility !== 'visible') return [];
  const { range, rel } = ctx;
  const data = node.data;
  const lines = [];
  let line = null;
  let index = 0;
  let previous = ' ';
  for (const ch of data) {
    const start = index;
    index += ch.length;
    const wordStart = /[\s\-–—/(«"']/.test(previous);
    previous = ch;
    const codePoint = ch.codePointAt(0);
    if (isInvisibleChar(codePoint) || codePoint === 0x0a || codePoint === 0x09) continue;
    range.setStart(node, start);
    range.setEnd(node, index);
    const shown = Array.from(range.getClientRects()).find(isPainted);
    if (!shown) continue; // espace fusionnée, caractère masqué
    const rect = rel(shown);
    if (clipped(rect, clips)) continue;
    const char = {
      source: ch,
      text: transformText(ch, cs.textTransform, ctx.lang, wordStart),
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
    };
    // Nouvelle ligne : autre hauteur, ou retour à gauche.
    if (!line || Math.abs(rect.top - line.top) > 1 || rect.left < line.chars[line.chars.length - 1].left - 1) {
      line = { top: rect.top, chars: [] };
      lines.push(line);
    }
    line.chars.push(char);
  }
  if (!lines.length) return [];
  const style = fontStyle(cs, ctx.styles);
  const color = parseColor(cs.color);
  if (!color) return [];
  const letterSpacing = cs.letterSpacing === 'normal' ? 0 : px(cs.letterSpacing);
  const decoration = decorationOf(parent, ctx.root.parentElement, ctx.decorations);
  return lines.map(({ top, chars }) => ({
    kind: 'text',
    rect: unionRect(chars),
    top,
    chars,
    style,
    color,
    letterSpacing,
    decoration,
    // Positions des caractères arrondies par le navigateur (Safari) : writer.js suit alors les chasses.
    roundedChars: ctx.roundedChars,
    rule: 'center',
  }));
}

// ── Images et icônes ─────────────────────────────────────────────────────

// Rectangle où dessiner l'image entière pour respecter object-fit et object-position ; elle est
// ensuite rognée à sa boîte.
function imageItem(img, cs, rel) {
  const box = rel(img.getBoundingClientRect());
  const [top, right, bottom, left] = borderWidths(cs);
  const content = {
    left: box.left + left + px(cs.paddingLeft),
    top: box.top + top + px(cs.paddingTop),
    right: box.right - right - px(cs.paddingRight),
    bottom: box.bottom - bottom - px(cs.paddingBottom),
  };
  const bw = content.right - content.left;
  const bh = content.bottom - content.top;
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  if (!nw || !nh || bw <= 0 || bh <= 0) return null;
  let scaleX = bw / nw;
  let scaleY = bh / nh;
  const fit = cs.objectFit;
  if (fit === 'cover') scaleX = scaleY = Math.max(scaleX, scaleY);
  else if (fit === 'contain') scaleX = scaleY = Math.min(scaleX, scaleY);
  else if (fit === 'none') scaleX = scaleY = 1;
  else if (fit === 'scale-down') scaleX = scaleY = Math.min(1, scaleX, scaleY);
  const width = nw * scaleX;
  const height = nh * scaleY;
  const [posX = '50%', posY = '50%'] = String(cs.objectPosition || '').split(/\s+/);
  const offset = (pos, free) => (pos.endsWith('%') ? (free * parseFloat(pos)) / 100 : px(pos));
  const dest = {
    left: content.left + offset(posX, bw - width),
    top: content.top + offset(posY, bh - height),
    width,
    height,
  };
  const radii = resolveRadii(
    [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius],
    box.right - box.left,
    box.bottom - box.top,
  );
  return {
    kind: 'image',
    rect: box,
    element: img,
    src: img.currentSrc || img.src,
    dest,
    clip: { rect: content, radii: innerRadii(radii, [top, right, bottom, left]) },
    rule: 'center',
  };
}

// Icône SVG (lucide) : chaque forme, avec sa matrice vers le repère de l'icône (viewBox compris),
// son trait et son remplissage calculés (currentColor résolu).
function svgItem(svg, rel) {
  const rect = rel(svg.getBoundingClientRect());
  if (rect.right - rect.left <= 0 || rect.bottom - rect.top <= 0) return null;
  const shapes = [];
  for (const el of svg.querySelectorAll('*')) {
    const tag = el.tagName.toLowerCase();
    if (!SHAPES.has(tag) || typeof el.getCTM !== 'function') continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility !== 'visible') continue;
    const m = el.getCTM();
    if (!m) continue;
    const opacity = px(cs.opacity === '' ? 1 : cs.opacity);
    const withAlpha = (color, alpha) => (color ? [...color.slice(0, 3), color[3] * alpha * opacity] : null);
    const attr = (name) => px(el.getAttribute(name));
    shapes.push({
      tag,
      d: el.getAttribute('d') || '',
      points: el.getAttribute('points') || '',
      geometry: {
        cx: attr('cx'),
        cy: attr('cy'),
        r: attr('r'),
        rx: attr('rx'),
        ry: attr('ry'),
        x: attr('x'),
        y: attr('y'),
        width: attr('width'),
        height: attr('height'),
        x1: attr('x1'),
        y1: attr('y1'),
        x2: attr('x2'),
        y2: attr('y2'),
      },
      matrix: [m.a, m.b, m.c, m.d, m.e, m.f],
      fill: withAlpha(parseColor(cs.fill), cs.fillOpacity === '' ? 1 : px(cs.fillOpacity)),
      fillRule: cs.fillRule === 'evenodd' ? 'even-odd' : 'non-zero',
      stroke: withAlpha(parseColor(cs.stroke), cs.strokeOpacity === '' ? 1 : px(cs.strokeOpacity)),
      strokeWidth: px(cs.strokeWidth),
      lineCap: cs.strokeLinecap || 'butt',
      lineJoin: cs.strokeLinejoin || 'miter',
    });
  }
  return shapes.length ? { kind: 'svg', rect, shapes, rule: 'center' } : null;
}

// ── Pseudo-éléments ──────────────────────────────────────────────────────

// Texte d'un content calculé (« "•" ») ; '' pour un pseudo-élément sans texte (puces, filets).
function contentText(content) {
  const m = /^"((?:[^"\\]|\\.)*)"$/.exec(String(content || '').trim());
  return m ? m[1].replace(/\\(.)/g, '$1') : '';
}

// Les pseudo-éléments n'ont pas de position lisible : dans une copie du document, placée au même
// endroit, chacun est remplacé par un <span> qui reprend tout son style calculé, puis mesuré.
// → Map(élément → { before: [éléments à dessiner], after: […] }).
function capturePseudoElements(root, ctx) {
  const doc = root.ownerDocument;
  const copy = root.cloneNode(true);
  const spans = [];
  const walk = (live, twin) => {
    if (live.namespaceURI === SVG_NS) return;
    const liveChildren = Array.from(live.children);
    const twinChildren = Array.from(twin.children);
    if (live !== root) {
      for (const which of ['::before', '::after']) {
        const cs = getComputedStyle(live, which);
        if (!cs || cs.display === 'none' || cs.content === 'none' || cs.content === 'normal') continue;
        const span = doc.createElement('span');
        for (let i = 0; i < cs.length; i += 1) span.style.setProperty(cs[i], cs.getPropertyValue(cs[i]));
        const text = contentText(cs.content);
        if (text) span.textContent = text;
        if (which === '::before') twin.prepend(span);
        else twin.append(span);
        // Le pseudo-élément d'origine s'efface dans la copie : un ::before en flux décalerait le <span>.
        const marks = new Set((twin.getAttribute(PSEUDO_ATTR) || '').split(' ').filter(Boolean));
        marks.add(which.slice(2));
        twin.setAttribute(PSEUDO_ATTR, [...marks].join(' '));
        spans.push({ live, which, span });
      }
    }
    if (liveChildren.length !== twinChildren.length) return;
    liveChildren.forEach((child, i) => walk(child, twinChildren[i]));
  };
  walk(root, copy);
  const result = new Map();
  if (!spans.length) return result;

  copy.removeAttribute('id');
  copy.style.setProperty('position', 'absolute', 'important');
  copy.style.setProperty('top', '0', 'important');
  copy.style.setProperty('left', '0', 'important');
  copy.style.setProperty('margin', '0', 'important');
  copy.setAttribute('aria-hidden', 'true');
  const hide = doc.createElement('style');
  hide.textContent = `[${PSEUDO_ATTR}~="before"]::before, [${PSEUDO_ATTR}~="after"]::after { content: none !important; }`;
  root.parentNode.append(hide, copy);
  try {
    const rel = relTo(copy.getBoundingClientRect());
    const sub = { ...ctx, rel };
    for (const { live, which, span } of spans) {
      const cs = getComputedStyle(span);
      const items = [];
      const rect = unionRect(Array.from(span.getClientRects()).filter(isPainted).map(rel));
      if (rect && cs.visibility === 'visible') {
        const box = boxItem(rect, cs, 'center');
        if (box) items.push(box);
      }
      if (span.firstChild?.nodeType === TEXT_NODE) items.push(...textItems(span.firstChild, sub, []));
      if (!items.length) continue;
      if (!result.has(live)) result.set(live, { before: [], after: [] });
      result.get(live)[which === '::before' ? 'before' : 'after'].push(...items);
    }
  } finally {
    copy.remove();
    hide.remove();
  }
  return result;
}

// ── Fond de la colonne ───────────────────────────────────────────────────

// Déclarations des règles @media print propres au fond de colonne (.print-sidebar-bg) qui s'appliquent
// à `element`, dans l'ordre des feuilles de style : le texte de chaque règle (cssText). Pas propriété par
// propriété : un raccourci qui contient var() (« background: var(--sidebar-bg) ») n'a pas de valeur
// lisible dans ses propriétés détaillées.
function bandPrintDeclarations(element) {
  const doc = element.ownerDocument;
  const declarations = [];
  const visit = (rules, inPrint) => {
    for (const rule of rules) {
      if (rule.type === 1 /* CSSRule.STYLE_RULE */) {
        if (!inPrint || !rule.selectorText.includes(BAND_CLASS)) continue;
        let matches = false;
        try {
          matches = element.matches(rule.selectorText);
        } catch {
          matches = false;
        }
        if (matches && rule.style.cssText) declarations.push(rule.style.cssText);
      } else if (rule.cssRules) {
        const media = rule.media?.mediaText || '';
        visit(rule.cssRules, inPrint || /\bprint\b/.test(media));
      }
    }
  };
  for (const sheet of doc.styleSheets) {
    let rules;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    if (rules) visit(rules, /\bprint\b/.test(sheet.media?.mediaText || ''));
  }
  return declarations;
}

// Fond de la colonne tel qu'imprimé : sa largeur, sa couleur, sa bordure, sur toute la hauteur de la page.
function captureBand(root, rel) {
  const band = Array.from(root.children).find((child) => child.classList.contains(BAND_CLASS));
  if (!band) return null;
  const declarations = bandPrintDeclarations(band);
  if (!declarations.length) return null;
  const saved = band.getAttribute('style');
  try {
    // Style en ligne : il l'emporte sur les règles de l'écran (« display: none »).
    band.setAttribute('style', declarations.join(' '));
    // Fixe à l'impression (répété sur chaque page) ; ici, posé sur le document.
    band.style.setProperty('position', 'absolute', 'important');
    band.style.setProperty('top', '0', 'important');
    band.style.setProperty('bottom', '0', 'important');
    const cs = getComputedStyle(band);
    if (cs.display === 'none') return null;
    const rect = rel(band.getBoundingClientRect());
    return boxItem({ left: rect.left, right: rect.right, top: 0, bottom: PAGE_HEIGHT_PX }, cs, 'page');
  } finally {
    if (saved === null) band.removeAttribute('style');
    else band.setAttribute('style', saved);
  }
}

// ── Lignes de base ───────────────────────────────────────────────────────

// Distance entre le haut des caractères (rectangle d'un Range) et leur ligne de base, pour chaque
// style : une sonde par style, un repère « inline-block » de hauteur nulle posé sur la ligne de base.
function measureBaselines(root, styles) {
  const doc = root.ownerDocument;
  const box = doc.createElement('div');
  box.setAttribute('aria-hidden', 'true');
  box.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;overflow:visible;visibility:hidden';
  const probes = styles.map((style) => {
    const line = doc.createElement('div');
    line.style.position = 'absolute';
    line.style.left = '0';
    line.style.top = '0';
    line.style.whiteSpace = 'nowrap';
    line.style.lineHeight = 'normal';
    line.style.letterSpacing = 'normal';
    line.style.textTransform = 'none';
    line.style.fontFamily = style.fontFamily;
    line.style.fontWeight = String(style.weight);
    line.style.fontStyle = style.italic ? 'italic' : 'normal';
    line.style.fontSize = `${style.size}px`;
    const text = doc.createTextNode('x');
    const marker = doc.createElement('span');
    marker.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
    line.append(text, marker);
    box.append(line);
    return { style, text, marker };
  });
  root.append(box);
  try {
    const range = doc.createRange();
    for (const { style, text, marker } of probes) {
      range.selectNodeContents(text);
      const top = Array.from(range.getClientRects()).find(isPainted)?.top;
      style.baseline = top === undefined ? style.size * 0.8 : marker.getBoundingClientRect().top - top;
    }
  } finally {
    box.remove();
  }
}

// ── Parcours ─────────────────────────────────────────────────────────────

function visit(node, ctx, clips) {
  if (node.nodeType === TEXT_NODE) {
    ctx.items.push(...textItems(node, ctx, clips));
    return;
  }
  if (node.nodeType !== ELEMENT_NODE || node.matches(MEASURE_SKIP)) return;
  const cs = getComputedStyle(node);
  if (cs.display === 'none' || px(cs.opacity === '' ? 1 : cs.opacity) === 0) return;
  const visible = cs.visibility === 'visible';
  const rects = Array.from(node.getClientRects()).filter(isPainted).map(ctx.rel);
  const box = unionRect(rects);

  if (node.namespaceURI === SVG_NS) {
    if (node.tagName.toLowerCase() === 'svg' && visible && box && !clipped(box, clips)) {
      const item = svgItem(node, ctx.rel);
      if (item) ctx.items.push({ ...item, clips });
    }
    return;
  }
  if (node.tagName === 'IMG') {
    if (visible && box && !clipped(box, clips)) {
      const item = imageItem(node, cs, ctx.rel);
      if (item) ctx.items.push({ ...item, clips });
    }
    return;
  }

  if (visible && box && !clipped(box, clips)) {
    // Élément en ligne coupé sur plusieurs lignes : un fond par morceau.
    const pieces =
      cs.display === 'inline'
        ? rects.map((r) => boxItem(r, cs, 'center'))
        : [boxItem(box, cs, isAtomic(node) || !node.firstChild ? 'center' : 'clip')];
    for (const piece of pieces) if (piece) ctx.items.push({ ...piece, clips });
    const href = node.tagName === 'A' ? (node.getAttribute('href') || '').trim() : '';
    if (href && LINK_PROTOCOL.test(href)) {
      for (const rect of rects) if (!clipped(rect, clips)) ctx.links.push({ rect, href });
    }
  }

  const own = box ? clipsOf(cs, box) : [];
  const inner = own.length ? [...clips, ...own] : clips;
  // Contenu entièrement rogné (libellé réservé aux lecteurs d'écran) : rien à dessiner.
  if (own.some((clip) => clip.rect.right - clip.rect.left <= EPS || clip.rect.bottom - clip.rect.top <= EPS)) return;
  const pseudo = ctx.pseudo.get(node);
  if (pseudo) for (const item of pseudo.before) if (!clipped(item.rect, inner)) ctx.items.push({ ...item, clips: inner });
  for (const child of node.childNodes) visit(child, ctx, inner);
  if (pseudo) for (const item of pseudo.after) if (!clipped(item.rect, inner)) ctx.items.push({ ...item, clips: inner });
}

// Relevé complet d'un document en couleur affiché, sans transformation d'échelle (fenêtre hors écran).
// → { width, pages: pageWindows(), items: [éléments à dessiner, dans l'ordre], links, band, styles }.
export function captureDesign(root) {
  const layout = paginateDesign(root);
  const pages = pageWindows(layout);
  const doc = root.ownerDocument;
  const ctx = {
    root,
    rel: relTo(root.getBoundingClientRect()),
    range: doc.createRange(),
    lang: root.getAttribute('lang') || doc.documentElement.lang || '',
    styles: new Map(),
    decorations: new Map(),
    items: [],
    links: [],
    pseudo: new Map(),
    roundedChars: roundsCharPositions(root),
  };
  ctx.pseudo = capturePseudoElements(root, ctx);
  // La racine elle-même n'est pas dessinée (page blanche, fond de colonne à part) : seulement son contenu.
  for (const child of root.childNodes) visit(child, ctx, []);
  const band = captureBand(root, ctx.rel);
  const styles = [...ctx.styles.values()];
  measureBaselines(root, styles);
  return { width: root.offsetWidth, pages, items: ctx.items, links: ctx.links, band, styles };
}
