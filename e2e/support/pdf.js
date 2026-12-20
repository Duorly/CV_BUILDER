import { execFileSync } from 'node:child_process';

// Lecture des PDF avec poppler (pdftotext, pdfinfo) : ce que verra un logiciel de recrutement.

let available = null;
export function hasPoppler() {
  if (available === null) {
    try {
      execFileSync('pdfinfo', ['-v'], { stdio: 'ignore' });
      available = true;
    } catch {
      available = false;
    }
  }
  return available;
}

export const POPPLER_MISSING = 'poppler introuvable (pdftotext, pdfinfo) : installez-le, par ex. « brew install poppler » ou « apt install poppler-utils ».';

export function pdfInfo(file) {
  const out = execFileSync('pdfinfo', [file], { encoding: 'utf8' });
  const field = (name) => out.match(new RegExp(`^${name}:\\s*(.*)$`, 'm'))?.[1].trim() ?? '';
  return { pages: Number(field('Pages')), title: field('Title'), author: field('Author'), pageSize: field('Page size') };
}

export function pdfText(file, { first, last } = {}) {
  const args = [];
  if (first) args.push('-f', String(first));
  if (last) args.push('-l', String(last));
  return execFileSync('pdftotext', [...args, '-enc', 'UTF-8', file, '-'], { encoding: 'utf8' });
}

// Lignes non vides, espaces normalisées (pdftotext rend les espaces insécables en espaces).
export function pdfLines(file) {
  return pdfText(file)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

// Texte de chaque page : une page blanche donne une chaîne vide.
export function pdfPagesText(file) {
  const { pages } = pdfInfo(file);
  return Array.from({ length: pages }, (_, i) => pdfText(file, { first: i + 1, last: i + 1 }).replace(/\s+/g, ' ').trim());
}

// Liens cliquables du PDF (annotations), dans l'ordre.
export function pdfUrls(file) {
  return execFileSync('pdfinfo', ['-url', file], { encoding: 'utf8' })
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/)[2])
    .filter(Boolean);
}

// Polices du PDF : [{ name, type }] (« Type 3 » = glyphes dessinés, texte mal extrait).
export function pdfFonts(file) {
  return execFileSync('pdffonts', [file], { encoding: 'utf8' })
    .split('\n')
    .slice(2)
    .filter((line) => line.trim())
    .map((line) => ({ name: line.slice(0, 36).trim(), type: line.slice(37, 55).trim() }));
}

// Texte brut, dans l'ordre du flux (sans reconstruction des espaces par la géométrie).
export function pdfRawText(file) {
  return execFileSync('pdftotext', ['-raw', '-enc', 'UTF-8', file, '-'], { encoding: 'utf8' });
}

// Mots d'une page avec leur position, en mm depuis le haut et la gauche de la page : [{ text, top, bottom, left, right }].
export function pdfWordBoxes(file, page) {
  const out = execFileSync('pdftotext', ['-bbox', '-f', String(page), '-l', String(page), '-enc', 'UTF-8', file, '-'], {
    encoding: 'utf8',
  });
  const mm = (pt) => (Number(pt) * 25.4) / 72;
  return Array.from(out.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)).map(
    ([, xMin, yMin, xMax, yMax, text]) => ({ text, top: mm(yMin), bottom: mm(yMax), left: mm(xMin), right: mm(xMax) }),
  );
}

// Images du PDF : [{ page, width, height, type }] (type : « image » ou « smask », un masque de transparence).
export function pdfImages(file) {
  return execFileSync('pdfimages', ['-list', file], { encoding: 'utf8' })
    .split('\n')
    .slice(2)
    .filter((line) => line.trim())
    .map((line) => {
      const [page, , type, width, height] = line.trim().split(/\s+/);
      return { page: Number(page), type, width: Number(width), height: Number(height) };
    });
}

