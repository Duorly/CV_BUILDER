import { describe, expect, it } from 'vitest';
import { CONTACT_COLUMNS, parseContactList } from '../../src/components/tracker/contactImport';
import {
  addressKind,
  AGENT_TOKEN,
  candidatePages,
  companyName,
  crawlSite,
  crawlSites,
  extractPageData,
  isAllowed,
  OUTPUT_COLUMNS,
  parseRobots,
  readSiteList,
  registrableDomain,
  resultsToCsv,
  sameBrand,
  siteUrl,
  summarize,
  USER_AGENT,
} from '../lib/recruitingEmails';

// Web simulé : aucune requête ne sort de la machine. `pages` associe une URL complète à une page
// (texte HTML, ou { status, type, body, headers }) ou à une Error (panne réseau). Une URL inconnue
// d'un site connu répond 404 ; un site inconnu n'existe pas (ENOTFOUND).
function fakeWeb(pages) {
  const requests = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    requests.push({ url: url.href, agent: init.headers?.['user-agent'], redirect: init.redirect });
    const page = pages[url.href];
    if (page instanceof Error) throw page;
    if (page === undefined) {
      if (Object.keys(pages).some((key) => new URL(key).host === url.host)) {
        return new Response('<h1>Introuvable</h1>', { status: 404, headers: { 'content-type': 'text/html' } });
      }
      throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } });
    }
    const { status = 200, type = 'text/html; charset=utf-8', body = '', headers = {} } =
      typeof page === 'string' ? { body: page } : page;
    const empty = status === 204 || (status >= 300 && status < 400);
    return new Response(empty ? null : body, { status, headers: { 'content-type': type, ...headers } });
  };
  return { fetchImpl, requests, urls: () => requests.map((r) => r.url) };
}

const FAST = { delayMs: 0 };
const SITE = 'https://www.entreprise-exemple.fr';

const ENTREPRISE_EXEMPLE = {
  [`${SITE}/robots.txt`]: { type: 'text/plain', body: 'User-agent: *\nDisallow: /prive\n' },
  [`${SITE}/`]: `<!doctype html><html><head><title>Accueil - Entreprise Exemple</title>
    <script>var cache = "script@entreprise-exemple.fr";</script>
    <script type="application/ld+json">{"@type":"Organization","email":"accueil@entreprise-exemple.fr"}</script>
    </head><body>
    <nav><a href="/nous-rejoindre">Nous rejoindre</a> <a href="/contact#formulaire">Contact</a>
    <a href="/prive/recrutement-interne">Espace recrutement (privé)</a> <a href="/mentions-legales">Mentions légales</a>
    <a href="https://www.facebook.com/entreprise-exemple">Facebook</a> <a href="/catalogue.pdf">Catalogue</a></nav>
    <p>Écrivez-nous : bonjour [at] entreprise-exemple [point] fr</p>
    <p><a href="/cdn-cgi/l/email-protection#7a1b">[email&#160;protected]</a></p>
    <footer>Site réalisé par <a href="mailto:contact@agence-web-exemple.fr">Agence Web Exemple</a></footer>
    </body></html>`,
  [`${SITE}/nous-rejoindre`]: `<title>Nous rejoindre</title>
    <p>Envoyez votre candidature à <a href="mailto:rh@entreprise-exemple.fr?subject=Candidature">notre équipe RH</a>.</p>
    <p>Votre contact : Claire Martin, claire.martin&#64;entreprise-exemple.fr</p>`,
  [`${SITE}/contact`]: `<title>Contact</title>
    <p>contact@entreprise-exemple.fr — Direction : jean.dupont@entreprise-exemple.fr</p>
    <p>Données personnelles : dpo@entreprise-exemple.fr. Ne pas répondre : no-reply@entreprise-exemple.fr</p>`,
  [`${SITE}/mentions-legales`]: `<title>Mentions légales</title>
    <p>Directeur de la publication : paul.durand@entreprise-exemple.fr. Contact : contact@entreprise-exemple.fr</p>`,
  [`${SITE}/prive/recrutement-interne`]: '<p>secret@entreprise-exemple.fr</p>',
};

describe('domaines et adresses de site', () => {
  it('ramène un nom d’hôte à son domaine', () => {
    expect(registrableDomain('www.decathlon.fr')).toBe('decathlon.fr');
    expect(registrableDomain('carrieres.groupe.decathlon.fr')).toBe('decathlon.fr');
    expect(registrableDomain('shop.exemple.co.uk')).toBe('exemple.co.uk');
    expect(registrableDomain('127.0.0.1')).toBe('127.0.0.1');
    expect(sameBrand('decathlon.com', 'www.decathlon.fr')).toBe(true);
    expect(sameBrand('agence-web.fr', 'www.decathlon.fr')).toBe(false);
  });

  it('lit l’adresse d’un site telle qu’on la tape', () => {
    expect(siteUrl('decathlon.fr')?.href).toBe('https://decathlon.fr/');
    expect(siteUrl(' http://www.exemple.fr/carrieres#offres ')?.href).toBe('http://www.exemple.fr/carrieres');
    expect(siteUrl('')).toBeNull();
    expect(siteUrl('pas un site')).toBeNull();
    expect(siteUrl('localhost')).toBeNull();
  });
});

