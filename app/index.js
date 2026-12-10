import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { format } from 'node:util';
import { cfg } from './config.js';
import * as desktop from './desktop.js';
import { createRunner } from './runner.js';
import { nextRun } from './schedule.js';
import { createDashboard } from './server.js';
import { openStore } from './store.js';

if (process.argv.includes('--self-test')) {
    const { selfTest } = await import('./selftest.js');
    process.exit(await selfTest(cfg));
}

// macOS and Linux: started from a terminal, carry on in the background and give the prompt back.
if (cfg.portable && process.platform !== 'win32' && !process.argv.includes('--foreground')) {
    spawn(process.execPath, ['--foreground'], { detached: true, stdio: 'ignore' }).unref();
    console.log(`Epic Games Claimer tourne en arrière-plan. Tableau de bord : ${cfg.dashboardUrl}`);
    process.exit(0);
}

// No console on a desktop: everything also goes to a log file next to the data.
if (cfg.logFile) {
    fs.mkdirSync(cfg.dataDir, { recursive: true });
    try {
        if (fs.statSync(cfg.logFile).size > 2_000_000) fs.renameSync(cfg.logFile, `${cfg.logFile}.old`);
    } catch { /* no log yet */ }
    const file = fs.createWriteStream(cfg.logFile, { flags: 'a' });
    for (const level of ['log', 'warn', 'error']) {
        const original = console[level];
        console[level] = (...args) => {
            file.write(`${new Date().toISOString().slice(0, 10)} ${format(...args)}\n`);
            original(...args);
        };
    }
}

const notifyDesktop = (message, url) => {
    if (cfg.desktopNotify) desktop.notify(message, url);
};

const store = await openStore(cfg.dataDir);
let next = nextRun(cfg.checkTimes);
let runner;

const getStatus = () => ({
    user: store.user,
    running: runner.status.running,
    attention: runner.status.attention,
    needsHuman: store.needsHuman,
    nextRun: next,
    novncPort: cfg.novncPort,
    desktop: cfg.desktop,
    autostart: cfg.manageAutostart ? store.autostart : null,
});

async function applyAutostart() {
    if (!cfg.manageAutostart) return;
    await desktop.setAutostart(store.autostart, process.execPath)
        .catch((error) => dashboard.log('WARNING', `Démarrage automatique non modifié : ${error.message}`));
}

async function shutdown() {
    await runner.stop();
    process.exit(0);
}

const dashboard = createDashboard({
    cfg,
    getStatus,
    getHistory: () => store.history(),
    startRun: (mode) => runner.start(mode),
    commands: cfg.desktop ? {
        '/api/quit': async () => {
            setTimeout(shutdown, 300);
            return 'Application arrêtée.';
        },
        '/api/autostart': async (params) => {
            await store.setAutostart(params.get('enabled') === '1');
            await applyAutostart();
            dashboard.publishStatus();
            return store.autostart ? 'Démarrage automatique activé.' : 'Démarrage automatique désactivé.';
        },
    } : {},
});

runner = createRunner({ cfg, store, log: dashboard.log, onChange: () => dashboard.publishStatus(), notifyDesktop });

function startRun() {
    if (!cfg.chromiumPath) {
        dashboard.log('ERROR', 'Aucun navigateur trouvé : installez Chrome, Edge, Brave ou Chromium (ou définissez CHROMIUM_PATH).');
        notifyDesktop('Aucun navigateur compatible trouvé : installez Chrome, Edge ou Brave.');
    } else if (!runner.start('scheduled')) {
        dashboard.log('INFO', 'Vérification planifiée ignorée : routine déjà en cours.');
    }
}

// SIGHUP is what Windows sends when a console is closed.
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGBREAK']) process.once(signal, shutdown);

dashboard.server.on('error', async (error) => {
    if (error.code !== 'EADDRINUSE') throw error;
    // Launched a second time: show the dashboard of the instance already running.
    const health = await fetch(`${cfg.dashboardUrl}/api/health`).then((r) => r.json()).catch(() => null);
    if (health?.app === 'epic-games-claimer') {
        if (cfg.desktop) desktop.openUrl(cfg.dashboardUrl);
        process.exit(0);
    }
    const message = `Le port ${cfg.port} est pris par un autre programme : choisissez-en un autre (PORT dans .env).`;
    console.error(message);
    notifyDesktop(message);
    setTimeout(() => process.exit(1), 2000);
});

dashboard.server.listen(cfg.port, cfg.host, async () => {
    dashboard.log('INFO', `Tableau de bord : ${cfg.dashboardUrl}`);
    if (cfg.desktop && cfg.chromiumPath) dashboard.log('INFO', `Navigateur utilisé : ${cfg.chromiumPath}`);
    dashboard.log('INFO', `Prochaine vérification : ${next.toLocaleString('fr-FR')}.`);
    await applyAutostart();
    // Compares the wall clock often: a single long timer would drift while a computer sleeps.
    setInterval(() => {
        if (Date.now() < next) return;
        next = nextRun(cfg.checkTimes);
        dashboard.publishStatus();
        startRun();
    }, 30_000);
    if (cfg.runOnStart) startRun();
});
