import { describe, expect, it } from 'vitest';
import { CSV_SEPARATOR, decodeCsvBytes, escapeCsvCell, parseCsv, toCsv } from '../csv';

describe('escapeCsvCell', () => {
  it('laisse intactes les valeurs simples', () => {
    expect(escapeCsvCell('Decathlon')).toBe('Decathlon');
    expect(escapeCsvCell('Chargée de communication, junior')).toBe('Chargée de communication, junior');
  });

  it('transforme null et undefined en cellule vide', () => {
    expect(escapeCsvCell(null)).toBe('');
    expect(escapeCsvCell(undefined)).toBe('');
    expect(escapeCsvCell(42)).toBe('42');
  });

  it('entoure de guillemets une valeur contenant le séparateur', () => {
    expect(CSV_SEPARATOR).toBe(';');
    expect(escapeCsvCell('Lyon; Paris')).toBe('"Lyon; Paris"');
  });

  it('double les guillemets', () => {
    expect(escapeCsvCell('Poste "senior"')).toBe('"Poste ""senior"""');
  });

  it('protège les retours à la ligne', () => {
    expect(escapeCsvCell('ligne 1\nligne 2')).toBe('"ligne 1\nligne 2"');
    expect(escapeCsvCell('ligne 1\r\nligne 2')).toBe('"ligne 1\r\nligne 2"');
  });

  it('neutralise les débuts de formule Excel', () => {
    expect(escapeCsvCell('=SOMME(A1:A2)')).toBe("'=SOMME(A1:A2)");
    expect(escapeCsvCell('- relancer lundi')).toBe("'- relancer lundi");
    expect(escapeCsvCell('+33 6 12 34 56 78')).toBe("'+33 6 12 34 56 78");
    expect(escapeCsvCell('@contact')).toBe("'@contact");
  });

  it('accepte un autre séparateur', () => {
    expect(escapeCsvCell('a,b', ',')).toBe('"a,b"');
    expect(escapeCsvCell('a;b', ',')).toBe('a;b');
  });
});

describe('toCsv', () => {
  it('commence par le BOM UTF-8 et termine chaque ligne par CRLF', () => {
    const csv = toCsv([
      ['Entreprise', 'Poste'],
      ['Société Générale', 'Chargée de com'],
    ]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toBe('﻿Entreprise;Poste\r\nSociété Générale;Chargée de com\r\n');
  });

  it('peut omettre le BOM', () => {
    expect(toCsv([['a', 'b']], { bom: false })).toBe('a;b\r\n');
  });

  it('garde une cellule multiligne dans une seule ligne logique', () => {
    const csv = toCsv([['Notes'], ['Appel RH\n"très positif"; à relancer']], { bom: false });
    expect(csv).toBe('Notes\r\n"Appel RH\n""très positif""; à relancer"\r\n');
  });

  it('conserve les cellules vides', () => {
    expect(toCsv([['a', '', null, 'd']], { bom: false })).toBe('a;;;d\r\n');
  });
});

describe('parseCsv', () => {
  it('lit un CSV d’Excel en français (« ; », BOM, CRLF)', () => {
    expect(parseCsv('\uFEFFEntreprise;Poste\r\nDecathlon;Vendeuse\r\n')).toEqual([
      ['Entreprise', 'Poste'],
      ['Decathlon', 'Vendeuse'],
    ]);
  });

  it('détecte la virgule et la tabulation', () => {
    expect(parseCsv('Entreprise,Poste\nFnac,"Vendeuse, conseil"')).toEqual([
      ['Entreprise', 'Poste'],
      ['Fnac', 'Vendeuse, conseil'],
    ]);
    expect(parseCsv('Entreprise\tPoste\nFnac\tVendeuse')).toEqual([
      ['Entreprise', 'Poste'],
      ['Fnac', 'Vendeuse'],
    ]);
  });

  it('gère les guillemets doublés et les retours à la ligne dans une cellule', () => {
    expect(parseCsv('Notes;Poste\n"Dit ""urgent""\nà relancer";Vendeuse')).toEqual([
      ['Notes', 'Poste'],
      ['Dit "urgent"\nà relancer', 'Vendeuse'],
    ]);
  });

  it('relit ce que toCsv écrit et ignore les lignes vides', () => {
    const csv = toCsv([
      ['Entreprise', 'Notes'],
      ['Fnac', '- relancer; vite'],
    ]);
    expect(parseCsv(`${csv}\r\n;\r\n`)).toEqual([
      ['Entreprise', 'Notes'],
      ['Fnac', "'- relancer; vite"],
    ]);
    expect(parseCsv('')).toEqual([]);
  });
});

describe('decodeCsvBytes', () => {
  it('lit l’UTF-8 et, à défaut, le Windows-1252 d’Excel', () => {
    expect(decodeCsvBytes(new TextEncoder().encode('Société'))).toBe('Société');
    expect(decodeCsvBytes(new Uint8Array([0x53, 0x6f, 0x63, 0x69, 0xe9, 0x74, 0xe9]))).toBe('Société');
  });
});
