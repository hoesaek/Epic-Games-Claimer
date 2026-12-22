// Entry point: one instance per user, the local server, the notification area icon, and the
// engine that does the work. Windows first; runs anywhere Node and a Chromium browser do.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { browserName, findBrowser, isWindowClosed, openBrowser, showBanner } from './browser.js';
import { APP_NAME, createConfig } from './config.js';
import * as desktop from './desktop.js';
import { createEngine } from './engine.js';
import { createLog } from './log.js';
import { createNotifier } from './notify.js';
import { APP_ID, createServer } from './server.js';
import { openSettings } from './settings.js';
import { DECLINED, LIBRARY, openStore } from './store.js';
import * as epic from './stores/epic.js';
import * as steam from './stores/steam.js';

const cfg = createConfig();
fs.mkdirSync(cfg.dataDir, { recursive: true });
const log = createLog({ file: cfg.logFile, echo: !cfg.portable });

if (process.argv.includes('--self-test')) {
    const { selfTest } = await import('./selftest.js');
    process.exit(await selfTest(cfg));
}

const stores = { epic, steam };
const executable = findBrowser();
const profileDir = executable ? path.join(cfg.dataDir, `profile-${browserName(executable)}`) : null;
// No settings yet: first launch of this version (a new install, or an update of version 1).
const firstLaunch = !fs.existsSync(path.join(cfg.dataDir, 'settings.json'));
const settings = await openSettings(cfg.dataDir);
const store = await openStore(cfg.dataDir);
const notifier = createNotifier({ settings, log });

const cookieFile = path.join(cfg.dataDir, 'cookies.json');
const ours = (cookie) => /(^|\.)(epicgames\.com|steampowered\.com|steamcommunity\.com)$/.test(cookie.domain.replace(/^\./, ''));
const loadCookies = async () => JSON.parse(await fsp.readFile(cookieFile, 'utf8').catch(() => '[]'));
const saveCookies = (cookies) => fsp.writeFile(cookieFile, JSON.stringify(cookies.filter(ours)));

let server = null;
const engine = createEngine({
    cfg, settings, store, log, stores, notifier, isWindowClosed, showBanner, loadCookies, saveCookies,
    openBrowser: (options) => {
        if (!executable) throw new Error('aucun navigateur compatible : installez Brave, Chrome ou Edge');
        return openBrowser({ executable, profileDir, timeout: cfg.pageTimeout, extraCookies: [...epic.cookies, ...steam.cookies], ...options });
    },
    onChange: () => server?.changed(),
});

const time = (iso) => (iso ? new Date(iso).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null);
const keyOf = (item) => `${item.store}:${item.id}`;
const brief = (item) => ({
    key: keyOf(item), store: item.store, storeLabel: stores[item.store]?.label ?? item.store, title: item.title,
    url: item.url, cover: item.cover ?? null, status: item.status, kind: item.kind, detail: item.detail ?? null,
    starts: item.starts ?? null, ends: item.ends ?? null, done: item.done ?? item.updated ?? null, go: `/go/${encodeURIComponent(keyOf(item))}`,
});

/** The library as this app knows it, and what the user turned down. */
const libraryView = () => store.list((item) => LIBRARY.has(item.status) || DECLINED.has(item.status)).map((item) => ({
    ...brief(item),
    removable: LIBRARY.has(item.status) && Boolean(stores[item.store]?.removable?.(item)),
    removing: engine.removing(keyOf(item)),
    removal: item.removal ?? null, // why the last attempt failed
    help: stores[item.store]?.removalHelp?.(item) ?? null,
    over: Boolean(item.ends && new Date(item.ends) <= new Date()),
}));

/** The games named in a request: { key } or { keys }. */
function keysOf(body) {
    const keys = body?.keys ?? [body?.key];
    if (!Array.isArray(keys) || !keys.length || keys.length > 200 || keys.some((key) => typeof key !== 'string')) throw new Error('Aucun jeu indiqué.');
    return keys;
}

