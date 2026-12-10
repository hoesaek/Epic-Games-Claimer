import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser } from './browser-path.js';
import { parseTimes } from './schedule.js';

const env = process.env;
// Anything but the Docker image: portable executable or "npm start".
const desktop = env.IN_CONTAINER !== '1';
// APP_HOME is set by the portable executable to the folder it sits in.
const home = env.APP_HOME || fileURLToPath(new URL('..', import.meta.url));
const envFile = path.join(home, '.env');
if (desktop && fs.existsSync(envFile)) process.loadEnvFile(envFile);

const dataDir = env.DATA_DIR || path.join(home, 'data');
const minutes = (value, fallback) => (Number(value) > 0 ? Number(value) : fallback) * 60_000;

export const cfg = {
    desktop,
    dataDir,
    profileDir: path.join(dataDir, 'profile'),
    screenshotDir: path.join(dataDir, 'screenshots'),
    chromiumPath: env.CHROMIUM_PATH || findBrowser(),
    // The container is already the sandbox; on a real desktop keep Chromium's own.
    sandbox: desktop && env.CHROMIUM_NO_SANDBOX !== '1',
    // On a desktop the dashboard stays private to this computer.
    host: env.HOST || (desktop ? '127.0.0.1' : '0.0.0.0'),
    port: Number(env.PORT) || 8080,
    // null: no noVNC, the browser window is directly on screen.
    novncPort: desktop ? null : Number(env.NOVNC_PORT) || 6080,
    openDashboard: desktop && env.OPEN_DASHBOARD !== '0',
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
