// Géométrie de page partagée entre l'aperçu (indicateur de saut de page,
// compteur de pages) et l'impression (PrintStyles + print.css).

export const PX_PER_MM = 96 / 25.4;
export const PAGE_WIDTH_MM = 210;
export const PAGE_HEIGHT_MM = 297;

// Marges @page appliquées à l'impression, par mode (marges latérales : 0).
// « design » n'a pas de marge de page pour que le fond de la sidebar touche les
// bords : l'espace en haut et en bas de chaque page est le padding des colonnes,
// repris sur chaque page imprimée (paginateDesign ci-dessous, src/lib/printPages.js).
export const PRINT_MARGINS_MM = {
  design: { top: 0, bottom: 0 },
  ats: { top: 14, bottom: 14 },
  letter: { top: 20, bottom: 20 },
};

// `marginScale` : réglage « Marges » du CV (schema.js, MARGIN_OPTIONS). Seules les marges
// @page du modèle ATS en dépendent ; dans « design », ce sont les paddings des colonnes.
const roundMm = (mm) => Math.round(mm * 10) / 10;

export function printMargins(mode = 'design', marginScale = 1) {
  const base = PRINT_MARGINS_MM[mode] || PRINT_MARGINS_MM.design;
  if (mode !== 'ats' || marginScale === 1) return base;
  return { top: roundMm(base.top * marginScale), bottom: roundMm(base.bottom * marginScale) };
}

// Règle CSS @page d'un mode (rendue par <PrintStyles />).
export function printPageRule(mode = 'design', marginScale = 1) {
  const { top, bottom } = printMargins(mode, marginScale);
  const margin = top === bottom ? (top ? `${top}mm 0` : '0') : `${top}mm 0 ${bottom}mm`;
  return `@page { size: A4; margin: ${margin}; }`;
}

// Hauteur de contenu utile par page imprimée.
export function usablePageHeightMm(mode = 'design', marginScale = 1) {
  const m = printMargins(mode, marginScale);
  return PAGE_HEIGHT_MM - m.top - m.bottom;
}

// Réglage « Marges » posé sur la racine du document (themeStyle, --margin-scale).
function marginScaleOf(element) {
  const value = Number(element.style?.getPropertyValue('--margin-scale'));
  return Number.isFinite(value) && value > 0 ? value : 1;
}

// Estimation sans DOM, à partir de la hauteur NON transformée du contenu.
// Ignore les éléments repoussés à la page suivante : préférez measurePages().
// `verticalPaddingPx` = padding vertical du conteneur à l'écran qui n'existe pas à l'impression.
export function countPages(contentHeightPx, mode = 'design', verticalPaddingPx = 0) {
  const heightMm = Math.max(0, contentHeightPx - verticalPaddingPx) / PX_PER_MM;
  return Math.max(1, Math.ceil((heightMm - 0.5) / usablePageHeightMm(mode)));
}

// Taille du corps de texte (puces) à fontScale = 1 : 10 pt dans les deux templates.
// Doit rester identique au CSS : `.exp-details` (resume.css) et `.ats-detail-list`
// (resume-ats.css) ont `font-size: calc(10pt * var(--font-scale))`.
export const BODY_TEXT_PT = { design: 10, ats: 10 };
export const BODY_TEXT_PX = {
  design: (BODY_TEXT_PT.design * 96) / 72,
  ats: (BODY_TEXT_PT.ats * 96) / 72,
};

export function bodyTextPt(fontScale, template = 'design') {
  const base = BODY_TEXT_PT[template] || BODY_TEXT_PT.design;
  const scale = Number(fontScale);
  return Math.round(base * (Number.isFinite(scale) && scale > 0 ? scale : 1) * 10) / 10;
}

// ── Simulation de l'impression ───────────────────────────────────────────
// Un clone du document est mis en page dans un conteneur multicolonne caché dont
// chaque colonne a la taille de la zone imprimable d'une page. Le navigateur
// fragmente les colonnes avec le même moteur que l'impression (break-inside,
// break-after, lignes orphelines…) : nombre de colonnes = nombre de pages.

// Éléments propres à l'écran (.no-print : masqués par print.css, ex. l'aide
// « lettre vide ») ou à l'impression (fond fixe de la sidebar) : retirés du clone.
export const MEASURE_SKIP = '.page-break-overlay, .print-sidebar-bg, .no-print';
export const MEASURE_HOST_CLASS = 'page-measure-host';

