// Fixed settings: paths, timings and the few options that need a restart (from .env).
// Everything the user may change at any time lives in settings.js.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_NAME = 'Epic Games Claimer';

/** Reads KEY=value lines; values already in the environment win. */
export function loadEnvFile(file, env = process.env) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
    for (const line of text.split(/\r?\n/)) {
        const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
        if (match && env[match[1]] === undefined) env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
}

export function createConfig(env = process.env) {
    const home = env.APP_HOME || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    loadEnvFile(path.join(home, '.env'), env);
    const dataDir = path.resolve(home, env.DATA_DIR || 'data');
    const port = Number(env.PORT) || 8080;
    const seconds = (name, fallback) => (Number(env[name]) || fallback) * 1000;
    return {
        home,
        dataDir,
        port,
        dashboardUrl: `http://127.0.0.1:${port}`,
        portable: env.EGC_PORTABLE === '1',
        chromiumPath: env.CHROMIUM_PATH || null,
        dryRun: env.DRY_RUN === '1',
        logFile: path.join(dataDir, 'claimer.log'),
        pageTimeout: seconds('PAGE_TIMEOUT', 60),
        orderTimeout: seconds('ORDER_TIMEOUT', 90),
        loginTimeout: seconds('LOGIN_TIMEOUT', 900),
        captchaTimeout: seconds('CAPTCHA_TIMEOUT', 600),
        listTimeout: seconds('LIST_TIMEOUT', 30),
        pollInterval: 1000,
        resendAfter: 20_000, // an order left without any answer is sent again
        catalogMaxPages: 60,
        // Pauses between two claims, so the account does not look like a robot in a hurry.
        claimPause: [seconds('CLAIM_PAUSE_MIN', 20), seconds('CLAIM_PAUSE_MAX', 60)],
    };
}
