import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { inflateSync } from 'node:zlib';
import { create as createFont } from 'fontkit';
import { describe, expect, it, vi } from 'vitest';
import {
  fitRadii,
  inWinAnsi,
  innerRadii,
  isInvisibleChar,
  isSpaceSeparator,
  matchFaces,
  parseColor,
  parseFontFamilies,
  parseUnicodeRange,
  parseWeightRange,
  pickWeight,
  resolveRadii,
  transformText,
} from '../designPdf/css';
import { createFontResolver, fontFaceIndex, fontFileUrl, guardEmptyGlyphs } from '../designPdf/fonts';
import { belongsTo, glyphCommands, layoutUnit, num, pageSnap, wordSpans, writeDesignPdf } from '../designPdf/writer';

// PDF design direct (src/lib/designPdf/) : lecture des valeurs CSS, choix des polices, écriture du PDF.
// Le relevé de l'aperçu et le rendu complet sont vérifiés dans Chrome : e2e/pdf-design.spec.js.

// pdfkit tel que l'app l'utilise : sa version pour navigateur (celle de Node lit ses polices sur le disque).
vi.mock('pdfkit', () => import('../../../node_modules/pdfkit/js/pdfkit.browser.mjs'));

describe('valeurs CSS', () => {
  it('lit les couleurs calculées, et rien pour le transparent', () => {
    expect(parseColor('rgb(17, 24, 39)')).toEqual([17, 24, 39, 1]);
    expect(parseColor('rgba(0, 0, 0, 0.1)')).toEqual([0, 0, 0, 0.1]);
    expect(parseColor('rgb(17 24 39 / 50%)')).toEqual([17, 24, 39, 0.5]);
    expect(parseColor('#2563eb')).toEqual([37, 99, 235, 1]);
    expect(parseColor('#fff')).toEqual([255, 255, 255, 1]);
    expect(parseColor('#00000080')).toEqual([0, 0, 0, 128 / 255]);
    for (const none of ['transparent', 'rgba(0, 0, 0, 0)', '', null, 'currentcolor', '#12345']) expect(parseColor(none)).toBeNull();
  });

  it('sépare les familles de polices, guillemets retirés', () => {
    expect(parseFontFamilies('"Open Sans", Helvetica, Arial, sans-serif')).toEqual(['Open Sans', 'Helvetica', 'Arial', 'sans-serif']);
    expect(parseFontFamilies("'IBM Plex Sans', \"A, B\"")).toEqual(['IBM Plex Sans', 'A, B']);
    expect(parseFontFamilies('')).toEqual([]);
  });

  it('lit les plages unicode-range, jokers compris', () => {
    expect(parseUnicodeRange('U+0000-00FF, U+0131, U+02??')).toEqual([
      [0, 0xff],
      [0x131, 0x131],
      [0x200, 0x2ff],
    ]);
    expect(parseUnicodeRange('')).toEqual([[0, 0x10ffff]]);
  });

  it('choisit la graisse comme CSS Fonts : au-dessus pour le gras, en dessous pour le léger', () => {
    expect(parseWeightRange('400')).toEqual([400, 400]);
    expect(parseWeightRange('100 900')).toEqual([100, 900]);
    expect(parseWeightRange('bold')).toEqual([700, 700]);
    const faces = [
      [300, 300],
      [400, 400],
      [700, 700],
    ];
    expect(pickWeight(faces, 600)).toBe(700);
    expect(pickWeight(faces, 800)).toBe(700);
    expect(pickWeight(faces, 500)).toBe(400);
    expect(pickWeight(faces, 200)).toBe(300);
    expect(pickWeight([[100, 900]], 650)).toBe(650);
    expect(pickWeight([], 400)).toBeNull();
  });

  it('retient le style avant la graisse : une face droite plutôt que rien pour l’italique', () => {
    const faces = [
      { style: 'normal', weight: [400, 400], url: 'r400' },
      { style: 'normal', weight: [700, 700], url: 'r700' },
      { style: 'italic', weight: [400, 400], url: 'i400' },
    ];
    expect(matchFaces(faces, 700, true).map((f) => f.url)).toEqual(['i400']);
    expect(matchFaces(faces, 700, false).map((f) => f.url)).toEqual(['r700']);
    expect(matchFaces(faces.slice(0, 2), 400, true).map((f) => f.url)).toEqual(['r400']);
  });

  it('calcule les coins arrondis et les réduit quand ils se chevauchent', () => {
    expect(resolveRadii(['0px', '0px', '0px', '0px'], 10, 10)).toBeNull();
    expect(resolveRadii(['50%', '50%', '50%', '50%'], 10, 6)).toEqual([
      [5, 3],
      [5, 3],
      [5, 3],
      [5, 3],
    ]);
    // 8 + 8 sur un côté de 10 : tous les rayons × 10/16.
    expect(resolveRadii(['8px', '8px', '0px', '0px'], 10, 20)[0]).toEqual([5, 5]);
    // Une puce ronde de 5,3 px calée sur 5 px reste ronde.
    expect(fitRadii(resolveRadii(['50%', '50%', '50%', '50%'], 5.3, 5.3), 5, 5)).toEqual(Array(4).fill([2.5, 2.5]));
    expect(fitRadii(null, 5, 5)).toBeNull();
    expect(innerRadii([[6, 6], [6, 6], [1, 1], [0, 0]], [2, 2, 2, 2])).toEqual([
      [4, 4],
      [4, 4],
      [0, 0],
      [0, 0],
    ]);
    expect(innerRadii([[1, 1], [1, 1], [1, 1], [1, 1]], [2, 2, 2, 2])).toBeNull();
  });

  it('applique text-transform caractère par caractère', () => {
    expect(transformText('é', 'uppercase', 'fr')).toBe('É');
    expect(transformText('i', 'uppercase', 'tr')).toBe('İ');
    expect(transformText('a', 'capitalize', 'fr', true)).toBe('A');
    expect(transformText('a', 'capitalize', 'fr', false)).toBe('a');
    expect(transformText('A', 'lowercase', 'fr')).toBe('a');
    expect(transformText('a', 'none', 'fr')).toBe('a');
  });

  it('reconnaît les espaces, les caractères invisibles et le jeu des polices standard', () => {
    for (const cp of [0x20, 0xa0, 0x2009, 0x202f]) expect(isSpaceSeparator(cp)).toBe(true);
    expect(isSpaceSeparator(0x41)).toBe(false);
    for (const cp of [0xad, 0x200b, 0xfe0f, 0xfeff]) expect(isInvisibleChar(cp)).toBe(true);
    expect(isInvisibleChar(0x41)).toBe(false);
    for (const ch of ['A', 'é', '€', 'œ', '’', '–']) expect(inWinAnsi(ch.codePointAt(0))).toBe(true);
    for (const ch of ['Ł', 'Ș', '✨']) expect(inWinAnsi(ch.codePointAt(0))).toBe(false);
  });
});

