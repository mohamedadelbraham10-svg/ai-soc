#!/usr/bin/env node
// AI-SOC — Mission 24 (V-02) : validation des en-têtes de sécurité du frontend dans un VRAI navigateur.
//
// Le script sert un build du frontend avec exactement les en-têtes déclarés dans
// deploy/nginx/security-headers.conf (source unique), puis pilote Microsoft Edge ou Google Chrome
// sans interface (protocole DevTools, aucune dépendance à installer) et vérifie :
//   1. les en-têtes reçus par le navigateur (page et fichiers JavaScript) ;
//   2. l'absence de toute violation CSP pendant le chargement et l'affichage de l'application ;
//   3. le vrai formulaire de connexion : la requête POST part avec « Origin » égal à l'origine de
//      l'application et l'en-tête X-CSRF-Guard (compatibilité avec la protection CSRF de l'API) ;
//   4. le clickjacking : une page d'une autre origine qui tente d'afficher l'application dans un
//      cadre est bloquée par le navigateur.
//
// Deux modes :
//   --build <dossier> : avant déploiement. Le build est servi localement (HTTP, 127.0.0.1) avec les
//     en-têtes du fichier nginx ; l'API est simulée (réponses 401 fixes) : aucune base, aucun
//     compte, aucun secret. Le vrai formulaire de connexion est soumis à cette API simulée.
//   --url https://<DOMAINE> : sur le déploiement nginx HTTPS réel (lecture seule). Mêmes contrôles
//     d'en-têtes, de CSP et de clickjacking ; contrôle CSRF/Origin contre la vraie API avec
//     POST /api/v1/auth/logout SANS session (aucune donnée modifiée, aucun identifiant saisi) ;
//     HSTS réellement appliqué par le navigateur (http:// redirigé en interne, code 307).
// Le profil du navigateur est un dossier temporaire supprimé à la fin. Les serveurs locaux du script
// écoutent sur 127.0.0.1 seulement.
//
// Usage : node deploy/validation/browser-check.mjs --build <dossier du build> [--headers <fichier>]
//         [--browser <chemin du navigateur>]
//         node deploy/validation/browser-check.mjs --url https://<DOMAINE> [--http-url http://<DOMAINE>/]
//         [--insecure] [--headers <fichier>] [--browser <chemin>]
// --spki <empreinte> : préproduction avec certificat auto-signé. Seul CE certificat (empreinte SHA-256
//   de sa clé publique, en base64) est accepté, comme s'il était approuvé : HSTS reste vérifiable.
//   Empreinte : openssl x509 -in cert.pem -pubkey -noout | openssl pkey -pubin -outform der
//               | openssl dgst -sha256 -binary | base64
// --insecure : tout certificat accepté (dernier recours) ; HSTS devient alors invérifiable.
// Code de sortie : 0 si toutes les vérifications réussissent, 1 sinon, 2 en cas d'erreur d'usage.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

function parseArguments(argv) {
  const options = { headers: join(here, '..', 'nginx', 'security-headers.conf') };
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (name === '--insecure') {
      options.insecure = true;
      continue;
    }
    const value = argv[index + 1];
    index += 1;
    if (!value) throw new Error(`Valeur manquante pour ${name}`);
    if (name === '--build') options.build = resolve(value);
    else if (name === '--url') options.url = new URL(value).origin;
    else if (name === '--http-url') options.httpUrl = new URL(value).href;
    else if (name === '--headers') options.headers = resolve(value);
    else if (name === '--spki') options.spki = value;
    else if (name === '--browser') options.browser = resolve(value);
    else throw new Error(`Option inconnue : ${name}`);
  }
  if (Boolean(options.build) === Boolean(options.url)) throw new Error('Indiquer --build <dossier> OU --url https://<DOMAINE>.');
  if (options.url && !options.url.startsWith('https://')) throw new Error('--url doit être une adresse https://');
  if (options.build && !existsSync(join(options.build, 'index.html'))) throw new Error(`index.html introuvable dans ${options.build}`);
  return options;
}

/** En-têtes « add_header Nom "valeur" always; » du fichier nginx. */
export function readNginxHeaders(file) {
  const headers = new Map();
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^\s*add_header\s+([A-Za-z0-9-]+)\s+"([^"]*)"\s+always;\s*$/.exec(line);
    if (match) headers.set(match[1], match[2]);
  }
  if (headers.size === 0) throw new Error(`Aucun en-tête add_header trouvé dans ${file}`);
  return headers;
}