function statusView() {
    const a = engine.attention();
    const all = store.list();
    const claimed = all.filter((item) => item.status === 'claimed');
    return {
        accounts: { epic: store.account('epic'), steam: store.account('steam') },
        running: engine.status.running,
        attention: engine.status.attention,
        needsLogin: a.logins.map((name) => stores[name].label),
        todo: a.items.map(brief),
        queue: a.queue,
        queued: engine.waiting().map(brief),
        proposed: engine.proposed().map(brief),
        upcoming: engine.upcoming().map(brief),
        recent: claimed.slice(0, 30).map(brief),
        problems: all.filter((item) => ['failed', 'given-up'].includes(item.status)).slice(0, 10).map(brief),
        counts: {
            claimed: claimed.length,
            catalog: claimed.filter((item) => item.kind === 'catalog').length,
            owned: all.filter((item) => item.status === 'owned').length,
        },
        catalogs: Object.values(stores).filter((st) => settings.get()[`${st.name}Catalog`]).map((st) => ({ label: st.label, ...store.catalog(st.name) })),
        nextRelease: engine.status.nextRelease,
        lastCheck: engine.status.lastCheck,
        lastError: engine.status.lastError,
        browser: executable ?? null,
        appPath: cfg.portable ? process.execPath : null,
        present: engine.presence.present,
        dryRun: cfg.dryRun,
    };
}

function trayView() {
    const a = engine.attention();
    const running = engine.status.running;
    const s = settings.get();
    const games = a.items.length + a.queue;
    let tooltip = APP_NAME;
    if (running) tooltip = `En cours${running.current ? ` : ${running.current}` : '…'}`;
    else if (a.count) tooltip = `${APP_NAME} : ${a.count} action${a.count > 1 ? 's' : ''} en attente`;
    else if (engine.status.nextRelease) tooltip = `${APP_NAME} : prochain jeu Epic ${time(engine.status.nextRelease)}`;
    return {
        tooltip,
        status: `Epic : ${store.account('epic') ?? 'non connecté'}${s.steam ? ` · Steam : ${store.account('steam') ?? 'non connecté'}` : ''}`,
        state: running ? 'working' : a.count ? 'attention' : engine.status.lastError ? 'error' : 'idle',
        resolve: a.logins.length ? `Se connecter à ${a.logins.map((name) => stores[name].label).join(' et ')}`
            : games ? `Récupérer ${games > 1 ? `${games} jeux` : '1 jeu'} (fenêtre)` : null,
        busy: Boolean(running),
        note: engine.takeNote(),
    };
}

async function applyAutostart() {
    if (!cfg.portable || process.platform !== 'win32') return;
    await desktop.setAutostart(settings.get().autostart, process.execPath)
        .catch((error) => log('WARNING', `Démarrage avec Windows non modifié : ${error.message}`));
}

let tray = null;
async function shutdown() {
    engine.stop();
    tray?.stop();
    await store.flush();
    process.exit(0);
}