describe('polices', () => {
  it('prend le WOFF d’un @font-face, jamais le WOFF2', () => {
    const base = 'http://localhost/assets/index.css';
    expect(fontFileUrl('url("/f/a.woff2") format("woff2"), url("/f/a.woff") format("woff")', base)).toBe('http://localhost/f/a.woff');
    expect(fontFileUrl('url(a.ttf)', base)).toBe('http://localhost/assets/a.ttf');
    expect(fontFileUrl('url("/f/a.woff2") format("woff2")', base)).toBeNull();
    expect(fontFileUrl('local("Inter")', base)).toBeNull();
  });

  it('relève les @font-face des feuilles de style, hors des règles @media qui ne s’appliquent pas', () => {
    const style = (values) => ({ getPropertyValue: (name) => values[name] || '' });
    const face = (family, weight, extra = {}) => ({
      type: 5,
      style: style({
        'font-family': `"${family}"`,
        src: `url("/f/${family}-${weight}.woff2") format("woff2"), url("/f/${family}-${weight}.woff") format("woff")`,
        'font-weight': String(weight),
        ...extra,
      }),
    });
    const doc = {
      baseURI: 'http://localhost/',
      defaultView: { matchMedia: (query) => ({ matches: query === 'screen' }) },
      styleSheets: [
        {
          href: 'http://localhost/assets/index.css',
          cssRules: [
            face('Lora', 400, { 'unicode-range': 'U+0000-00FF' }),
            face('Lora', 700, { 'font-style': 'italic' }),
            { type: 4, media: { mediaText: 'print' }, cssRules: [face('Ignorée', 400)] },
            { type: 4, media: { mediaText: 'screen' }, cssRules: [face('Inter', 400)] },
          ],
        },
        { disabled: true, cssRules: [face('Désactivée', 400)] },
        {
          get cssRules() {
            throw new Error('feuille d’une autre origine');
          },
        },
      ],
    };
    const index = fontFaceIndex(doc);
    expect([...index.keys()]).toEqual(['lora', 'inter']);
    expect(index.get('lora')).toEqual([
      { family: 'Lora', weight: [400, 400], style: 'normal', ranges: [[0, 0xff]], url: 'http://localhost/f/Lora-400.woff', order: 1 },
      { family: 'Lora', weight: [700, 700], style: 'italic', ranges: [[0, 0x10ffff]], url: 'http://localhost/f/Lora-700.woff', order: 2 },
    ]);
  });

  describe('choix de la face de chaque caractère', () => {
    const fakeFont = (chars) => ({ hasGlyphForCodePoint: (cp) => chars.includes(String.fromCodePoint(cp)) });
    const fonts = {
      'latin-400': fakeFont('ABCabc '),
      'latin-700': fakeFont('ABCabc '),
      'ext-400': fakeFont('Łł'),
    };
    const index = new Map([
      [
        'inter',
        [
          { family: 'Inter', weight: [400, 400], style: 'normal', ranges: [[0, 0xff]], url: 'latin-400', order: 1 },
          { family: 'Inter', weight: [700, 700], style: 'normal', ranges: [[0, 0xff]], url: 'latin-700', order: 2 },
          { family: 'Inter', weight: [400, 400], style: 'normal', ranges: [[0x100, 0x24f]], url: 'ext-400', order: 3 },
        ],
      ],
      ['solo', [{ family: 'Solo', weight: [400, 400], style: 'normal', ranges: [[0, 0x10ffff]], url: 'latin-400', order: 4 }]],
    ]);
    const loads = [];
    const resolve = createFontResolver({
      index,
      load: async (url) => {
        loads.push(url);
        return fonts[url];
      },
    });
    const style = (families, weight = 400, extra = {}) => ({
      key: `${families.join(',')}|${weight}|${JSON.stringify(extra)}`,
      families,
      weight,
      italic: false,
      synthesis: { weight: true, style: true },
      ...extra,
    });
    const cp = (ch) => ch.codePointAt(0);

    it('prend la face de la graisse demandée, dans la plage du caractère', async () => {
      expect((await resolve(style(['Inter']), cp('A'))).face).toMatchObject({ fontKey: 'latin-400', kind: 'embedded', syntheticBold: false });
      expect((await resolve(style(['Inter'], 700), cp('A'))).face.fontKey).toBe('latin-700');
      expect((await resolve(style(['Inter']), cp('Ł'))).face.fontKey).toBe('ext-400');
      // Graisse retenue pour toute la famille (700) : « Ł », absent de ce fichier, passe à la famille suivante.
      expect(await resolve(style(['Inter'], 600), cp('Ł'))).toBeNull();
      // Gras et italique simulés quand la famille n'en a pas, sauf font-synthesis contraire.
      expect((await resolve(style(['Solo'], 600), cp('A'))).face).toMatchObject({ fontKey: 'latin-400', syntheticBold: true });
      expect((await resolve(style(['Solo'], 600, { synthesis: { weight: false } }), cp('A'))).face.syntheticBold).toBe(false);
      expect((await resolve(style(['Solo'], 400, { italic: true }), cp('a'))).face.syntheticItalic).toBe(true);
    });

    it('passe à la famille suivante, puis aux polices standard du PDF', async () => {
      // « œ » : hors des fichiers d'Inter, écrit en Helvetica (police de secours de la liste).
      expect((await resolve(style(['Inter', 'Helvetica', 'Arial']), cp('œ'))).face).toEqual({
        fontKey: 'Helvetica',
        kind: 'standard',
        name: 'Helvetica',
        syntheticBold: false,
        syntheticItalic: false,
        substitute: null,
      });
      expect((await resolve(style(['Georgia', 'serif'], 700, { italic: true }), cp('a'))).face).toMatchObject({
        name: 'Times-BoldItalic',
        substitute: { from: 'Georgia', to: 'Times' },
      });
      // Hors du jeu Windows-1252 : aucune police du PDF ne l'a.
      expect(await resolve(style(['Inter', 'Helvetica']), cp('Ș'))).toBeNull();
      expect(await resolve(style(['Inter', 'Helvetica']), cp('✨'))).toBeNull();
    });

    it('remplace une espace que la police n’a pas par une espace ordinaire', async () => {
      const result = await resolve(style(['Inter']), 0x202f);
      expect(result.codePoint).toBe(0x20);
      expect(result.face.fontKey).toBe('latin-400');
    });

    it('mémorise chaque réponse', async () => {
      const count = loads.length;
      await resolve(style(['Inter']), cp('A'));
      await resolve(style(['Inter']), cp('A'));
      expect(loads.length).toBe(count);
    });
  });

  it('lit un glyphe vide placé en dernier dans le fichier (espace insécable d’IBM Plex Serif)', () => {
    const require = createRequire(import.meta.url);
    const file = require.resolve('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-400-normal.woff');
    const font = guardEmptyGlyphs(createFont(readFileSync(file)));
    const nbsp = font.glyphForCodePoint(0xa0);
    expect(nbsp.id).toBe(font.numGlyphs - 1);
    expect(nbsp.advanceWidth).toBeGreaterThan(0);
    expect(font.layout('a\u00a0b').glyphs).toHaveLength(3);
    // Les autres glyphes gardent leur boîte.
    expect(font.glyphForCodePoint(0x41).cbox.height).toBeGreaterThan(0);
  });
});