const PAGE_HEIGHT_PX = PAGE_HEIGHT_MM * PX_PER_MM;
// Tolérance (px) des comparaisons de positions.
const EPS = 0.5;

function canSimulate(element) {
  return Boolean(
    element &&
      element.isConnected &&
      typeof window !== 'undefined' &&
      element.ownerDocument?.body &&
      typeof element.getClientRects === 'function',
  );
}

// Conteneur multicolonne caché : une colonne = une page de `heightPx` de haut.
function createMeasureHost(doc, heightPx) {
  const host = doc.createElement('div');
  host.className = MEASURE_HOST_CLASS;
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = [
    'position: fixed',
    'top: 0',
    'left: 0',
    'z-index: -1',
    'visibility: hidden',
    'pointer-events: none',
    'overflow: hidden',
    'margin: 0',
    'padding: 0',
    'border: 0',
    `width: ${PAGE_WIDTH_MM}mm`,
    `height: ${heightPx}px`,
    `column-width: ${PAGE_WIDTH_MM}mm`,
    'column-gap: 0',
    'column-fill: auto',
  ].join(';');
  return host;
}

// Copie du document sans identifiants ni éléments propres à l'écran ou au fond d'impression.
export function documentCopy(element) {
  const copy = element.cloneNode(true);
  copy.removeAttribute('id');
  copy.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));
  copy.querySelectorAll(MEASURE_SKIP).forEach((node) => node.remove());
  return copy;
}

function withPrintSimulation(element, mode, read) {
  const doc = element.ownerDocument;
  const scale = marginScaleOf(element);
  const margins = printMargins(mode, scale);
  // À l'impression, Chrome arrondit la hauteur utile de la page au px supérieur
  // (297 mm = 1122,52 px → 1123 px) : même arrondi ici, sinon un élément qui
  // tient de justesse serait annoncé sur la page suivante.
  const host = createMeasureHost(doc, Math.ceil(usablePageHeightMm(mode, scale) * PX_PER_MM));

  const clone = documentCopy(element);
  // Ce qui diffère entre l'écran et l'impression (cf. print.css) : la hauteur
  // minimale d'une page et, quand la page a des marges @page, le padding vertical
  // qui les représente à l'écran.
  clone.style.minHeight = '0';
  clone.style.margin = '0';
  if (margins.top || margins.bottom) {
    clone.style.paddingTop = '0';
    clone.style.paddingBottom = '0';
  }

  host.appendChild(clone);
  doc.body.appendChild(host);
  try {
    const hostRect = host.getBoundingClientRect();
    return read({ clone, hostLeft: hostRect.left, pageWidthPx: hostRect.width });
  } finally {
    host.remove();
  }
}

// Éléments « feuilles » d'une colonne, dans l'ordre du flux (même parcours sur
// l'original et sur le clone, ce qui permet de les apparier par index).
function leafElements(root) {
  const leaves = [];
  const walk = (node) => {
    for (const child of node.children) {
      if (child.matches(MEASURE_SKIP)) continue;
      if (child.children.length === 0 || child.tagName.toLowerCase() === 'svg') leaves.push(child);
      else walk(child);
    }
  };
  walk(root);
  return leaves;
}

// Position à l'écran (px non transformés, relatifs à la racine) du début de
// chaque page 2, 3… pour une colonne de texte.
function columnBreaks({ liveColumn, cloneColumn, hostLeft, pageWidthPx, rootRect, scale }) {
  const liveLeaves = leafElements(liveColumn);
  const cloneLeaves = leafElements(cloneColumn);
  if (liveLeaves.length !== cloneLeaves.length) return [];

  const colRect = liveColumn.getBoundingClientRect();
  const left = (colRect.left - rootRect.left) / scale;
  const width = colRect.width / scale;
  const breaks = [];
  let page = 0;
  let prevBottom = null;

  cloneLeaves.forEach((leaf, i) => {
    const rects = Array.from(leaf.getClientRects()).filter((r) => r.width > 1 || r.height > 1);
    if (!rects.length) return;
    const pages = rects.map((r) => Math.max(0, Math.floor((r.left - hostLeft + 1) / pageWidthPx)));
    const lastPage = Math.max(...pages);
    const liveRect = liveLeaves[i].getBoundingClientRect();
    const top = (liveRect.top - rootRect.top) / scale;

    for (let k = page + 1; k <= lastPage; k += 1) {
      // Hauteur de cet élément déjà imprimée sur les pages précédentes (élément coupé).
      const before = rects.reduce((sum, r, j) => (pages[j] < k ? sum + r.height : sum), 0);
      let y = top + before;
      if (!before && prevBottom !== null && prevBottom <= top) y = (prevBottom + top) / 2;
      breaks.push({ page: k + 1, top: Math.round(y * 10) / 10, left, width });
    }
    page = Math.max(page, lastPage);
    prevBottom = (liveRect.bottom - rootRect.top) / scale;
  });
  return breaks;
}