describe('robots.txt', () => {
  const robots = `# Exemple
User-agent: *
Disallow: /prive
Allow: /prive/public
Disallow: /*.pdf$
Crawl-delay: 2

User-agent: autre-robot
User-agent: ${AGENT_TOKEN}
Disallow: /recherche
`;

  it('applique le groupe qui vise cet outil plutôt que « * »', () => {
    const own = parseRobots(robots);
    expect(isAllowed(own, '/prive/x')).toBe(true);
    expect(isAllowed(own, '/recherche?q=rh')).toBe(false);
    expect(own.crawlDelay).toBeNull();
  });

  it('règle la plus longue, « * » et « $ », Crawl-delay', () => {
    const others = parseRobots(robots, 'un-autre');
    expect(isAllowed(others, '/prive/x')).toBe(false);
    expect(isAllowed(others, '/prive/public/page')).toBe(true);
    expect(isAllowed(others, '/docs/plaquette.pdf')).toBe(false);
    expect(isAllowed(others, '/docs/plaquette.pdf?v=2')).toBe(true);
    expect(isAllowed(others, '/')).toBe(true);
    expect(others.crawlDelay).toBe(2);
  });

  it('« Disallow: » vide ou fichier vide : tout est permis', () => {
    expect(isAllowed(parseRobots('User-agent: *\nDisallow:\n'), '/contact')).toBe(true);
    expect(isAllowed(parseRobots(''), '/contact')).toBe(true);
    expect(isAllowed(parseRobots('User-agent: *\nDisallow: /\n'), '/contact')).toBe(false);
  });
});

describe('lecture d’une page', () => {
  it('relève les adresses des liens mailto:, du texte et des données structurées, pas du code', () => {
    const data = extractPageData(ENTREPRISE_EXEMPLE[`${SITE}/`]);
    expect(data.title).toBe('Accueil - Entreprise Exemple');
    expect(data.emails).toEqual(['contact@agence-web-exemple.fr', 'accueil@entreprise-exemple.fr']);
    expect(data.emails).not.toContain('script@entreprise-exemple.fr');
    expect(data.links.map((l) => l.text)).toContain('Nous rejoindre');
  });

  it('décode les entités HTML mais pas les adresses volontairement masquées', () => {
    expect(extractPageData('<p>rh&#64;exemple.fr et jobs&commat;exemple.fr</p>').emails).toEqual([
      'rh@exemple.fr',
      'jobs@exemple.fr',
    ]);
    expect(extractPageData('<p>rh [at] exemple [dot] fr</p><a href="/cdn-cgi/l/email-protection#1a2b">x</a>').emails).toEqual(
      [],
    );
  });

  it('choisit les pages de recrutement d’abord, puis contact et mentions légales, sur le même site', () => {
    const { links } = extractPageData(ENTREPRISE_EXEMPLE[`${SITE}/`]);
    expect(candidatePages(links, `${SITE}/`)).toEqual([
      { url: `${SITE}/nous-rejoindre`, recruiting: true },
      { url: `${SITE}/prive/recrutement-interne`, recruiting: true },
      { url: `${SITE}/contact`, recruiting: false },
      { url: `${SITE}/mentions-legales`, recruiting: false },
    ]);
  });

  it('distingue adresse de recrutement, de service, nominative et technique', () => {
    expect(addressKind('recrutement@exemple.fr')).toBe('recruiting');
    expect(addressKind('rh.lyon@exemple.fr')).toBe('recruiting');
    expect(addressKind('contact@exemple.fr')).toBe('role');
    expect(addressKind('communication@exemple.fr')).toBe('role');
    expect(addressKind('claire.martin@exemple.fr')).toBe('personal');
    expect(addressKind('cmartin@exemple.fr')).toBe('personal');
    expect(addressKind('dpo@exemple.fr')).toBe('excluded');
    expect(addressKind('no-reply@exemple.fr')).toBe('excluded');
  });
});