function findBrowser() {
  const candidates = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/microsoft-edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error('Aucun navigateur Edge/Chrome trouvé : utilise --browser <chemin>.');
  return found;
}

const contentTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
};

function listen(server) {
  return new Promise((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen(server.address().port)));
}

/** Serveur de l'application : build statique + en-têtes nginx ; /api/ simulée (401). */
function createAppServer(buildDirectory, securityHeaders, apiRequests) {
  return createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/')) {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        apiRequests.push({
          method: request.method, path: url.pathname, origin: request.headers.origin ?? null,
          csrfGuard: request.headers['x-csrf-guard'] ?? null, referer: request.headers.referer ?? null, bodyLength: body.length,
        });
        response.writeHead(401, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Authentification requise.' } }));
      });
      return;
    }
    const requested = normalize(join(buildDirectory, decodeURIComponent(url.pathname)));
    const inside = requested === buildDirectory || requested.startsWith(buildDirectory + sep);
    const isFile = inside && existsSync(requested) && statSync(requested).isFile();
    const file = isFile ? requested : join(buildDirectory, 'index.html');
    for (const [name, value] of securityHeaders) response.setHeader(name, value);
    response.setHeader('Content-Type', contentTypes[extname(file)] ?? 'application/octet-stream');
    response.writeHead(200);
    response.end(readFileSync(file));
  });
}

/** Page d'une autre origine qui tente d'afficher l'application dans un cadre. */
function createAttackerServer(appOrigin) {
  return createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><title>Page tierce</title><iframe id="cible" src="${appOrigin}/" width="800" height="600"></iframe>`);
  });
}

/** Client minimal du protocole DevTools (WebSocket natif de Node). */
class DevTools {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolveCall, rejectCall } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) rejectCall(new Error(`${message.error.message} (${message.error.code})`));
        else resolveCall(message.result);
      } else if (message.method) {
        for (const listener of this.listeners) listener(message);
      }
    });
  }

  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolveOpen, rejectOpen) => {
      socket.addEventListener('open', resolveOpen, { once: true });
      socket.addEventListener('error', () => rejectOpen(new Error('Connexion DevTools impossible')), { once: true });
    });
    return new DevTools(socket);
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolveCall, rejectCall) => this.pending.set(id, { resolveCall, rejectCall }));
  }

  on(listener) {
    this.listeners.push(listener);
  }

  close() {
    this.socket.close();
  }
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(100);
  }
  throw new Error(`Délai dépassé : ${label}`);
}

async function launchBrowser(executable, profileDirectory, extraArguments = []) {
  const child = spawn(executable, [
    ...extraArguments,
    '--headless=new', `--user-data-dir=${profileDirectory}`, '--remote-debugging-port=0', '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-background-networking',
    '--disable-component-update', 'about:blank',
  ], { stdio: 'ignore' });
  const portFile = join(profileDirectory, 'DevToolsActivePort');
  await waitFor(() => existsSync(portFile) && readFileSync(portFile, 'utf8').split('\n').length >= 2, 20_000, 'démarrage du navigateur');
  const [port, path] = readFileSync(portFile, 'utf8').split('\n');
  return { child, url: `ws://127.0.0.1:${port.trim()}${path.trim()}` };
}