// ── Modèles en couleur (mode « design ») : pagination par colonne ────────
// Les modèles en couleur ne s'en remettent pas à la fragmentation d'impression du navigateur :
// elle change d'un moteur à l'autre (Safari ne répète pas le padding des colonnes en haut et en
// bas de chaque page, ni le fond de la colonne jusqu'au bas de la dernière page). Les pages sont
// découpées ici, puis imprimées une à une, à leur taille exacte (src/lib/printPages.js).
//
// Chaque colonne du modèle (attribut data-print-columns de la racine, sinon la racine elle-même)
// est mise en page seule, sans son padding haut et bas, dans le conteneur multicolonne : ses
// colonnes ont la hauteur utile d'une page (page − padding haut − padding bas de la colonne), et
// une cale du haut de la colonne (l'en-tête du modèle Focus) réduit la première. Le navigateur y
// place les coupures selon ses règles (break-inside, titres gardés avec la suite, lignes
// orphelines et veuves) ; on relève sur quelle page tombe chaque élément et chaque ligne de
// texte, et sa position dans l'aperçu. Sur chaque page, la colonne reprend la tranche de l'aperçu
// qui lui revient, sous le padding du haut : le résultat est le même dans tous les navigateurs.

export const PRINT_COLUMNS_ATTR = 'data-print-columns';

// Colonnes qui se coupent indépendamment : celles passées en option, sinon celles que déclare
// le modèle (data-print-columns=".sidebar|.main-content"), sinon aucune (la racine).
export function printColumns(element, columns = []) {
  if (columns.length) return columns;
  const declared = element?.getAttribute?.(PRINT_COLUMNS_ATTR);
  return declared ? declared.split('|').filter(Boolean) : [];
}

export const ELEMENT_NODE = 1;
export const TEXT_NODE = 3;
const isPainted = (rect) => rect.width > EPS || rect.height > EPS;

function unionBox(boxes) {
  if (!boxes.length) return null;
  return {
    top: Math.min(...boxes.map((b) => b.top)),
    bottom: Math.max(...boxes.map((b) => b.bottom)),
    left: Math.min(...boxes.map((b) => b.left)),
    right: Math.max(...boxes.map((b) => b.right)),
  };
}

// Positions dans l'aperçu, en px non transformés relatifs à la racine (l'aperçu est mis à
// l'échelle par un transform), mémorisées : la pagination et l'impression les relisent.
function liveGeometry(element) {
  const origin = element.getBoundingClientRect();
  const scale = origin.width / element.offsetWidth || 1;
  const rel = (r) => ({
    top: (r.top - origin.top) / scale,
    bottom: (r.bottom - origin.top) / scale,
    left: (r.left - origin.left) / scale,
    right: (r.right - origin.left) / scale,
  });
  const range = element.ownerDocument.createRange();
  const boxes = new Map();
  const lines = new Map();
  return {
    width: element.offsetWidth,
    // Boîte d'un élément (réunion de ses fragments), null s'il n'est pas affiché.
    box(node) {
      if (!boxes.has(node)) boxes.set(node, unionBox(Array.from(node.getClientRects()).filter(isPainted).map(rel)));
      return boxes.get(node);
    },
    // Lignes d'un nœud texte : un rectangle par ligne.
    lines(text) {
      if (!lines.has(text)) {
        range.selectNodeContents(text);
        lines.set(text, Array.from(range.getClientRects()).filter(isPainted).map(rel));
      }
      return lines.get(text);
    },
    // Boîte du caractère `index` d'un nœud texte (null pour une espace fusionnée).
    char(text, index) {
      range.setStart(text, index);
      range.setEnd(text, index + 1);
      const rect = Array.from(range.getClientRects()).find(isPainted);
      return rect ? rel(rect) : null;
    },
  };
}