describe('crawlSite', () => {
  it('garde les adresses publiées pour recruter, écarte les autres, respecte robots.txt', async () => {
    const web = fakeWeb(ENTREPRISE_EXEMPLE);
    const result = await crawlSite({ site: 'www.entreprise-exemple.fr', company: '' }, { ...FAST, fetchImpl: web.fetchImpl });

    expect(result.status).toBe('ok');
    expect(result.addresses).toEqual([
      { email: 'rh@entreprise-exemple.fr', rank: 1, page: `${SITE}/nous-rejoindre` },
      { email: 'claire.martin@entreprise-exemple.fr', rank: 2, page: `${SITE}/nous-rejoindre` },
      { email: 'accueil@entreprise-exemple.fr', rank: 3, page: `${SITE}/` },
      { email: 'contact@entreprise-exemple.fr', rank: 3, page: `${SITE}/contact` },
    ]);
    // Agence web, adresses nominatives hors recrutement, adresses techniques.
    expect(result.skipped).toEqual({ otherDomain: 1, personal: 2, technical: 2 });

    // robots.txt lu d'abord ; page interdite, autre site et fichiers jamais demandés.
    expect(web.urls()).toEqual([
      `${SITE}/robots.txt`,
      `${SITE}/`,
      `${SITE}/nous-rejoindre`,
      `${SITE}/contact`,
      `${SITE}/mentions-legales`,
    ]);
    expect(web.requests.every((r) => r.agent === USER_AGENT)).toBe(true);
    expect(companyName(result)).toBe('Entreprise Exemple');
  });

  it('respecte un robots.txt qui vise cet outil, et ignore un site dont le robots.txt est en panne', async () => {
    const closed = fakeWeb({
      'https://ferme.fr/robots.txt': { type: 'text/plain', body: `User-agent: ${AGENT_TOKEN}\nDisallow: /\n\nUser-agent: *\nAllow: /\n` },
      'https://ferme.fr/': '<p>rh@ferme.fr</p>',
    });
    const result = await crawlSite({ site: 'ferme.fr' }, { ...FAST, fetchImpl: closed.fetchImpl });
    expect(result).toMatchObject({ status: 'robots', error: 'lecture interdite par robots.txt', addresses: [] });
    expect(closed.urls()).toEqual(['https://ferme.fr/robots.txt']);

    const broken = fakeWeb({ 'https://en-panne.fr/robots.txt': { status: 503, type: 'text/plain' }, 'https://en-panne.fr/': '<p>rh@en-panne.fr</p>' });
    const down = await crawlSite({ site: 'en-panne.fr' }, { ...FAST, fetchImpl: broken.fetchImpl });
    expect(down).toMatchObject({ status: 'robots', error: 'robots.txt injoignable' });
    expect(broken.urls()).toEqual(['https://en-panne.fr/robots.txt']);
  });

  it('ne suit pas une redirection vers un autre site ; essaie HTTP si HTTPS ne répond pas', async () => {
    const web = fakeWeb({
      'https://redirige.fr/': { status: 301, headers: { location: 'https://autre-site.fr/' } },
      'https://autre-site.fr/': '<p>rh@autre-site.fr</p>',
      'https://ancien.fr/robots.txt': new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }),
      'http://ancien.fr/': '<a href="/recrutement">Recrutement</a>',
      'http://ancien.fr/recrutement': '<p>Candidatures : emploi@ancien.fr</p>',
    });
    const redirected = await crawlSite({ site: 'https://redirige.fr' }, { ...FAST, fetchImpl: web.fetchImpl });
    expect(redirected).toMatchObject({ status: 'erreur', error: 'redirection vers un autre site (autre-site.fr)' });
    expect(web.urls()).not.toContain('https://autre-site.fr/');

    const old = await crawlSite({ site: 'ancien.fr' }, { ...FAST, fetchImpl: web.fetchImpl });
    expect(old.status).toBe('ok');
    expect(old.addresses.map((a) => a.email)).toEqual(['emploi@ancien.fr']);

    const missing = await crawlSite({ site: 'inexistant.fr' }, { ...FAST, fetchImpl: web.fetchImpl });
    expect(missing).toMatchObject({ status: 'erreur', error: 'ENOTFOUND' });
  });

  it('suit une redirection sur le même site et tente les pages habituelles quand le menu est vide', async () => {
    const web = fakeWeb({
      'https://appli.fr/': { status: 302, headers: { location: 'https://www.appli.fr/fr/' } },
      'https://www.appli.fr/fr/': '<div id="app">Chargement…</div>',
      'https://www.appli.fr/carrieres': '<title>Carrières</title><p>Postulez : jobs@appli.fr</p>',
    });
    const result = await crawlSite({ site: 'appli.fr' }, { ...FAST, maxPages: 6, fetchImpl: web.fetchImpl });
    expect(result.addresses).toEqual([{ email: 'jobs@appli.fr', rank: 1, page: 'https://www.appli.fr/carrieres' }]);
    expect(web.urls()).toEqual([
      'https://appli.fr/robots.txt',
      'https://appli.fr/',
      'https://www.appli.fr/robots.txt',
      'https://www.appli.fr/fr/',
      'https://www.appli.fr/recrutement',
      'https://www.appli.fr/carrieres',
      'https://www.appli.fr/nous-rejoindre',
      'https://www.appli.fr/contact',
      'https://www.appli.fr/mentions-legales',
    ]);
  });

  it('s’arrête au nombre de pages demandé et lit les pages en ISO-8859-1', async () => {
    const latin1 = new Uint8Array([...Buffer.from('<title>Soci', 'latin1'), 0xe9, ...Buffer.from('t\xe9 Exemple</title><p>contact@societe.fr</p>', 'latin1')]);
    const web = fakeWeb({
      'https://societe.fr/': { type: 'text/html; charset=iso-8859-1', body: latin1 },
    });
    const result = await crawlSite({ site: 'societe.fr' }, { ...FAST, maxPages: 2, fetchImpl: web.fetchImpl });
    expect(result.title).toBe('Société Exemple');
    expect(result.addresses.map((a) => a.email)).toEqual(['contact@societe.fr']);
    expect(web.urls()).toEqual(['https://societe.fr/robots.txt', 'https://societe.fr/', 'https://societe.fr/recrutement']);
  });

  it('applique le Crawl-delay du site', async () => {
    const web = fakeWeb({
      'https://lent.fr/robots.txt': { type: 'text/plain', body: 'User-agent: *\nCrawl-delay: 0.05\n' },
      'https://lent.fr/': '<a href="/contact">Contact</a><a href="/emploi">Emploi</a>',
      'https://lent.fr/contact': '<p>contact@lent.fr</p>',
    });
    const started = Date.now();
    await crawlSite({ site: 'lent.fr' }, { ...FAST, maxPages: 3, fetchImpl: web.fetchImpl });
    // robots.txt, puis trois pages : au moins trois intervalles de 50 ms.
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
  });
});

