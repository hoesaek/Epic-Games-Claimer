// "--self-test": checks that this build can serve its dashboard and drive a browser.
// Nothing is sent over the network and the real data folder is left alone.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openBrowser } from './claimer.js';
import { createDashboard } from './server.js';

export async function selfTest(cfg) {
    const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claimer-selftest-'));
    const dashboard = createDashboard({ cfg: {}, getStatus: () => ({}), getHistory: () => [], startRun: () => false });
    let context;
    try {
        await new Promise((resolve) => dashboard.server.listen(0, '127.0.0.1', resolve));
        const base = `http://127.0.0.1:${dashboard.server.address().port}`;
        const page = await fetch(`${base}/`);
        if (!page.ok || !(await page.text()).includes('Epic Games Claimer')) throw new Error('tableau de bord illisible');
        console.log('OK  tableau de bord');

        if (!cfg.chromiumPath) throw new Error('aucun navigateur trouvé');
        context = await openBrowser({ ...cfg, profileDir, headless: true });
        const tab = await context.newPage();
        await tab.setContent('<h1>ok</h1>');
        if (await tab.locator('h1').innerText() !== 'ok') throw new Error('navigateur muet');
        console.log(`OK  navigateur : ${cfg.chromiumPath}`);
        return 0;
    } catch (error) {
        console.error(`ECHEC ${error.message}`);
        return 1;
    } finally {
        await context?.close().catch(() => {});
        dashboard.server.closeAllConnections();
        dashboard.server.close();
        await fs.rm(profileDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    }
}
