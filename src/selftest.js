// `--self-test`: proves on a machine that the dashboard answers and a browser can be driven,
// without touching the user's data or any store account.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findBrowser, openBrowser } from './browser.js';
import { createLog } from './log.js';
import { createServer } from './server.js';

export async function selfTest(cfg) {
    let failures = 0;
    const check = async (label, test) => {
        try {
            const detail = await test();
            console.log(`OK  ${label}${detail ? ` : ${detail}` : ''}`);
        } catch (error) {
            failures++;
            console.log(`ERR ${label} : ${error.message}`);
        }
    };
    await check('tableau de bord', async () => {
        const { server } = createServer({ routes: {}, redirect: async () => null, log: createLog() });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address();
        const page = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.text());
        server.close();
        if (!page.includes('Epic Games Claimer')) throw new Error('page incomplète');
    });
    if (process.env.EGC_TRAY) {
        await check('icône de notification', async () => { await fs.access(process.env.EGC_TRAY); });
    }
    await check('navigateur', async () => {
        const executable = findBrowser();
        if (!executable) throw new Error('aucun navigateur Chromium installé');
        const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'egc-selftest-'));
        try {
            const context = await openBrowser({ executable, profileDir, timeout: 30_000, headless: true });
            const page = context.pages()[0] ?? await context.newPage();
            await page.setContent('<p id="x">ok</p>');
            const text = await page.locator('#x').innerText();
            await context.close();
            if (text !== 'ok') throw new Error('page non rendue');
        } finally {
            await fs.rm(profileDir, { recursive: true, force: true }).catch(() => {});
        }
        return executable;
    });
    return failures ? 1 : 0;
}