// Enfants d'un nœud de l'aperçu et de leur copie, appariés dans l'ordre (la copie n'a pas les
// éléments MEASURE_SKIP). Liste vide si les deux arbres ne correspondent pas.
export function childPairs(live, copy) {
  const liveChildren = Array.from(live.childNodes).filter((n) => !(n.nodeType === ELEMENT_NODE && n.matches(MEASURE_SKIP)));
  const copyChildren = Array.from(copy.childNodes);
  if (liveChildren.length !== copyChildren.length) return [];
  return liveChildren.map((node, i) => [node, copyChildren[i]]);
}

// Éléments qui ne se coupent pas et dont on ne parcourt pas le contenu.
export const isAtomic = (node) => /^(svg|img|canvas|video|iframe)$/i.test(node.tagName);

// Géométrie d'une colonne dans l'aperçu.
function columnGeometry(element, selector, geo) {
  const column = selector ? element.querySelector(selector) : element;
  if (!column) return null;
  const box = selector ? geo.box(column) : { top: 0, bottom: element.offsetHeight, left: 0, right: geo.width };
  if (!box) return null;
  const style = getComputedStyle(column);
  return {
    selector,
    element: column,
    ...box,
    padTop: parseFloat(style.paddingTop) || 0,
    padBottom: parseFloat(style.paddingBottom) || 0,
  };
}

// Éléments et lignes de texte d'une colonne : { page, top, bottom }, page lue dans la copie
// paginée, position lue dans l'aperçu. Un élément entier sur une page compte pour un ; un
// élément coupé est parcouru (ses enfants, ses lignes).
function collectItems(liveColumn, copyColumn, geo, pageOf) {
  const range = copyColumn.ownerDocument.createRange();
  const items = [];
  const visit = (live, copy, isColumn) => {
    if (!isColumn) {
      const rects = Array.from(copy.getClientRects()).filter(isPainted);
      if (rects.length) {
        const pages = rects.map(pageOf);
        const first = Math.min(...pages);
        if (isAtomic(live) || pages.every((p) => p === first)) {
          const box = geo.box(live);
          if (box) items.push({ page: first, top: box.top, bottom: box.bottom });
          return;
        }
      }
    }
    for (const [node, twin] of childPairs(live, copy)) {
      if (node.nodeType === ELEMENT_NODE) visit(node, twin, false);
      else if (node.nodeType === TEXT_NODE && node.data.trim()) {
        const lines = geo.lines(node);
        range.selectNodeContents(twin);
        const twinLines = Array.from(range.getClientRects()).filter(isPainted);
        if (!lines.length || !twinLines.length) continue;
        if (lines.length === twinLines.length) {
          lines.forEach((line, i) => items.push({ page: pageOf(twinLines[i]), top: line.top, bottom: line.bottom }));
        } else {
          const box = unionBox(lines);
          items.push({ page: pageOf(twinLines[0]), top: box.top, bottom: box.bottom });
        }
      }
    }
  };
  visit(liveColumn, copyColumn, true);
  return items;
}

const shownRects = (el) => Array.from(el.getClientRects()).filter((r) => r.height > EPS);

// Contenu affiché juste après (step = 'next') ou juste avant (step = 'previous') `element` dans la
// colonne : frère, sinon frère d'un ancêtre.
function adjacentContent(element, column, step) {
  const key = `${step}ElementSibling`;
  for (let node = element; node && node !== column; node = node.parentElement) {
    for (let sibling = node[key]; sibling; sibling = sibling[key]) {
      if (shownRects(sibling).length) return sibling;
    }
  }
  return null;
}

