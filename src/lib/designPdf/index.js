// PDF design en téléchargement direct : le modèle en couleur du CV, tel que l'affiche le navigateur,
// écrit en PDF texte sans passer par la fenêtre d'impression.
//
// 1. Le modèle est affiché hors de l'écran, à sa taille réelle (le même composant que l'aperçu, sans
//    l'indicateur de saut de page), et l'on attend ses polices et sa photo.
// 2. capture.js relève ses pages (même découpage que l'impression), ses boîtes, son texte, ses images.
// 3. fonts.js choisit pour chaque caractère la police que le navigateur a utilisée et la charge.
// 4. writer.js écrit le PDF.
// Chargé à la demande (lib/pdfExport.js) : pdfkit et fontkit ne pèsent pas sur le démarrage de l'app.

import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { create as createFont } from 'fontkit';
import { resumeTemplate } from '../../components/templates/registry';
import { captureDesign } from './capture';
import { createFontResolver, fontFaceIndex, guardEmptyGlyphs, loadFontFile } from './fonts';
import { writeDesignPdf } from './writer';

export const HOST_CLASS = 'design-pdf-host';
const FONT_WAIT_MS = 5000;
const MISSING_LIMIT = 8;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Polices et images du modèle prêtes : la mise en page ne bougera plus.
async function settle(element) {
  const fonts = element.ownerDocument.fonts;
  void element.offsetHeight; // la mise en page déclenche le chargement des polices utilisées
  for (let i = 0; i < 3 && fonts?.status === 'loading'; i += 1) {
    await Promise.race([fonts.ready, delay(FONT_WAIT_MS)]).catch(() => {});
  }
  const images = Array.from(element.querySelectorAll('img'));
  await Promise.all(
    images.map((img) =>
      img.complete
        ? img.decode?.().catch(() => {})
        : new Promise((resolve) => {
            img.addEventListener('load', resolve, { once: true });
            img.addEventListener('error', resolve, { once: true });
          }),
    ),
  );
  await delay(0);
}

// Face de chaque caractère (char.face, char.out : texte écrit). Ce qu'aucune police ne peut écrire
// (emoji…) est omis du PDF et listé dans `missing`.
async function assignFaces(capture, resolve) {
  const styles = new Map(capture.styles.map((style) => [style.key, style]));
  const missing = new Set();
  const substitutes = new Set();
  for (const item of capture.items) {
    if (item.kind !== 'text') continue;
    const style = styles.get(item.style);
    for (const char of item.chars) {
      let face = null;
      let out = '';
      for (const ch of char.text) {
        const found = await resolve(style, ch.codePointAt(0));
        if (!found || (face && found.face.fontKey !== face.fontKey)) continue;
        face ??= found.face;
        out += String.fromCodePoint(found.codePoint);
      }
      if (!face) {
        if (missing.size < MISSING_LIMIT) missing.add(char.source);
        continue;
      }
      char.face = face;
      char.out = out;
      if (face.substitute) substitutes.add(`${face.substitute.from}|${face.substitute.to}`);
    }
  }
  return {
    missing: [...missing],
    substitutes: [...substitutes].map((pair) => {
      const [from, to] = pair.split('|');
      return { from, to };
    }),
  };
}

// → { blob, pages, missing: [caractères omis], substitutes: [{ from, to }] (polices remplacées) }.
// data et settings : déjà normalisés. meta : { title, author, subject } du PDF.
export async function renderDesignPdf({ data, settings, meta = {} }) {
  // Hors du rendu React en cours (la fenêtre Télécharger appelle ceci depuis un effet).
  await delay(0);
  const doc = document;
  const host = doc.createElement('div');
  host.className = HOST_CLASS;
  host.setAttribute('aria-hidden', 'true');
  // Hors de l'écran mais mis en page : pas de visibility: hidden, qui passerait au document relevé.
  host.style.cssText = 'position:fixed;top:0;left:-100000px;width:210mm;margin:0;padding:0;pointer-events:none;z-index:-1';
  doc.body.appendChild(host);
  const root = createRoot(host);
  try {
    const Template = resumeTemplate('design', settings.designStyle);
    const props = { data, settings: { ...settings, template: 'design' }, thumbnail: true };
    flushSync(() => root.render(createElement(Template, props)));
    const element = host.firstElementChild;
    if (!element) throw new Error('Modèle non affiché');
    await settle(element);
    const capture = captureDesign(element);
    const resolve = createFontResolver({
      index: fontFaceIndex(doc),
      load: (url) => loadFontFile(url, (bytes) => guardEmptyGlyphs(createFont(bytes))),
    });
    const { missing, substitutes } = await assignFaces(capture, resolve);
    const blob = await writeDesignPdf(capture, { ...meta, lang: settings.lang });
    return { blob, pages: capture.pages.length, missing, substitutes };
  } finally {
    root.unmount();
    host.remove();
  }
}
