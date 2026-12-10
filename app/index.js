import { cfg } from './config.js';
import { createRunner } from './runner.js';
import { nextRun } from './schedule.js';
import { createDashboard } from './server.js';
import { openStore } from './store.js';

const store = await openStore(cfg.dataDir);
let next = null;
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

function schedule() {
    next = nextRun(cfg.checkTimes);
    dashboard.publishStatus();
    setTimeout(() => {
        if (!runner.start('scheduled')) dashboard.log('INFO', 'Vérification planifiée ignorée : routine déjà en cours.');
        schedule();
    }, next - Date.now());
}

for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, async () => {
        await runner.stop();
        process.exit(0);
    });
}

dashboard.server.listen(cfg.port, () => {
    dashboard.log('INFO', `Dashboard disponible sur le port ${cfg.port}.`);
    schedule();
    dashboard.log('INFO', `Prochaine vérification : ${next.toLocaleString('fr-FR')}.`);
    if (cfg.runOnStart) runner.start('scheduled');
});
