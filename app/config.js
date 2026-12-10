import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser } from './browser-path.js';
import { parseTimes } from './schedule.js';

const env = process.env;
// Anything but the Docker image: portable executable or "npm start".
const desktop = env.IN_CONTAINER !== '1';
// Set by the portable executable, which also sets APP_HOME to the folder it sits in.
const portable = env.EGC_PORTABLE === '1';
const home = env.APP_HOME || fileURLToPath(new URL('..', import.meta.url));
const envFile = path.join(home, '.env');
if (desktop && fs.existsSync(envFile)) process.loadEnvFile(envFile);

const dataDir = env.DATA_DIR || path.join(home, 'data');
const chromiumPath = env.CHROMIUM_PATH || findBrowser();
const browserName = path.basename(chromiumPath || 'chromium').replace(/\.exe$/i, '').toLowerCase().replaceAll(' ', '-');
const minutes = (value, fallback) => (Number(value) > 0 ? Number(value) : fallback) * 60_000;
const port = Number(env.PORT) || 8080;

export const cfg = {
    desktop,
    portable,
    dataDir,
    // One profile per browser: a profile written by one cannot safely be reopened by another.
    profileDir: path.join(dataDir, desktop ? `profile-${browserName}` : 'profile'),
    screenshotDir: path.join(dataDir, 'screenshots'),
    logFile: desktop ? path.join(dataDir, 'claimer.log') : null,
    chromiumPath,
    // The container is already the sandbox; on a real desktop keep Chromium's own.
    sandbox: desktop && env.CHROMIUM_NO_SANDBOX !== '1',
    // On a desktop the dashboard stays private to this computer.
    host: env.HOST || (desktop ? '127.0.0.1' : '0.0.0.0'),
    port,
    dashboardUrl: `http://127.0.0.1:${port}`,
    // null: no noVNC, windows open directly on screen.
    novncPort: desktop ? null : Number(env.NOVNC_PORT) || 6080,
    // Desktop: invisible browser, a window only to sign in or to solve a captcha on request.
    background: desktop && env.BACKGROUND !== '0',
    desktopNotify: desktop && env.DESKTOP_NOTIFY !== '0',
    // Only the portable executable registers itself to start with the session.
    manageAutostart: desktop && portable && env.AUTOSTART !== '0',
    checkTimes: parseTimes(env.CHECK_TIMES || '17:05,23:05'),
    country: (env.COUNTRY || 'FR').toUpperCase(),
    dashboardPassword: env.DASHBOARD_PASSWORD || '',
    notifyUrl: env.NOTIFY_URL || '',
    loginTimeout: minutes(env.LOGIN_TIMEOUT_MIN, 15),
    captchaTimeout: minutes(env.CAPTCHA_TIMEOUT_MIN, 10),
    orderTimeout: 90_000,
    pageTimeout: 60_000,
    pollInterval: 1000,
    // Whole free catalog, a few games per run: bulk ordering is what triggers captchas.
    claimCatalog: env.CLAIM_CATALOG !== '0',
    catalogBatch: Number(env.CATALOG_BATCH) || 10,
    catalogMaxPages: 50,
    listTimeout: 30_000,
    claimPause: 20_000,
    runOnStart: env.RUN_ON_START !== '0',
    dryRun: env.DRY_RUN === '1',
};