const routes = {
    'GET /api/status': () => statusView(),
    'GET /api/library': () => ({ items: libraryView() }),
    'GET /api/settings': () => settings.get(),
    'POST /api/settings': async (params, body) => {
        const before = settings.get();
        const after = await settings.update(body ?? {});
        if (before.autostart !== after.autostart) await applyAutostart();
        if (before.steam !== after.steam || before.epicCatalog !== after.epicCatalog || before.steamCatalog !== after.steamCatalog || before.catalogAsk !== after.catalogAsk || before.epicGiveaways !== after.epicGiveaways) engine.check('settings');
        return { settings: after, message: 'Paramètres enregistrés.' };
    },
    'POST /api/claim': () => {
        engine.check('manual');
        return { message: engine.status.running ? 'Une récupération est déjà en cours.' : 'Recherche de jeux gratuits lancée.' };
    },
    'POST /api/resolve': () => {
        const started = engine.start('resolve');
        return { message: started ? 'Une fenêtre va s’ouvrir.' : 'La fenêtre s’ouvrira à la fin de la récupération en cours.' };
    },
    'POST /api/refuse': async (params, body) => {
        const keys = keysOf(body);
        for (const key of keys) await engine.refuse(key);
        return { message: keys.length > 1 ? `${keys.length} jeux refusés.` : 'Refusé : il ne sera plus proposé.' };
    },
    'POST /api/want': async (params, body) => {
        const keys = keysOf(body);
        for (const key of keys) await engine.want(key);
        return { message: 'Ce sera ajouté au prochain passage.' };
    },
    // One game at a time, named by the user, who confirmed it in the dashboard.
    'POST /api/remove': (params, body) => {
        const [key, ...others] = keysOf(body);
        if (others.length) throw new Error('Un seul jeu à la fois.');
        const started = engine.remove(key);
        return { message: started ? 'Retrait en cours…' : 'Le retrait se fera à la fin de la récupération en cours.' };
    },
    'POST /api/tray': (params) => {
        engine.reportIdle(Number(params.get('idle')) || 0);
        return trayView();
    },
    'POST /api/test-notify': async () => {
        engine.note({ title: 'Notification de test', text: 'Les notifications Windows fonctionnent.' });
        const results = await notifier.send({ type: 'test', title: 'Notification de test', text: 'Epic Games Claimer peut vous prévenir ici.' });
        return { results };
    },
    'POST /api/connection': async () => {
        // Mullvad's service says whether this connection goes through its VPN, and whether the
        // address is on blocklists (what VPN and server addresses usually are).
        const answer = await fetch('https://am.i.mullvad.net/json', { signal: AbortSignal.timeout(15_000) }).then((r) => r.json());
        return {
            viaMullvad: Boolean(answer.mullvad_exit_ip),
            blocklisted: Boolean(answer.blacklisted?.blacklisted),
            country: answer.country ?? null,
            organization: answer.organization ?? null,
        };
    },
    'POST /api/quit': () => {
        setTimeout(shutdown, 300);
        return { message: 'Application arrêtée.' };
    },
};

server = createServer({
    routes,
    log,
    redirect: async (key) => {
        const [name, ...rest] = key.split(':');
        const item = stores[name] && store.get(name, rest.join(':'));
        if (!item) return null;
        log('INFO', `Lien ouvert pour ${item.title} : la bibliothèque sera vérifiée dans quelques minutes.`);
        engine.opened(key);
        return engine.directLink(item);
    },
});

// Runs for weeks in the background: an unexpected error is written down, it does not end the app.
process.on('unhandledRejection', (error) => log('ERROR', `Erreur inattendue : ${error?.stack ?? error}`));

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGBREAK']) process.once(signal, shutdown);

server.server.on('error', async (error) => {
    if (error.code !== 'EADDRINUSE') throw error;
    // Started a second time: show the dashboard of the instance already running.
    const health = await fetch(`${cfg.dashboardUrl}/api/health`).then((r) => r.json()).catch(() => null);
    if (health?.app === APP_ID) {
        desktop.openUrl(cfg.dashboardUrl);
        process.exit(0);
    }
    log('ERROR', `Le port ${cfg.port} est pris par un autre programme : choisissez-en un autre (PORT dans .env).`);
    setTimeout(() => process.exit(1), 500);
});

server.server.listen(cfg.port, '127.0.0.1', async () => {
    log('INFO', `${APP_NAME} démarré. Tableau de bord : ${cfg.dashboardUrl}`);
    if (executable) log('INFO', `Navigateur utilisé : ${executable}`);
    else log('ERROR', 'Aucun navigateur compatible trouvé : installez Brave, Chrome ou Edge.');
    if (cfg.dryRun) log('WARNING', 'Mode simulation (DRY_RUN=1) : rien ne sera ajouté.');
    await applyAutostart();
    const trayExe = process.env.EGC_TRAY || path.join(cfg.home, 'src', 'tray', 'EpicGamesClaimerTray.exe');
    if (process.platform === 'win32' && fs.existsSync(trayExe)) {
        tray = desktop.startTray({ executable: trayExe, baseUrl: cfg.dashboardUrl, log });
        if (firstLaunch) {
            engine.note({ title: `${APP_NAME} est lancé`, text: 'Il travaille en arrière-plan : son icône est près de l’horloge.' });
        }
    } else if (firstLaunch) {
        desktop.openUrl(cfg.dashboardUrl);
    }
    engine.begin();
});