// Titres gardés avec la suite (break-after: avoid). Safari ne respecte pas cette règle dans le conteneur
// multicolonne : un titre resté seul en bas d'une page y est renvoyé en haut de la suivante (saut de
// colonne forcé, dans la copie seulement), avec les titres qui le précèdent sur la même page (titre de
// section puis en-tête du premier poste), comme le fait Chrome. Sans effet quand le moteur l'a déjà
// fait, ou quand ces titres ouvrent déjà leur page.
function keepWithNext(column, pageOf, hostTop) {
  const keeps = (el) => /^avoid/.test(getComputedStyle(el).breakAfter || '');
  const avoid = Array.from(column.querySelectorAll('*')).filter(keeps);
  const done = new Set();
  const lastPage = (el) => Math.max(...shownRects(el).map(pageOf));
  for (let pass = 0; pass < 30; pass += 1) {
    const orphan = avoid.find((el) => {
      if (done.has(el) || !shownRects(el).length) return false;
      const next = adjacentContent(el, column, 'next');
      return Boolean(next) && pageOf(shownRects(next)[0]) > lastPage(el);
    });
    if (!orphan) return;
    const page = lastPage(orphan);
    let first = orphan;
    done.add(orphan);
    for (
      let prev = adjacentContent(first, column, 'previous');
      prev && keeps(prev) && lastPage(prev) === page;
      prev = adjacentContent(prev, column, 'previous')
    ) {
      first = prev;
      done.add(prev);
    }
    const top = shownRects(first)[0];
    if (pageOf(top) === page && top.top - hostTop > EPS) first.style.setProperty('break-before', 'column', 'important');
  }
}

// Pagination d'une colonne → éléments et lignes, avec leur page.
function simulateColumn(element, column, geo) {
  const doc = element.ownerDocument;
  // Hauteur de page arrondie au px supérieur, comme à l'impression dans Chrome (cf. withPrintSimulation) :
  // les coupures restent celles que Chrome faisait en imprimant directement le document.
  const usable = Math.max(1, Math.ceil(PAGE_HEIGHT_PX) - column.padTop - column.padBottom);
  const host = createMeasureHost(doc, usable);
  const copy = documentCopy(element);
  copy.style.minHeight = '0';
  copy.style.margin = '0';
  const col = column.selector ? copy.querySelector(column.selector) : copy;
  if (!col) return [];
  // La colonne seule, dans un flux de blocs ordinaire : les autres colonnes et l'en-tête sont
  // masqués, ses ancêtres (conteneurs flex) deviennent de simples blocs, et elle garde sa largeur.
  for (let node = col; node !== copy; node = node.parentElement) {
    const parent = node.parentElement;
    for (const sibling of parent.children) if (sibling !== node) sibling.style.setProperty('display', 'none', 'important');
    parent.style.setProperty('display', 'block', 'important');
  }
  col.style.setProperty('display', 'flow-root', 'important');
  col.style.setProperty('box-sizing', 'border-box', 'important');
  col.style.setProperty('width', `${column.right - column.left}px`, 'important');
  col.style.setProperty('padding-top', '0', 'important');
  col.style.setProperty('padding-bottom', '0', 'important');

  host.appendChild(copy);
  doc.body.appendChild(host);
  try {
    const hostRect = host.getBoundingClientRect();
    // Cale : la colonne commence aussi bas que dans l'aperçu (sous l'en-tête du modèle Focus).
    const offset = column.top - (col.getBoundingClientRect().top - hostRect.top);
    if (col !== copy && offset > EPS) {
      const spacer = doc.createElement('div');
      spacer.style.cssText = `display:block;height:${offset}px;margin:0;padding:0;border:0`;
      col.before(spacer);
    }
    const pageOf = (r) => Math.max(0, Math.floor((r.left - hostRect.left + 1) / hostRect.width));
    keepWithNext(col, pageOf, hostRect.top);
    return collectItems(column.element, col, geo, pageOf);
  } finally {
    host.remove();
  }
}

// Début de chaque page 2, 3… d'une colonne : { start, prevBottom } (haut du premier élément de
// la page, bas du dernier élément des pages précédentes).
function columnPages(items) {
  const pages = items.reduce((max, item) => Math.max(max, item.page), 0) + 1;
  const starts = [];
  for (let k = 1; k < pages; k += 1) {
    const next = items.filter((item) => item.page >= k);
    const prev = items.filter((item) => item.page < k);
    const start = Math.max(Math.min(...next.map((item) => item.top)), starts.length ? starts[starts.length - 1].start : -Infinity);
    const prevBottom = prev.length ? Math.max(...prev.map((item) => item.bottom)) : start;
    starts.push({ start, prevBottom });
  }
  return { pages, starts };
}

