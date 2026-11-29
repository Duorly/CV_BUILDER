// Export CSV lisible par Excel en français : séparateur « ; » (la virgule y est
// le séparateur décimal) et BOM UTF-8, sans lequel Excel affiche mal les accents.

export const CSV_SEPARATOR = ';';
export const CSV_MIME = 'text/csv;charset=utf-8';
const BOM = '﻿';

// Une cellule commençant par = + - @ serait exécutée comme formule par Excel
// (« - relancer » afficherait #NOM?) : on la préfixe d'une apostrophe.
const FORMULA_START = /^[=+\-@\t\r]/;

export function escapeCsvCell(value, separator = CSV_SEPARATOR) {
  let cell = value == null ? '' : String(value);
  if (FORMULA_START.test(cell)) cell = `'${cell}`;
  if (cell.includes('"') || cell.includes(separator) || /[\r\n]/.test(cell)) {
    return `"${cell.replace(/"/g, '""')}"`;
  }
  return cell;
}

// rows : tableau de lignes (la première est généralement l'en-tête).
export function toCsv(rows, { separator = CSV_SEPARATOR, bom = true } = {}) {
  const lines = rows.map((row) => row.map((cell) => escapeCsvCell(cell, separator)).join(separator));
  return `${bom ? BOM : ''}${lines.join('\r\n')}\r\n`;
}

// ── Lecture ───────────────────────────────────────────────────────────────

// Séparateur le plus fréquent sur la première ligne (hors guillemets). À égalité, « ; » :
// celui d'Excel en français.
function detectSeparator(text) {
  const counts = { ';': 0, ',': 0, '\t': 0 };
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && ch in counts) counts[ch] += 1;
  }
  return Object.entries(counts).reduce((best, entry) => (entry[1] > best[1] ? entry : best), [';', 0])[0];
}

// CSV enregistré par Excel, LibreOffice ou Google Sheets : séparateur « ; », « , » ou tabulation,
// cellules entre guillemets (guillemets doublés, retours à la ligne), BOM. Retourne les lignes
// (tableaux de cellules), sans les lignes entièrement vides.
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^﻿/, '');
  const separator = detectSeparator(src);
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === separator) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

// Excel enregistre « CSV (séparateur : point-virgule) » en Windows-1252, pas en UTF-8 : un
// fichier qui n'est pas de l'UTF-8 valide est relu dans cet encodage (sinon « Société » → « Soci�t� »).
export function decodeCsvBytes(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}