describe('écriture du PDF', () => {
  it('écrit les nombres sans notation exponentielle ni « -0 »', () => {
    expect(num(1.23456)).toBe('1.235');
    expect(num(-0.0001)).toBe('0');
    expect(num(1e-7)).toBe('0');
    expect(num(12)).toBe('12');
  });

  it('replace chaque glyphe à sa position relevée, en millièmes de corps', () => {
    const glyphs = [
      { hex: '0001', advance: 5, xAdvance: 5, left: 10 },
      { hex: '0002', advance: 5, xAdvance: 5, left: 15 },
      { hex: '0003', advance: 5, xAdvance: 4, left: 22 },
      { hex: '0004', advance: 5, xAdvance: 5, left: null },
    ];
    // 3e glyphe 2 px plus loin que la chasse (corps 10 : -200) ; le 4e suit le crénage (-1 px : 100).
    expect(glyphCommands(glyphs, 10, 10)).toBe('<00010002> -200 <0003> 100 <0004>');
  });

  it('place chaque élément sur la page qui contient son milieu, un fond sur chaque page qu’il touche', () => {
    const win = { x0: 0, x1: 100, y0: 100, y1: 200, pageY: 40 };
    const rect = { left: 10, right: 20, top: 150, bottom: 190 };
    expect(belongsTo({ rule: 'center', rect }, win)).toBe(true);
    // À cheval sur la fin de la tranche : une ligne de texte va à la page suivante, un fond est sur les deux.
    const across = { ...rect, top: 190, bottom: 230 };
    expect(belongsTo({ rule: 'center', rect: across }, win)).toBe(false);
    expect(belongsTo({ rule: 'clip', rect: across }, win)).toBe(true);
    expect(belongsTo({ rule: 'clip', rect: { ...across, top: 200 } }, win)).toBe(false);
  });

  it('cale les boîtes sur le pixel entier de la page, comme Chrome', () => {
    expect(layoutUnit(45.3543307)).toBe(45.34375);
    expect(layoutUnit(-975.8132)).toBe(-975.8125);
    const snap = pageSnap(-975.5);
    expect(snap.y(1110.8)).toBe(1110.5);
    expect(snap.rect({ left: 179.89, top: 1110.8, right: 185.17, bottom: 1116.1 })).toEqual({
      left: 180,
      top: 1110.5,
      right: 185,
      bottom: 1116.5,
    });
  });

  it('sépare les mots et les espaces', () => {
    const chars = [...'Le  CV'].map((out) => ({ out }));
    expect(wordSpans(chars)).toEqual([
      [0, 1],
      [2, 2],
      [3, 3],
      [4, 5],
    ]);
  });

  it('écrit une page A4 par page de l’aperçu, texte et fonds compris', async () => {
    const face = {
      fontKey: 'Times-Roman',
      kind: 'standard',
      name: 'Times-Roman',
      substitute: { from: 'Georgia', to: 'Times' },
    };
    const chars = [...'Camille Martin'].map((out, i) => ({ out, left: 20 + i * 9, right: 29 + i * 9, face }));
    const text = {
      kind: 'text',
      rect: { left: 20, right: 146, top: 30, bottom: 50 },
      top: 30,
      chars,
      style: 's',
      color: [17, 24, 39, 1],
      letterSpacing: 0,
      decoration: null,
      rule: 'center',
    };
    const box = (rect, background, rule) => ({ kind: 'box', rect, background, borders: null, radii: null, rule });
    const blob = await writeDesignPdf(
      {
        width: 794,
        pages: [[{ x0: 0, x1: 794, y0: 0, y1: 1000, pageY: 0 }], [{ x0: 0, x1: 794, y0: 1000, y1: 1100, pageY: 45.35 }]],
        items: [text, box({ left: 10.4, right: 100.6, top: 60.2, bottom: 61.4 }, [37, 99, 235, 1], 'clip')],
        links: [{ rect: { left: 20, right: 146, top: 30, bottom: 50 }, href: 'mailto:camille@example.com' }],
        band: box({ left: 0, right: 254, top: 0, bottom: 1122.52 }, [249, 250, 251, 1], 'page'),
        styles: [{ key: 's', size: 16, baseline: 12.3 }],
      },
      { title: 'CV_Camille_Martin_couleur', author: 'Camille Martin', lang: 'fr' },
    );
    expect(blob.type).toBe('application/pdf');
    const bytes = Buffer.from(await blob.arrayBuffer());
    const raw = bytes.toString('latin1');
    expect(raw.startsWith('%PDF-')).toBe(true);
    expect(raw.match(/\/Type \/Page\b/g)).toHaveLength(2);
    expect(raw).toContain('/MediaBox [0 0 595.28 841.89]');
    expect(raw).toContain('/BaseFont /Times-Roman');
    expect(raw).toContain('(mailto:camille@example.com)');
    const streams = [...raw.matchAll(/stream\r?\n/g)]
      .map((m) => {
        const start = m.index + m[0].length;
        try {
          return inflateSync(bytes.subarray(start, raw.indexOf('endstream', start))).toString('latin1');
        } catch {
          return '';
        }
      })
      .join('\n');
    // Ligne de base calée au pixel (30 + 12,3 → 42) ; police de remplacement étirée mot par mot.
    expect(streams).toMatch(/1 0 0 -1 20 42 Tm/);
    expect(streams).toMatch(/1 0 0 -1 92 42 Tm/);
    expect(streams).toMatch(/[\d.]+ Tz/);
    // Fond calé au pixel : 10,4 → 10, 60,2 → 60, 1 px de haut.
    expect(streams).toContain('10 60 91 1 re');
  });

  it('place chaque lettre où le navigateur la dessine, sauf si ses positions sont arrondies (Safari)', async () => {
    const require = createRequire(import.meta.url);
    const file = require.resolve('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-400-normal.woff');
    const font = guardEmptyGlyphs(createFont(readFileSync(file)));
    const face = { fontKey: 'plex-serif-400', kind: 'embedded', font };
    const size = 20;
    // Positions des lettres de « Martin » selon les chasses de la police (crénage compris), à partir de x.
    const { positions } = font.layout('Martin');
    const lettersFrom = (x, round = (v) => v) => {
      let pen = x;
      return [...'Martin'].map((out, i) => {
        const left = pen;
        pen += (positions[i].xAdvance * size) / font.unitsPerEm;
        return { out, face, left: round(left), right: round(pen) };
      });
    };
    const tj = async (chars, roundedChars) => {
      const text = { kind: 'text', rect: { left: 20, right: 90, top: 30, bottom: 55 }, top: 30, chars, roundedChars };
      Object.assign(text, { style: 's', color: [17, 24, 39, 1], letterSpacing: 0, decoration: null, rule: 'center' });
      const blob = await writeDesignPdf({
        width: 794,
        pages: [[{ x0: 0, x1: 794, y0: 0, y1: 1000, pageY: 0 }]],
        items: [text],
        links: [],
        band: null,
        styles: [{ key: 's', size, baseline: 16 }],
      });
      const bytes = Buffer.from(await blob.arrayBuffer());
      const raw = bytes.toString('latin1');
      const streams = [...raw.matchAll(/stream\r?\n/g)].map((m) => {
        const start = m.index + m[0].length;
        try {
          return inflateSync(bytes.subarray(start, raw.indexOf('endstream', start))).toString('latin1');
        } catch {
          return '';
        }
      });
      return streams.join('\n').match(/\[([^\]]*)\] TJ/)[1];
    };
    const exact = await tj(lettersFrom(20), false);
    // Positions relevées à une fraction de pixel des chasses : sans arrondi signalé (Chrome, qui dessine
    // le texte là où il le dit), chaque lettre va à sa position relevée.
    const rounded = lettersFrom(20.3, Math.round);
    expect(await tj(rounded, false)).not.toBe(exact);
    expect((await tj(rounded, false)).match(/<[0-9a-f]+>/g).length).toBeGreaterThan(2);
    // Safari arrondit seulement les positions qu'il donne : le mot part de la sienne, ses lettres
    // suivent les chasses de la police, comme sans arrondi.
    expect(await tj(rounded, true)).toBe(exact);
  });
});
