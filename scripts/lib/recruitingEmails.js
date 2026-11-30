// Recherche des adresses de recrutement que des entreprises publient sur leur propre site, pour
// une liste d'entreprises choisies (candidatures spontanées). Le résultat est un CSV à importer
// dans le suivi de CV Builder (« Importer une liste… ») : chaque e-mail y est ensuite relu et
// envoyé par l'utilisatrice, un par un.
//
// Règles de lecture (un outil de candidature personnel, pas une collecte en masse) :
// - seuls les sites de la liste sont lus, quelques pages chacun (accueil, recrutement, contact,
//   mentions légales), une requête à la fois par site, avec un délai entre deux requêtes ;
// - robots.txt est respecté (RFC 9309) : une page interdite n'est pas demandée, un robots.txt
//   injoignable (erreur 5xx, réseau) fait ignorer le site, un Crawl-delay est appliqué ;
// - adresses gardées, sur le domaine de l'entreprise seulement : de recrutement (recrutement@,
//   rh@, jobs@…), génériques (contact@, accueil@…), et nominatives publiées sur une page de
//   recrutement. Les autres adresses nominatives, celles d'autres domaines (agence web…) et les
//   adresses techniques (dpo@, no-reply@…) sont écartées ;
// - une adresse protégée (« contact [at] … », protection Cloudflare) n'est pas décodée : le site a
//   choisi de ne pas la donner aux robots. Aucune adresse n'est devinée (prenom.nom@…).

import { parseCsv, toCsv } from '../../src/lib/csv.js';
import { extractEmails, isNotForApplications, isRecruitingAddress } from '../../src/lib/email.js';

// Nom sous lequel un robots.txt peut viser cet outil (« User-agent: cvbuilder-adresses »).
export const AGENT_TOKEN = 'cvbuilder-adresses';
export const USER_AGENT = 'Mozilla/5.0 (compatible; CVBuilder-adresses/1.0; outil de candidature personnel)';

// Colonnes de « Importer une liste… » (CONTACT_COLUMNS de src/components/tracker/contactImport.js,
// un test vérifie qu'elles concordent).
export const OUTPUT_COLUMNS = ['Entreprise', 'Poste', 'Contact', 'E-mail', "Lien de l'offre", 'Notes'];

export const DEFAULTS = {
  maxPages: 8,
  delayMs: 1500,
  timeoutMs: 10000,
  maxBytes: 1_500_000,
  concurrency: 4,
};
const MAX_CRAWL_DELAY_MS = 60000;
const MAX_REDIRECTS = 5;

// ── Domaines ──────────────────────────────────────────────────────────────

// Suffixes à deux niveaux courants : « exemple.co.uk » est un domaine, « co.uk » n'en est pas un.
const TWO_LEVEL_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'com.br', 'com.mx',
  'co.za', 'com.tr', 'com.cn', 'com.hk', 'com.sg', 'co.in', 'co.il', 'com.fr', 'asso.fr', 'nom.fr', 'gouv.fr',
  'presse.fr', 'tm.fr', 'co.ma', 'com.tn', 'qc.ca',
]);

export function registrableDomain(hostname) {
  const labels = String(hostname || '').toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  if (labels.length <= 2 || labels.every((label) => /^\d+$/.test(label))) return labels.join('.');
  const lastTwo = labels.slice(-2).join('.');
  return TWO_LEVEL_SUFFIXES.has(lastTwo) ? labels.slice(-3).join('.') : lastTwo;
}

export const sameSite = (hostA, hostB) => registrableDomain(hostA) === registrableDomain(hostB);

// Même marque, autre extension : recrutement@decathlon.com pour le site decathlon.fr.
const brandOf = (hostname) => registrableDomain(hostname).split('.')[0];
export const sameBrand = (hostA, hostB) => sameSite(hostA, hostB) || brandOf(hostA) === brandOf(hostB);

// « decathlon.fr », « www.decathlon.fr/ » ou « https://… » → URL absolue (null si illisible).
export function siteUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.')) return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

// ── robots.txt (RFC 9309) ─────────────────────────────────────────────────

export const ALLOW_ALL = { rules: [], crawlDelay: null };
export const DISALLOW_ALL = { rules: [{ allow: false, path: '/' }], crawlDelay: null, unreachable: true };

