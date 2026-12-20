// Impression des modèles en couleur page par page.
//
// Juste avant l'impression (événement « beforeprint »), le CV affiché est découpé en pages A4
// (paginateDesign, pageGeometry.js) et une copie imprimable est ajoutée à côté de lui :
// une boîte de 210 × 297 mm par page, avec le fond de la colonne sur toute sa hauteur, et, pour
// chaque colonne, une fenêtre sur la tranche de l'aperçu qui revient à cette page, placée sous
// le padding du haut. Le navigateur n'a plus rien à couper : chaque page sort telle quelle,
// sans marge ajoutée ni fond interrompu, dans Chrome comme dans Safari ou Firefox.
// print.css n'imprime que ces pages (.print-pages) et masque le CV d'origine ; elles sont
// retirées après l'impression (« afterprint »).
//
// Dans chaque fenêtre, ce qui revient à une autre page ou à une autre colonne est masqué
// (visibility: hidden), et non seulement rogné : le texte rogné resterait dans le PDF, et un
// logiciel de recrutement le lirait deux fois.

import {
  ELEMENT_NODE,
  TEXT_NODE,
  childPairs,
  documentCopy,
  isAtomic,
  pageWindows,
  paginateDesign,
} from './pageGeometry';

export const PRINT_PAGES_CLASS = 'print-pages';
const HIDDEN_TAG = 'cv-print-hidden';
const EPS = 0.5;

const hide = (node) => node.style?.setProperty('visibility', 'hidden', 'important');

const outside = (box, win) =>
  box.bottom <= win.y0 + EPS || box.top >= win.y1 - EPS || box.right <= win.x0 + EPS || box.left >= win.x1 - EPS;

const inside = (box, win) =>
  box.top >= win.y0 - EPS && box.bottom <= win.y1 + EPS && box.left >= win.x0 - EPS && box.right <= win.x1 + EPS;

// Une ligne, un caractère ou un élément insécable appartient à la fenêtre qui contient son milieu.
const centerIn = (box, win) => {
  const y = (box.top + box.bottom) / 2;
  const x = (box.left + box.right) / 2;
  return y >= win.y0 && y < win.y1 && x >= win.x0 && x < win.x1;
};

// Masque les caractères [start, end) d'un nœud texte de la copie (enveloppe sans style propre).
function hideText(text, start, end) {
  let target = text;
  if (end < target.data.length) target.splitText(end);
  if (start > 0) target = target.splitText(start);
  const wrapper = text.ownerDocument.createElement(HIDDEN_TAG);
  wrapper.style.setProperty('visibility', 'hidden', 'important');
  target.before(wrapper);
  wrapper.appendChild(target);
}

// Paragraphe coupé entre deux pages : on ne garde que ses lignes de cette fenêtre.
function hideTextOutside(live, copy, win, geo) {
  const lines = geo.lines(live);
  if (!lines.length) return;
  const states = lines.map((line) => centerIn(line, win));
  if (states.every(Boolean)) return;
  if (!states.some(Boolean)) {
    hideText(copy, 0, copy.data.length);
    return;
  }
  // Suites de caractères dans / hors de la fenêtre (une espace fusionnée suit le caractère d'avant).
  const runs = [];
  let state = null;
  let from = 0;
  for (let i = 0; i < live.data.length; i += 1) {
    const box = geo.char(live, i);
    const current = box ? centerIn(box, win) : (state ?? true);
    if (state === null) state = current;
    if (current !== state) {
      runs.push([from, i, state]);
      from = i;
      state = current;
    }
  }
  runs.push([from, live.data.length, state]);
  // De la fin vers le début : les positions des suites précédentes restent valables.
  for (const [start, end, visible] of runs.reverse()) if (!visible && end > start) hideText(copy, start, end);
}

// Masque dans la copie tout ce que la fenêtre ne doit pas montrer.
function hideOutside(live, copy, win, geo) {
  for (const [node, twin] of childPairs(live, copy)) {
    if (node.nodeType === ELEMENT_NODE) {
      const box = geo.box(node);
      if (!box) hideOutside(node, twin, win, geo);
      else if (outside(box, win)) hide(twin);
      else if (inside(box, win)) continue;
      else if (isAtomic(node) || !node.firstChild) {
        if (!centerIn(box, win)) hide(twin);
      } else hideOutside(node, twin, win, geo);
    } else if (node.nodeType === TEXT_NODE && node.data.trim()) {
      hideTextOutside(node, twin, win, geo);
    }
  }
}

// Pages imprimables du document en couleur `element` (#resume-root), à insérer à côté de lui.
export function buildPrintPages(element) {
  const layout = paginateDesign(element);
  const { geo } = layout;
  const doc = element.ownerDocument;
  const base = documentCopy(element);
  const band = element.querySelector(':scope > .print-sidebar-bg');

  const container = doc.createElement('div');
  container.className = PRINT_PAGES_CLASS;
  for (const windows of pageWindows(layout)) {
    // La page porte les classes et les variables du modèle (couleurs, échelles).
    const page = element.cloneNode(false);
    page.removeAttribute('id');
    page.classList.add('print-page');
    if (band) page.appendChild(band.cloneNode(true));
    for (const win of windows) {
      if (win.y1 - win.y0 <= EPS) continue;
      const frame = doc.createElement('div');
      frame.className = 'print-window';
      frame.style.left = `${win.x0}px`;
      frame.style.top = `${win.pageY}px`;
      frame.style.width = `${win.x1 - win.x0}px`;
      frame.style.height = `${win.y1 - win.y0}px`;
      const content = base.cloneNode(true);
      content.style.left = `${-win.x0}px`;
      content.style.top = `${-win.y0}px`;
      hideOutside(element, content, win, geo);
      frame.appendChild(content);
      page.appendChild(frame);
    }
    container.appendChild(page);
  }
  return container;
}

export function removePrintPages(area) {
  area?.querySelectorAll(`:scope > .${PRINT_PAGES_CLASS}`).forEach((node) => node.remove());
}

// Avant l'impression : remplace les pages imprimables de la zone d'impression `area` par celles
// du document affiché. En cas d'échec, l'impression se fait sans elles (styles d'impression
// classiques du modèle).
export function preparePrintPages(area) {
  removePrintPages(area);
  const element = area?.firstElementChild;
  if (!element?.isConnected || !element.classList.contains('resume-container')) return;
  try {
    area.appendChild(buildPrintPages(element));
  } catch (err) {
    console.error('Découpage des pages pour l’impression impossible', err);
  }
}