// Page rendue en niveaux de gris (0 noir – 255 blanc) : { width, height, data } (un octet par pixel).
export function pdfGrayImage(file, page, dpi = 30) {
  const pgm = execFileSync('pdftoppm', ['-r', String(dpi), '-gray', '-f', String(page), '-l', String(page), file], {
    maxBuffer: 64 * 1024 * 1024,
  });
  // En-tête PGM binaire : « P5 », largeur hauteur, valeur max, puis un octet par pixel.
  const header = pgm.toString('latin1', 0, 64).match(/^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/);
  return { width: Number(header[1]), height: Number(header[2]), data: pgm.subarray(header[0].length) };
}

// Niveau de gris d'un point d'une page, en fractions de sa largeur et de sa hauteur.
export function pdfGrayAt(file, page, xFrac, yFrac) {
  const { width, height, data } = pdfGrayImage(file, page);
  const x = Math.min(width - 1, Math.floor(xFrac * width));
  const y = Math.min(height - 1, Math.floor(yFrac * height));
  return data[y * width + x];
}

// Points d'une page de `a` que la page de `b` ne montre pas : ni au même endroit ni à un pixel près
// (lissage des bords), à plus de `threshold` niveaux de gris. Seuls comptent les points groupés (un
// voisin au moins dans le même cas) : un point isolé vient du lissage du texte, qui varie d'un fichier
// de police à l'autre ; un élément en plus ou en moins (puce, filet, icône) en compte plusieurs.
// → [{ x, y }] en pixels à `dpi`.
export function pdfStrayPixels(a, b, page, { dpi = 60, threshold = 60 } = {}) {
  const [one, two] = [pdfGrayImage(a, page, dpi), pdfGrayImage(b, page, dpi)];
  const strays = [];
  for (let y = 0; y < one.height; y += 1) {
    for (let x = 0; x < one.width; x += 1) {
      const value = one.data[y * one.width + x];
      let best = 255;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const [xx, yy] = [x + dx, y + dy];
          if (xx < 0 || yy < 0 || xx >= two.width || yy >= two.height) continue;
          best = Math.min(best, Math.abs(value - two.data[yy * two.width + xx]));
        }
      }
      if (best > threshold) strays.push({ x, y });
    }
  }
  const at = new Set(strays.map(({ x, y }) => y * one.width + x));
  const grouped = ({ x, y }) =>
    [-1, 0, 1].some((dy) => [-1, 0, 1].some((dx) => (dx || dy) && at.has((y + dy) * one.width + x + dx)));
  return strays.filter(grouped);
}

// Plus grand écart de teinte entre deux pages, sur les zones unies des deux côtés (cases de `cell` pixels
// à `dpi`, sans texte ni trait) : révèle un fond clair présent d'un côté seulement, trop pâle pour
// pdfStrayPixels. Le texte est laissé de côté : son lissage varie d'un fichier de police à l'autre.
export function pdfShadeDiff(a, b, page, { dpi = 30, cell = 6, flat = 6 } = {}) {
  const [one, two] = [pdfGrayImage(a, page, dpi), pdfGrayImage(b, page, dpi)];
  const [width, height] = [Math.min(one.width, two.width), Math.min(one.height, two.height)];
  const stats = (image, x0, y0) => {
    let [sum, min, max, count] = [0, 255, 0, 0];
    for (let y = y0; y < Math.min(y0 + cell, height); y += 1) {
      for (let x = x0; x < Math.min(x0 + cell, width); x += 1) {
        const value = image.data[y * image.width + x];
        [sum, min, max, count] = [sum + value, Math.min(min, value), Math.max(max, value), count + 1];
      }
    }
    return { mean: sum / count, flat: max - min <= flat };
  };
  let worst = 0;
  for (let y0 = 0; y0 < height; y0 += cell) {
    for (let x0 = 0; x0 < width; x0 += cell) {
      const [p, q] = [stats(one, x0, y0), stats(two, x0, y0)];
      if (p.flat && q.flat) worst = Math.max(worst, Math.abs(p.mean - q.mean));
    }
  }
  return worst;
}
