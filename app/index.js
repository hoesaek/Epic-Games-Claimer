import { spawn } from 'node:child_process';
import { cfg } from './config.js';
import { createRunner } from './runner.js';
import { nextRun } from './schedule.js';
import { createDashboard } from './server.js';
import { openStore } from './store.js';

if (process.argv.includes('--self-test')) {
    const { selfTest } = await import('./selftest.js');
    process.exit(await selfTest(cfg));
}

const dashboardUrl = `http://127.0.0.1:${cfg.port}`;
function openInDefaultBrowser(url) {
    const [command, args] = {
        win32: ['cmd', ['/c', 'start', '', url]],
        darwin: ['open', [url]],
    }[process.platform] ?? ['xdg-open', [url]];
    spawn(command, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}

const store = await openStore(cfg.dataDir);
let next = nextRun(cfg.checkTimes);
let runner;

const getStatus = () => ({
    user: store.user,
    running: runner.status.running,
    attention: runner.status.attention,
    nextRun: next,
    novncPort: cfg.novncPort,
});

const dashboard = createDashboard({
    cfg,
    getStatus,
    getHistory: () => store.history(),
    startRun: (mode) => runner.start(mode),
});

runner = createRunner({ cfg, store, log: dashboard.log, onChange: () => dashboard.publishStatus() });

function startRun() {
    if (!cfg.chromiumPath) {
        dashboard.log('ERROR', 'Aucun navigateur trouvé : installez Chrome, Edge ou Chromium (ou définissez CHROMIUM_PATH).');
    } else if (!runner.start('scheduled')) {
        dashboard.log('INFO', 'Vérification planifiée ignorée : routine déjà en cours.');
    }
}

// SIGHUP is what Windows sends when the console window is closed.
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGBREAK']) {
    process.once(signal, async () => {
        await runner.stop();
        process.exit(0);
    });
}

dashboard.server.on('error', (error) => {
    if (error.code !== 'EADDRINUSE') throw error;
    console.error(`Le port ${cfg.port} est déjà utilisé : l'application tourne probablement déjà.`);
    if (cfg.openDashboard) openInDefaultBrowser(dashboardUrl);
    setTimeout(() => process.exit(1), 10_000);
});

dashboard.server.listen(cfg.port, cfg.host, () => {
    dashboard.log('INFO', `Tableau de bord : ${dashboardUrl}`);
    dashboard.log('INFO', `Prochaine vérification : ${next.toLocaleString('fr-FR')}.`);
    // Compares the wall clock often: a single long timer would drift while a computer sleeps.
    setInterval(() => {
        if (Date.now() < next) return;
        next = nextRun(cfg.checkTimes);
        dashboard.publishStatus();
        startRun();
    }, 30_000);
    if (cfg.openDashboard) openInDefaultBrowser(dashboardUrl);
    if (cfg.runOnStart) startRun();
});