// Pagination d'un document en couleur.
// → { pages, width, headBottom, columns: [{ selector, top, bottom, left, right, padTop, padBottom, pages, starts }], geo }
// headBottom : bas de ce qui précède les colonnes en haut de la première page (en-tête Focus), 0 sinon.
export function paginateDesign(element, columns = []) {
  const geo = liveGeometry(element);
  const selectors = printColumns(element, columns);
  const list = (selectors.length ? selectors : [null])
    .map((selector) => columnGeometry(element, selector, geo))
    .filter(Boolean);
  const paginated = list.map((column) => ({ ...column, ...columnPages(simulateColumn(element, column, geo)) }));
  const headBottom = selectors.length && paginated.length ? Math.min(...paginated.map((c) => c.top)) : 0;
  return {
    pages: Math.max(1, ...paginated.map((c) => c.pages)),
    width: geo.width,
    headBottom: headBottom > EPS ? headBottom : 0,
    columns: paginated,
    geo,
  };
}

// Fenêtres de chaque page imprimée : pour chaque colonne, la tranche de l'aperçu [y0, y1) et
// sa place sur la page (pageY), entre x0 et x1. → [[{ x0, x1, y0, y1, pageY }], …] (une liste par page)
export function pageWindows({ pages, width, headBottom, columns }) {
  const list = Array.from({ length: pages }, () => []);
  if (headBottom) list[0].push({ x0: 0, x1: width, y0: 0, y1: headBottom, pageY: 0 });
  const sorted = [...columns].sort((a, b) => a.left - b.left);
  sorted.forEach((column, i) => {
    const x0 = i === 0 ? 0 : column.left;
    const x1 = i === sorted.length - 1 ? width : sorted[i + 1].left;
    const bounds = [column.top, ...column.starts.map((s) => s.start)];
    for (let page = 0; page < column.pages; page += 1) {
      const pageY = page === 0 ? column.top : column.padTop;
      const y0 = bounds[page];
      const end = page + 1 < bounds.length ? bounds[page + 1] : Math.max(column.bottom, y0);
      // Rien ne dépasse de la page (la fin d'une colonne étirée à l'écran est vide).
      list[page].push({ x0, x1, y0, y1: Math.min(end, y0 + PAGE_HEIGHT_PX - pageY), pageY });
    }
  });
  return list;
}

// Mise en page imprimée d'un document (#resume-root, #letter-root…).
// `columns` : sélecteurs des colonnes qui se fragmentent indépendamment
// (ex. ['.sidebar', '.main-content']) ; par défaut, celles que déclare le modèle, sinon la racine.
// → { pages, breaks: [{ page, top, left, width, column }] } (positions en px non transformés).
export function measurePrintLayout(element, mode = 'design', { columns = [], withBreaks = true } = {}) {
  if (!canSimulate(element)) {
    return { pages: countPages(element?.offsetHeight || 0, mode), breaks: [] };
  }
  if (mode === 'design') {
    const layout = paginateDesign(element, columns);
    if (!withBreaks) return { pages: layout.pages, breaks: [] };
    const breaks = layout.columns.flatMap((column) =>
      column.starts.map(({ start, prevBottom }, i) => {
        // Trait entre la fin de la page et le début de la suivante.
        const y = prevBottom <= start ? (prevBottom + start) / 2 : start;
        return {
          page: i + 2,
          top: Math.round(y * 10) / 10,
          left: column.left,
          width: column.right - column.left,
          column: column.selector || 'root',
        };
      }),
    );
    return { pages: layout.pages, breaks };
  }
  return withPrintSimulation(element, mode, ({ clone, hostLeft, pageWidthPx }) => {
    const pages = Math.max(1, clone.getClientRects().length);
    if (!withBreaks || pages < 2 || !element.offsetWidth) return { pages, breaks: [] };

    const rootRect = element.getBoundingClientRect();
    const scale = rootRect.width / element.offsetWidth || 1;
    const selectors = columns.length ? columns : [null];
    const breaks = selectors.flatMap((selector) => {
      const liveColumn = selector ? element.querySelector(selector) : element;
      const cloneColumn = selector ? clone.querySelector(selector) : clone;
      if (!liveColumn || !cloneColumn) return [];
      return columnBreaks({ liveColumn, cloneColumn, hostLeft, pageWidthPx, rootRect, scale }).map((b) => ({
        ...b,
        column: selector || 'root',
      }));
    });
    return { pages, breaks };
  });
}

// Nombre de pages qu'imprimera le navigateur pour cet élément.
export function measurePages(element, mode = 'design') {
  return measurePrintLayout(element, mode, { withBreaks: false }).pages;
}