describe('liste d’entrée, CSV de sortie', () => {
  it('lit un CSV avec titres, dans n’importe quel ordre, ou une simple liste de sites', () => {
    expect(readSiteList('Poste;Site web;Entreprise\nVendeuse;www.decathlon.fr;Decathlon\n;;\n')).toEqual([
      { site: 'www.decathlon.fr', company: 'Decathlon', position: 'Vendeuse', notes: '' },
    ]);
    expect(readSiteList('decathlon.fr\r\nhttps://www.fnac.com/\r\n')).toEqual([
      { site: 'decathlon.fr', company: '', position: '', notes: '' },
      { site: 'https://www.fnac.com/', company: '', position: '', notes: '' },
    ]);
  });

  it('écrit les colonnes de « Importer une liste… », relues par le suivi', async () => {
    expect(OUTPUT_COLUMNS).toEqual(CONTACT_COLUMNS);
    const web = fakeWeb(ENTREPRISE_EXEMPLE);
    const results = await crawlSites(
      [
        { site: 'www.entreprise-exemple.fr', company: 'Entreprise Exemple', position: 'Vendeuse', notes: 'Salon de mai' },
        { site: 'entreprise-exemple.fr', company: 'Entreprise Exemple', position: 'Caissière', notes: '' },
        { site: '', company: 'Sans site', position: '', notes: '' },
      ],
      { ...FAST, fetchImpl: web.fetchImpl },
    );
    // Le même domaine n'est lu qu'une fois.
    expect(web.urls().filter((url) => url.endsWith('/robots.txt'))).toHaveLength(1);
    expect(summarize(results)).toBe('3 entreprises : 2 avec une adresse (2 de recrutement, 0 générique), 1 sans site lisible.');

    const csv = resultsToCsv(results);
    const imported = parseContactList(csv);
    expect(imported.applications.map((a) => [a.company, a.position, a.contactEmail])).toEqual([
      ['Entreprise Exemple', 'Vendeuse', 'rh@entreprise-exemple.fr'],
      ['Entreprise Exemple', 'Caissière', 'rh@entreprise-exemple.fr'],
    ]);
    expect(imported.applications[0].offerUrl).toBe(`${SITE}/nous-rejoindre`);
    expect(imported.applications[0].notes).toBe(
      `Adresse trouvée sur ${SITE}/nous-rejoindre (adresse de recrutement). Autres adresses : ` +
        'claire.martin@entreprise-exemple.fr, accueil@entreprise-exemple.fr, contact@entreprise-exemple.fr. Salon de mai',
    );
    const all = parseContactList(resultsToCsv(results, { includeMissing: true }));
    expect(all.applications.at(-1)).toMatchObject({ company: 'Sans site', contactEmail: '', notes: 'Pas de site indiqué, ou adresse illisible.' });
  });
});