function headerValue(headers, name) {
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : headers[key];
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const securityHeaders = readNginxHeaders(options.headers);
  const browserPath = options.browser ?? findBrowser();
  const apiRequests = [];
  const remote = Boolean(options.url);
  const appServer = remote ? undefined : createAppServer(options.build, securityHeaders, apiRequests);
  const appOrigin = remote ? options.url : `http://127.0.0.1:${await listen(appServer)}`;
  const attackerServer = createAttackerServer(appOrigin);
  const attackerOrigin = `http://127.0.0.1:${await listen(attackerServer)}`;
  const profileDirectory = mkdtempSync(join(tmpdir(), 'ai-soc-browser-check-'));
  const checks = [];
  const skipped = [];
  const record = (name, ok, detail) => checks.push({ name, ok, ...(detail === undefined ? {} : { detail }) });
  let browser;
  let devtools;

  try {
    browser = await launchBrowser(browserPath, profileDirectory, [
      ...(options.insecure ? ['--ignore-certificate-errors'] : []),
      ...(options.spki ? [`--ignore-certificate-errors-spki-list=${options.spki}`] : []),
    ]);
    devtools = await DevTools.connect(browser.url);
    const responses = [];
    const logMessages = [];
    const redirects = [];
    devtools.on((message) => {
      if (message.method === 'Network.requestWillBeSent' && message.params.redirectResponse) {
        const { redirectResponse } = message.params;
        redirects.push({
          from: redirectResponse.url, to: message.params.request.url, status: redirectResponse.status,
          statusText: redirectResponse.statusText, reason: headerValue(redirectResponse.headers ?? {}, 'Non-Authoritative-Reason') ?? null,
        });
      }
      if (message.method === 'Network.responseReceived') {
        responses.push({ url: message.params.response.url, type: message.params.type, headers: message.params.response.headers });
      } else if (message.method === 'Log.entryAdded') {
        logMessages.push(message.params.entry.text);
      } else if (message.method === 'Runtime.consoleAPICalled') {
        logMessages.push(message.params.args.map((argument) => argument.value ?? argument.description ?? '').join(' '));
      }
    });
    const version = await devtools.send('Browser.getVersion');
    const { targetId } = await devtools.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await devtools.send('Target.attachToTarget', { targetId, flatten: true });
    const call = (method, params) => devtools.send(method, params, sessionId);
    const evaluate = async (expression) => (await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value;
    for (const domain of ['Page', 'Runtime', 'Log', 'Network']) await call(`${domain}.enable`);
    await call('Page.addScriptToEvaluateOnNewDocument', {
      source: "window.__cspViolations = []; document.addEventListener('securitypolicyviolation', (e) => window.__cspViolations.push({ directive: e.violatedDirective, blocked: e.blockedURI, sample: e.sample }));",
    });

    // 1-2. Chargement de l'application : en-têtes reçus, aucune violation CSP, écran de connexion affiché.
    await call('Page.navigate', { url: `${appOrigin}/` });
    try {
      await waitFor(async () => (await evaluate("document.querySelector('input[type=password]') !== null")) === true, 15_000, 'affichage du formulaire de connexion');
    } catch (error) {
      // Diagnostic : adresse réellement affichée et début du texte de la page (page d'erreur, etc.).
      const state = await evaluate("({ adresse: location.href, titre: document.title, texte: (document.body?.innerText ?? '').slice(0, 200) })");
      throw new Error(`${error.message} — ${JSON.stringify(state)}`, { cause: error });
    }
    await sleep(300);
    const documentResponse = responses.find((response) => response.type === 'Document' && response.url.startsWith(appOrigin));
    const scriptResponses = responses.filter((response) => response.type === 'Script' && response.url.startsWith(appOrigin));
    for (const [name, value] of securityHeaders) {
      record(`en-tête de la page : ${name}`, headerValue(documentResponse?.headers ?? {}, name) === value);
    }
    record('fichiers JavaScript chargés avec CSP et nosniff', scriptResponses.length > 0 && scriptResponses.every((response) =>
      headerValue(response.headers, 'Content-Security-Policy') === securityHeaders.get('Content-Security-Policy')
      && headerValue(response.headers, 'X-Content-Type-Options') === 'nosniff'), `${scriptResponses.length} fichier(s)`);
    record('application affichée (formulaire de connexion rendu par React)', true);
    const stylesheets = await evaluate('document.styleSheets.length');
    record('feuilles de style appliquées malgré style-src \'self\'', stylesheets > 0, `${stylesheets} feuille(s)`);

    if (!remote) {
      // 3. Vrai formulaire de connexion : Origin et X-CSRF-Guard de la requête POST.
      await evaluate("document.querySelector('input[type=email]').focus()");
      await call('Input.insertText', { text: 'controle@exemple.test' });
      await evaluate("document.querySelector('input[type=password]').focus()");
      await call('Input.insertText', { text: 'mot-de-passe-factice' });
      await evaluate("document.querySelector('form').requestSubmit()");
      await waitFor(() => apiRequests.some((request) => request.method === 'POST'), 10_000, 'requête de connexion');
      const login = apiRequests.find((request) => request.method === 'POST');
      record('connexion : en-tête Origin égal à l\'origine de l\'application', login.origin === appOrigin, `Origin reçu : ${login.origin}`);
      record('connexion : en-tête X-CSRF-Guard présent', login.csrfGuard === '1');
    } else {
      // 3. Vraie API : POST de même origine émis par le navigateur (son propre en-tête Origin), sans
      // session ni identifiants : le contrôle CSRF doit le laisser passer (401 et non 403), et
      // refuser la même requête sans X-CSRF-Guard.
      const probe = (guard) => {
        const headers = JSON.stringify({ 'Content-Type': 'application/json', ...(guard ? { 'X-CSRF-Guard': '1' } : {}) });
        return evaluate(`fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'same-origin', headers: ${headers}, body: '{}' })
          .then(async (response) => ({ status: response.status, body: await response.text() }))`);
      };
      const accepted = await probe(true);
      record('API réelle : POST de même origine accepté par le contrôle CSRF (401 UNAUTHENTICATED)', accepted.status === 401 && accepted.body.includes('UNAUTHENTICATED'), `HTTP ${accepted.status}`);
      const refused = await probe(false);
      record('API réelle : même requête sans X-CSRF-Guard refusée (403 CSRF_REJECTED)', refused.status === 403 && refused.body.includes('CSRF_REJECTED'), `HTTP ${refused.status}`);
    }

    const violations = await evaluate('window.__cspViolations');
    const cspMessages = logMessages.filter((text) => /Content Security Policy|Refused to (load|apply|execute|connect)/i.test(text));
    record('aucune violation CSP dans l\'application', violations.length === 0 && cspMessages.length === 0,
      violations.length || cspMessages.length ? { violations, messages: cspMessages } : undefined);

    // 4. Clickjacking : la page tierce ne doit pas pouvoir afficher l'application dans un cadre.
    const messagesBefore = logMessages.length;
    await call('Page.navigate', { url: `${attackerOrigin}/` });
    await sleep(1_500);
    const { frameTree } = await call('Page.getFrameTree');
    const child = frameTree.childFrames?.[0]?.frame;
    const framed = await evaluate(`(() => { try { return document.getElementById('cible').contentWindow.location.href; } catch { return 'inaccessible'; } })()`);
    const frameMessages = logMessages.slice(messagesBefore).filter((text) => /frame-ancestors|X-Frame-Options|Refused to (display|frame)/i.test(text));
    // Bloqué si le navigateur l'annonce (message frame-ancestors / X-Frame-Options) ou si le cadre
    // affiche une page d'erreur ; un cadre chargé avec l'application n'est jamais accepté.
    const childShowsApp = Boolean(child) && child.url.startsWith(appOrigin) && child.unreachableUrl === undefined && frameMessages.length === 0;
    const blocked = !childShowsApp && (frameMessages.length > 0 || Boolean(child?.url.startsWith('chrome-error://')) || child?.unreachableUrl !== undefined);
    record('clickjacking : affichage dans un cadre d\'une autre origine bloqué', blocked,
      { cadre: child?.url ?? null, messages: frameMessages.slice(0, 2), accesCadre: framed });

    // 5. HSTS réellement appliqué : après la visite HTTPS, une adresse http:// doit être redirigée
    // par le navigateur lui-même (307 « Internal Redirect », motif HSTS), sans passer par le réseau.
    if (!remote) {
      skipped.push('HSTS appliqué par le navigateur : seulement en HTTPS (mode --url)');
    } else if (options.insecure) {
      skipped.push('HSTS appliqué par le navigateur : invérifiable avec --insecure (pas d\'enregistrement HSTS pour un certificat non approuvé)');
    } else {
      redirects.length = 0;
      const httpUrl = options.httpUrl ?? `http://${new URL(appOrigin).hostname}/`;
      await call('Page.navigate', { url: httpUrl });
      await sleep(1_500);
      const internal = redirects.find((redirect) => redirect.from.startsWith('http://') && redirect.status === 307
        && (redirect.reason === 'HSTS' || /internal/i.test(redirect.statusText)));
      record('HSTS appliqué par le navigateur (http:// redirigé en interne)', Boolean(internal), internal ?? redirects.slice(0, 3));
    }

    const ok = checks.every((check) => check.ok);
    console.log(JSON.stringify({ ok, mode: remote ? 'url' : 'build', browser: version.product, headersFile: options.headers, appOrigin, attackerOrigin, checks, skipped }, null, 2));
    process.exitCode = ok ? 0 : 1;
  } finally {
    try { await devtools?.send('Browser.close'); } catch { /* déjà fermé */ }
    devtools?.close();
    if (browser) {
      await Promise.race([new Promise((resolveExit) => browser.child.once('exit', resolveExit)), sleep(5_000)]);
      if (browser.child.exitCode === null) browser.child.kill();
    }
    appServer?.close();
    attackerServer.close();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        rmSync(profileDirectory, { recursive: true, force: true });
        break;
      } catch {
        await sleep(500);
      }
    }
  }
}

main().catch((error) => {
  console.error(`Erreur : ${error.message}`);
  process.exitCode = 2;
});
