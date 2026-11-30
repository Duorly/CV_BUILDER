#!/usr/bin/env node
// Trouve les adresses de recrutement publiées sur les sites d'une liste d'entreprises, et écrit un
// CSV à importer dans CV Builder (Candidatures → « Importer une liste… »).
//
//   npm run adresses -- entreprises.csv
//   npm run adresses -- entreprises.csv --sortie adresses.csv --pages 6 --avec-introuvables
//
// Règles de lecture (robots.txt, délais, adresses gardées ou écartées) : scripts/lib/recruitingEmails.js.

import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { decodeCsvBytes } from '../src/lib/csv.js';
import {
  companyName,
  crawlSites,
  DEFAULTS,
  RANK_LABELS,
  readSiteList,
  resultsToCsv,
  summarize,
} from './lib/recruitingEmails.js';

const HELP = `Trouve les adresses de recrutement publiées sur les sites d'une liste d'entreprises.

Usage : npm run adresses -- <liste.csv> [options]

La liste : un CSV avec une ligne de titres (Entreprise ; Site ; Poste ; Notes, dans l'ordre de
votre choix), ou un simple fichier texte avec un site par ligne.

Options :
  --sortie <fichier>     CSV écrit (par défaut : adresses-recrutement.csv)
  --pages <n>            pages demandées au plus par site (par défaut : ${DEFAULTS.maxPages}, au plus 15)
  --delai <ms>           délai entre deux requêtes au même site (par défaut : ${DEFAULTS.delayMs}, au moins 1000)
  --paralleles <n>       sites lus en même temps (par défaut : ${DEFAULTS.concurrency}, au plus 8)
  --avec-introuvables    garder aussi les entreprises sans adresse trouvée
  --aide                 afficher cette aide

Seules les adresses publiées par chaque entreprise sur son propre site sont relevées, et
robots.txt est respecté. Le CSV s'importe dans CV Builder : onglet Candidatures,
« Importer une liste… ». Relisez chaque e-mail avant de l'envoyer.`;

const clamp = (value, min, max, fallback) => {
  if (value === undefined) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      sortie: { type: 'string' },
      pages: { type: 'string' },
      delai: { type: 'string' },
      paralleles: { type: 'string' },
      'avec-introuvables': { type: 'boolean' },
      aide: { type: 'boolean' },
    },
  });
  if (values.aide || positionals.length !== 1) {
    console.log(HELP);
    if (!values.aide) process.exitCode = 1;
    return;
  }

  const [input] = positionals;
  const output = values.sortie || 'adresses-recrutement.csv';
  const entries = readSiteList(decodeCsvBytes(await readFile(input)));
  if (!entries.length) {
    console.error(`Aucune entreprise trouvée dans ${input}.`);
    process.exitCode = 1;
    return;
  }

  const options = {
    maxPages: clamp(values.pages, 1, 15, DEFAULTS.maxPages),
    // Au moins une seconde entre deux requêtes au même site : on lit un site, on ne le charge pas.
    delayMs: clamp(values.delai, 1000, 60000, DEFAULTS.delayMs),
    concurrency: clamp(values.paralleles, 1, 8, DEFAULTS.concurrency),
  };
  console.error(`${entries.length} entreprise(s) à lire, ${options.maxPages} pages au plus par site…`);
  const results = await crawlSites(entries, {
    ...options,
    onResult: (result, done, total) => {
      const [best] = result.addresses;
      const found = best
        ? `${best.email} (${RANK_LABELS[best.rank]})`
        : result.status === 'aucune'
          ? 'aucune adresse publiée'
          : `non lu : ${result.error}`;
      console.error(`[${done}/${total}] ${companyName(result)} : ${found}`);
    },
  });

  await writeFile(output, resultsToCsv(results, { includeMissing: Boolean(values['avec-introuvables']) }));
  console.error(`\n${summarize(results)}`);
  console.error(`Fichier écrit : ${output}. À importer dans CV Builder : Candidatures → « Importer une liste… ».`);
}

main().catch((error) => {
  console.error(error?.message || error);
  process.exitCode = 1;
});