// Règles du groupe qui vise cet outil (son nom, sinon « * »). Crawl-delay, hors norme mais
// courant, est retenu.
export function parseRobots(text, agent = AGENT_TOKEN) {
  const groups = [];
  let current = null;
  let readingAgents = false;
  for (const rawLine of String(text || '').split(/\r\n|\r|\n/)) {
    const match = /^\s*([A-Za-z-]+)\s*:\s*(.*?)\s*$/.exec(rawLine.replace(/#.*$/, ''));
    if (!match) continue;
    const field = match[1].toLowerCase();
    const value = match[2];
    if (field === 'user-agent') {
      if (!readingAgents) {
        current = { agents: [], rules: [], crawlDelay: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      readingAgents = true;
      continue;
    }
    readingAgents = false;
    if (!current) continue;
    if (field === 'allow' || field === 'disallow') {
      if (value) current.rules.push({ allow: field === 'allow', path: value });
    } else if (field === 'crawl-delay') {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0) current.crawlDelay = seconds;
    }
  }
  const token = agent.toLowerCase();
  const own = groups.filter((g) => g.agents.includes(token));
  const chosen = own.length ? own : groups.filter((g) => g.agents.includes('*'));
  return {
    rules: chosen.flatMap((g) => g.rules),
    crawlDelay: chosen.map((g) => g.crawlDelay).find((delay) => delay != null) ?? null,
  };
}

// « * » : n'importe quelle suite de caractères ; « $ » final : fin de l'adresse.
function ruleMatches(rulePath, path) {
  const anchored = rulePath.endsWith('$');
  const body = anchored ? rulePath.slice(0, -1) : rulePath;
  const pattern = body
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${pattern}${anchored ? '$' : ''}`).test(path);
}

// La règle la plus longue l'emporte ; à égalité, « Allow ».
export function isAllowed(robots, path) {
  let best = null;
  for (const rule of robots.rules) {
    if (!ruleMatches(rule.path, path)) continue;
    if (!best || rule.path.length > best.length || (rule.path.length === best.length && rule.allow)) {
      best = { length: rule.path.length, allow: rule.allow };
    }
  }
  return best ? best.allow : true;
}

// ── Lecture des pages ─────────────────────────────────────────────────────

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', commat: '@', period: '.' };

export function decodeEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

const safeDecode = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const LINK = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi;
const SCRIPT_OR_STYLE = /<(script|style|template)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi;

// Titre, liens et adresses d'une page HTML. Les adresses viennent des liens mailto:, du texte
// affiché et des données structurées publiées pour les machines (JSON-LD « email ») ; le code
// JavaScript n'est pas lu.
export function extractPageData(html) {
  const source = String(html || '');
  const structured = [];
  const markup = source
    .replace(SCRIPT_OR_STYLE, (whole, tag, attributes, content) => {
      if (tag.toLowerCase() === 'script' && /application\/ld\+json/i.test(attributes)) structured.push(content);
      return ' ';
    })
    .replace(/<!--[\s\S]*?-->/g, ' ');

  const links = [];
  const mailtos = [];
  for (const match of markup.matchAll(LINK)) {
    const href = decodeEntities(match[1] ?? match[2] ?? match[3] ?? '').trim();
    const text = decodeEntities(match[4].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (/^mailto:/i.test(href)) mailtos.push(...safeDecode(href.slice(7).split('?')[0]).split(/[,;]/));
    else links.push({ href, text });
  }
  const text = decodeEntities(markup.replace(/<[^>]*>/g, ' '));
  const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title\s*>/i.exec(source)?.[1] || '')
    .replace(/\s+/g, ' ')
    .trim();
  return { title, links, emails: extractEmails([...mailtos, text, ...structured].join('\n')) };
}

// Pages à lire après l'accueil : recrutement d'abord, puis contact et mentions légales.
const RECRUITING_PAGE =
  /recrut|carri[eè]res?|\bemplois?\b|\bjobs?\b|careers?|candidat|rejoindre|join[ -]?us|talents?|\bstages?\b|alternance|travailler avec nous|work with us/i;
const CONTACT_PAGE = /contact|mentions[ -]?l[eé]gales|\blegal\b|imprint|qui sommes[ -]nous|a[ -]propos|about/i;
const SKIPPED_FILES = /\.(pdf|jpe?g|png|gif|svg|webp|ico|zip|rar|docx?|xlsx?|pptx?|odt|mp4|mp3|avi|mov|css|js|json|xml)$/i;
const RECRUITING_PROBES = ['/recrutement', '/carrieres', '/nous-rejoindre'];
const CONTACT_PROBES = ['/contact', '/mentions-legales'];

const pathWords = (url) => safeDecode(url.pathname).replace(/[/_.-]+/g, ' ');

export const isRecruitingPage = (url, title = '', linkText = '') =>
  RECRUITING_PAGE.test(`${pathWords(new URL(url))} ${title} ${linkText}`);

export function candidatePages(links, pageUrl) {
  const base = new URL(pageUrl);
  const byUrl = new Map();
  for (const { href, text } of links) {
    if (!href || /^(tel|javascript|data|sms):/i.test(href)) continue;
    let url;
    try {
      url = new URL(href, base);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(url.protocol) || !sameSite(url.hostname, base.hostname)) continue;
    url.hash = '';
    if (SKIPPED_FILES.test(url.pathname)) continue;
    const words = `${pathWords(url)} ${text}`;
    const recruiting = RECRUITING_PAGE.test(words);
    if (!recruiting && !CONTACT_PAGE.test(words)) continue;
    const known = byUrl.get(url.href);
    if (!known || (recruiting && !known.recruiting)) byUrl.set(url.href, { url: url.href, recruiting });
  }
  return [...byUrl.values()].sort((a, b) => Number(b.recruiting) - Number(a.recruiting));
}

// ── Tri des adresses ──────────────────────────────────────────────────────

// Mots d'une adresse de service (pas d'une personne) : contact@, accueil@, communication@…
const ROLE_WORDS = new Set([
  'contact', 'contacts', 'info', 'infos', 'information', 'informations', 'accueil', 'bonjour', 'hello', 'hi',
  'secretariat', 'direction', 'administration', 'admin', 'office', 'agence', 'mail', 'courrier', 'equipe', 'team',
  'service', 'services', 'communication', 'marketing', 'commercial', 'ventes', 'vente', 'sales', 'achats',
  'compta', 'comptabilite', 'boutique', 'magasin', 'shop', 'restaurant', 'hotel', 'reservation', 'reservations',
  'atelier', 'cabinet', 'clinique', 'pharmacie', 'mairie', 'ecole', 'association', 'asso', 'siege', 'groupe',
  'general', 'generale', 'question', 'questions', 'demande', 'demandes',
]);

// 'excluded' (technique, données personnelles), 'recruiting', 'role' (service) ou 'personal'.
export function addressKind(email) {
  if (isNotForApplications(email)) return 'excluded';
  if (isRecruitingAddress(email)) return 'recruiting';
  const tokens = email.split('@')[0].toLowerCase().split(/[._+-]+/).filter(Boolean);
  return tokens.some((token) => ROLE_WORDS.has(token.replace(/\d+$/, ''))) ? 'role' : 'personal';
}

// 1 : adresse de recrutement ; 2 : publiée sur une page de recrutement ; 3 : adresse générique.
export const RANK_LABELS = {
  1: 'adresse de recrutement',
  2: 'publiée sur une page de recrutement',
  3: 'adresse générique',
};

// ── Requêtes ──────────────────────────────────────────────────────────────

const HTML_TYPES = /^\s*(text\/html|application\/xhtml\+xml)/i;

async function readBody(response, maxBytes) {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > maxBytes) {
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    size += value.byteLength;
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function decodePage(bytes, contentType) {
  const declared =
    /charset=["']?([\w-]+)/i.exec(contentType || '')?.[1] ||
    /<meta[^>]+charset=["']?([\w-]+)/i.exec(new TextDecoder('latin1').decode(bytes.slice(0, 2048)))?.[1];
  try {
    return new TextDecoder(declared || 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

const networkError = (error) => error?.cause?.code || (error?.name === 'TimeoutError' ? 'délai dépassé' : 'erreur réseau');

// Délai minimal entre deux requêtes au même site.
function pacer(delayMs) {
  let delay = delayMs;
  let last = 0;
  const wait = async () => {
    const remaining = last + delay - Date.now();
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
    last = Date.now();
  };
  wait.atLeast = (ms) => {
    delay = Math.max(delay, ms);
  };
  return wait;
}

// ── Lecture d'un site ─────────────────────────────────────────────────────

// entry : { site, company, position, notes }. Retourne l'entrée complétée de status ('ok',
// 'aucune', 'robots', 'erreur', 'invalide'), title, pages lues, addresses (triées) et du nombre
// d'adresses écartées.
export async function crawlSite(entry, options = {}) {
  const { maxPages, delayMs, timeoutMs, maxBytes } = { ...DEFAULTS, ...options };
  const fetchImpl = options.fetchImpl || fetch;
  const headers = { 'user-agent': options.userAgent || USER_AGENT, accept: 'text/html,application/xhtml+xml' };
  const result = { ...entry, status: 'ok', error: '', title: '', pages: [], addresses: [], skipped: {} };
  const skipped = { otherDomain: new Set(), personal: new Set(), technical: new Set() };
  const finish = () => {
    result.skipped = Object.fromEntries(Object.entries(skipped).map(([key, set]) => [key, set.size]));
    return result;
  };

  let start = siteUrl(entry.site);
  if (!start) {
    Object.assign(result, { status: 'invalide', error: 'pas de site, ou adresse illisible' });
    return finish();
  }
  const pace = pacer(delayMs);

  const robotsCache = new Map();
  const robotsFor = async (origin) => {
    if (robotsCache.has(origin)) return robotsCache.get(origin);
    await pace();
    let robots;
    try {
      const response = await fetchImpl(`${origin}/robots.txt`, {
        headers: { ...headers, accept: 'text/plain' },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.status >= 500) robots = DISALLOW_ALL;
      else if (response.ok) robots = parseRobots(new TextDecoder().decode(await readBody(response, 512 * 1024)));
      else robots = ALLOW_ALL;
    } catch (error) {
      // Site injoignable (nom inconnu, délai dépassé…) : rien n'est lu.
      robots = { ...DISALLOW_ALL, network: networkError(error) };
    }
    robotsCache.set(origin, robots);
    if (robots.crawlDelay) pace.atLeast(Math.min(robots.crawlDelay * 1000, MAX_CRAWL_DELAY_MS));
    return robots;
  };

  // Suit au plus 5 redirections, sans quitter le site ; robots.txt vérifié à chaque étape.
  const getPage = async (address) => {
    let url = new URL(address);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const robots = await robotsFor(url.origin);
      if (robots.network) return { error: robots.network, network: true };
      if (!isAllowed(robots, `${url.pathname}${url.search}`)) return { blocked: true, unreachable: robots.unreachable };
      await pace();
      let response;
      try {
        response = await fetchImpl(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      } catch (error) {
        return { error: networkError(error), network: true };
      }
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel().catch(() => {});
        const target = new URL(location, url);
        target.hash = '';
        if (!/^https?:$/.test(target.protocol) || !sameSite(target.hostname, start.hostname)) {
          return { error: `redirection vers un autre site (${target.hostname})` };
        }
        url = target;
        continue;
      }
      const contentType = response.headers.get('content-type') || '';
      if (!response.ok || !HTML_TYPES.test(contentType)) {
        await response.body?.cancel().catch(() => {});
        return { url: url.href, status: response.status, text: '' };
      }
      return { url: url.href, status: response.status, text: decodePage(await readBody(response, maxBytes), contentType) };
    }
    return { error: 'trop de redirections' };
  };

  const found = new Map();
  const record = (emails, pageUrl, recruitingPage) => {
    for (const email of emails) {
      if (!sameBrand(email.split('@')[1], start.hostname)) {
        skipped.otherDomain.add(email);
        continue;
      }
      const kind = addressKind(email);
      if (kind === 'excluded') {
        skipped.technical.add(email);
        continue;
      }
      if (kind === 'personal' && !recruitingPage) {
        skipped.personal.add(email);
        continue;
      }
      const rank = kind === 'recruiting' ? 1 : recruitingPage ? 2 : 3;
      const known = found.get(email);
      if (!known || rank < known.rank) found.set(email, { email, rank, page: pageUrl });
      skipped.personal.delete(email);
    }
  };

  const queue = [{ url: start.href, home: true, recruiting: false }];
  const seen = new Set();
  let requested = 0; // pages demandées, lues ou non : la limite ne dépend pas des pages absentes
  while (queue.length && requested < maxPages) {
    const next = queue.shift();
    if (seen.has(next.url)) continue;
    seen.add(next.url);
    requested += 1;
    let page = await getPage(next.url);
    // Adresse saisie sans « https:// » et site injoignable en HTTPS : nouvel essai en HTTP.
    if (next.home && page.network && !/^https?:\/\//i.test(String(entry.site).trim())) {
      start = new URL(start.href.replace(/^https:/, 'http:'));
      page = await getPage(start.href);
    }
    if (page.blocked) {
      if (next.home) {
        result.status = 'robots';
        result.error = page.unreachable ? 'robots.txt injoignable' : 'lecture interdite par robots.txt';
        break;
      }
      continue;
    }
    if (page.error || !page.text) {
      if (next.home) {
        result.status = 'erreur';
        result.error = page.error || `réponse ${page.status}`;
        break;
      }
      continue;
    }
    result.pages.push(page.url);
    const data = extractPageData(page.text);
    const recruitingPage = next.recruiting || isRecruitingPage(page.url, data.title);
    record(data.emails, page.url, recruitingPage);
    if (next.home) {
      result.title = data.title;
      const home = new URL(page.url);
      const candidates = candidatePages(data.links, home);
      const probes = [
        ...(candidates.some((c) => c.recruiting) ? [] : RECRUITING_PROBES.map((path) => ({ path, recruiting: true }))),
        ...(candidates.some((c) => !c.recruiting) ? [] : CONTACT_PROBES.map((path) => ({ path, recruiting: false }))),
      ].map(({ path, recruiting }) => ({ url: new URL(path, home).href, recruiting }));
      queue.push(...candidates, ...probes);
    }
  }

  result.addresses = [...found.values()].sort((a, b) => a.rank - b.rank);
  if (result.status === 'ok' && result.addresses.length === 0) result.status = 'aucune';
  return finish();
}

// Plusieurs sites à la fois (jamais deux fois le même domaine en parallèle : une entrée en double
// reprend le résultat de la première).
export async function crawlSites(entries, { concurrency = DEFAULTS.concurrency, onResult = () => {}, ...options } = {}) {
  const keyOf = (entry) => {
    const url = siteUrl(entry.site);
    return url ? registrableDomain(url.hostname) : `invalide:${entry.site}:${entry.company}`;
  };
  const unique = new Map();
  for (const entry of entries) if (!unique.has(keyOf(entry))) unique.set(keyOf(entry), entry);
  const keys = [...unique.keys()];
  const crawled = new Map();
  let next = 0;
  const worker = async () => {
    while (next < keys.length) {
      const key = keys[next];
      next += 1;
      const result = await crawlSite(unique.get(key), options);
      crawled.set(key, result);
      onResult(result, crawled.size, keys.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, keys.length)) }, worker));
  return entries.map((entry) => ({ ...crawled.get(keyOf(entry)), ...entry }));
}

// ── Liste d'entrée et CSV de sortie ───────────────────────────────────────

const normalizeTitle = (value) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const looksLikeSite = (value) => /^(https?:\/\/)?[^\s/@]+\.[a-z]{2,}(?:[/:?#]|$)/i.test(String(value ?? '').trim());
const SITE_TITLE = /\b(sites?|url|web|internet|domaine|lien)\b/;
const COMPANY_TITLE = /\b(entreprises?|societes?|company|employeurs?|nom)\b/;
const POSITION_TITLE = /\b(postes?|intitule|position|job|metier)\b/;
const NOTES_TITLE = /\b(notes?|commentaires?|remarques?)\b/;

// Un CSV avec une ligne de titres (Entreprise ; Site ; Poste ; Notes, dans n'importe quel ordre),
// ou une simple liste de sites, un par ligne.
export function readSiteList(text) {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const titles = rows[0].map(normalizeTitle);
  const siteIndex = rows[0].some(looksLikeSite) ? -1 : titles.findIndex((title) => SITE_TITLE.test(title));
  if (siteIndex === -1) {
    return rows
      .map((row) => ({ site: String(row[0] ?? '').trim(), company: '', position: '', notes: '' }))
      .filter((entry) => entry.site);
  }
  const column = (pattern) => titles.findIndex((title, index) => index !== siteIndex && pattern.test(title));
  const [companyIndex, positionIndex, notesIndex] = [COMPANY_TITLE, POSITION_TITLE, NOTES_TITLE].map(column);
  const cell = (row, index) => (index >= 0 ? String(row[index] ?? '').trim() : '');
  return rows
    .slice(1)
    .map((row) => ({
      site: cell(row, siteIndex),
      company: cell(row, companyIndex),
      position: cell(row, positionIndex),
      notes: cell(row, notesIndex),
    }))
    .filter((entry) => entry.site || entry.company);
}

const lettersOnly = (value) => normalizeTitle(value).replace(/[^a-z0-9]/g, '');

// Nom de l'entreprise : celui de la liste, sinon la partie du titre de la page qui reprend le nom
// de domaine (« Accueil - Boulangerie Martin » sur boulangerie-martin.fr), sinon le domaine.
export function companyName(result) {
  if (result.company) return result.company;
  const host = siteUrl(result.site)?.hostname || '';
  const brand = brandOf(host);
  const part = String(result.title || '')
    .split(/\s[|–—·-]\s|\s:\s/)
    .map((p) => p.trim())
    .find((p) => p && brand && (lettersOnly(p).includes(lettersOnly(brand)) || lettersOnly(brand).includes(lettersOnly(p))));
  if (part && part.length <= 80) return part;
  return brand ? brand.charAt(0).toUpperCase() + brand.slice(1) : String(result.site || '');
}

const STATUS_NOTES = {
  aucune: 'Aucune adresse publiée trouvée sur le site : voyez son formulaire ou sa page carrières.',
  robots: 'Le site ne se laisse pas lire par les robots (robots.txt) : à consulter vous-même.',
  erreur: 'Site injoignable',
  invalide: 'Pas de site indiqué, ou adresse illisible.',
};

// CSV pour « Importer une liste… » : une ligne par entreprise, avec la meilleure adresse.
// includeMissing : garder aussi les entreprises sans adresse (pour les suivre quand même).
export function resultsToCsv(results, { includeMissing = false } = {}) {
  const rows = [];
  for (const result of results) {
    const [best, ...others] = result.addresses || [];
    if (!best && !includeMissing) continue;
    const status = result.status === 'erreur' ? `${STATUS_NOTES.erreur} (${result.error}).` : STATUS_NOTES[result.status];
    const notes = [
      best ? `Adresse trouvée sur ${best.page} (${RANK_LABELS[best.rank]}).` : status,
      others.length ? `Autres adresses : ${others.map((a) => a.email).join(', ')}.` : '',
      result.notes,
    ]
      .filter(Boolean)
      .join(' ');
    rows.push([companyName(result), result.position || '', '', best?.email || '', best?.page || siteUrl(result.site)?.href || '', notes]);
  }
  return toCsv([OUTPUT_COLUMNS, ...rows]);
}

const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

export function summarize(results) {
  const count = (status) => results.filter((r) => r.status === status).length;
  const withAddress = results.filter((r) => r.addresses?.length);
  const recruiting = withAddress.filter((r) => r.addresses[0].rank < 3).length;
  const parts = [
    `${plural(results.length, 'entreprise', 'entreprises')} : ${withAddress.length} avec une adresse` +
      (withAddress.length ? ` (${recruiting} de recrutement, ${withAddress.length - recruiting} générique${withAddress.length - recruiting > 1 ? 's' : ''})` : ''),
  ];
  if (count('aucune')) parts.push(`${count('aucune')} sans adresse publiée`);
  if (count('robots')) parts.push(`${count('robots')} fermée${count('robots') > 1 ? 's' : ''} aux robots`);
  if (count('erreur')) parts.push(`${count('erreur')} injoignable${count('erreur') > 1 ? 's' : ''}`);
  if (count('invalide')) parts.push(`${count('invalide')} sans site lisible`);
  return `${parts.join(', ')}.`;
}
