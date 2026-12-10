// Orchestrates one run at a time: what to claim, with which browser, and who to tell.
//
// On a desktop (cfg.background) every run is invisible. A window only opens when nobody
// else can act: signing in to Epic. Captchas during a background run are not waited for:
// the user is notified and solves them later with a "resolve" run, which is visible.
// In Docker the browser is always "visible" on the virtual screen, reachable through noVNC.
import fs from 'node:fs/promises';
import path from 'node:path';
import * as epic from './claimer.js';
import { fetchFreeOffers } from './feed.js';

const MESSAGES = {
    claimed: ['SUCCESS', 'Ajouté à la bibliothèque'],
    owned: ['INFO', 'Déjà dans la bibliothèque'],
    unavailable: ['WARNING', 'Indisponible dans votre région'],
    'requires-base-game': ['WARNING', 'Nécessite le jeu de base'],
    skipped: ['INFO', 'DRY_RUN actif, commande non passée'],
    failed: ['ERROR', 'Échec'],
};

export const CAPTCHA_PENDING = 'Epic demande une vérification (captcha) avant d’ajouter des jeux. '
    + 'Cliquez sur « Résoudre » dans le tableau de bord pour la faire.';

const KEEP_ALIVE = 20 * 3_600_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createRunner({
    cfg, store, log, onChange,
    fetchOffers = fetchFreeOffers, browser = epic, notifyDesktop = () => {},
}) {
    const status = { running: false, attention: null };
    let context = null;
    let page = null;
    let stopping = false;
    let signedIn = false;

    async function notify(message, { desktop = false, url } = {}) {
        if (desktop) notifyDesktop(message, url);
        if (!cfg.notifyUrl) return;
        const discord = cfg.notifyUrl.includes('discord.com/api/webhooks/');
        await fetch(cfg.notifyUrl, {
            method: 'POST',
            headers: { 'content-type': discord ? 'application/json' : 'text/plain; charset=utf-8' },
            body: discord ? JSON.stringify({ content: message }) : message,
            signal: AbortSignal.timeout(15_000),
        }).catch((error) => log('WARNING', `Notification non envoyée : ${error.message}`));
    }

    /** Something to do now, in the window that is open. */
    async function askHuman(message) {
        status.attention = message;
        onChange();
        log('WARNING', message);
        await notify(`Epic Games Claimer : ${message}`, { desktop: true });
    }

    /** Something to do later: remembered, and announced only once. */
    async function setPending(message) {
        const known = store.needsHuman === message;
        await store.setNeedsHuman(message);
        onChange();
        if (known) return;
        log('WARNING', message);
        await notify(message, { desktop: true, url: cfg.dashboardUrl });
    }

    // Only a signed-in session is saved: a timed-out login must not overwrite a good one.
    async function saveSession() {
        if (!signedIn || !context) return;
        await context.cookies().then((cookies) => store.saveCookies(cookies)).catch(() => {});
    }

    async function closeBrowser() {
        if (!context) return;
        await saveSession();
        await context.close().catch(() => {});
        context = null;
        page = null;
    }

    async function openBrowser(headless) {
        await closeBrowser();
        context = await browser.openBrowser(cfg, await store.loadCookies(), { headless });
        page = context.pages()[0] ?? await context.newPage();
    }

    /** Returns false when it had to give up (captcha, repeated failures, window closed, shutdown). */
    async function claimList(offers, deps, { bulk = false } = {}) {
        let failuresInARow = 0;
        const added = [];
        let goOn = true;

        for (const [index, offer] of offers.entries()) {
            if (stopping) return false;
            log('INFO', `Analyse : ${offer.title}`);
            let result;
            try {
                result = await browser.claimOffer(page, offer, deps);
            } catch (error) {
                if (stopping) return false; // the browser was closed under our feet
                if (browser.isWindowClosed(error)) {
                    log('WARNING', 'Fenêtre fermée : passage interrompu.');
                    return false;
                }
                result = { status: 'failed', detail: error.message.split('\n')[0] };
            }
            status.attention = null;
            onChange();

            const [level, text] = MESSAGES[result.status];
            log(level, `${text} : ${offer.title}${result.detail ? ` (${result.detail})` : ''}`);
            if (result.status !== 'skipped') {
                // A captcha is not the game's fault: it does not count as an attempt.
                await store.record(offer, result.status, { countAttempt: !result.blocked });
            }
            if (result.status === 'claimed') {
                added.push(offer.title);
                if (store.needsHuman) await store.setNeedsHuman(null);
                if (!bulk) await notify(`Jeu ajouté à votre bibliothèque : ${offer.title}`, { desktop: true });
            }
            if (result.status === 'failed') {
                await fs.mkdir(cfg.screenshotDir, { recursive: true });
                await page.screenshot({ path: path.join(cfg.screenshotDir, `${offer.id}.png`) }).catch(() => {});
                if (!bulk && !result.blocked) await notify(`Échec pour ${offer.title} : ${result.detail}\n${offer.url}`);
            }

            failuresInARow = result.status === 'failed' ? failuresInARow + 1 : 0;
            if (result.blocked && !deps.interactive) await setPending(CAPTCHA_PENDING);
            // Insisting after a refusal would only trigger more captchas.
            if (result.blocked || (bulk && failuresInARow >= 3)) {
                log('WARNING', 'Arrêt de la série, reprise au prochain passage.');
                goOn = false;
                break;
            }
            const ordered = result.status === 'claimed' || result.status === 'failed';
            if (bulk && ordered && index < offers.length - 1) await sleep(cfg.claimPause);
        }

        if (bulk && added.length) {
            await notify(`${added.length} jeu(x) gratuit(s) ajouté(s) : ${added.join(', ')}`, { desktop: true });
        }
        return goOn;
    }

    /** mode: "scheduled" | "manual" | "catalog" (in the background) | "resolve" (in a window) */
    async function execute(mode) {
        const interactive = !cfg.background || mode === 'resolve';
        let offers = [];
        if (mode !== 'catalog') {
            offers = await fetchOffers(cfg.country);
            log('INFO', offers.length
                ? `Jeux offerts actuellement : ${offers.map((o) => o.title).join(', ')}`
                : 'Aucun jeu offert en ce moment.');
        }
        const withCatalog = mode === 'catalog' || cfg.claimCatalog;

        if (mode === 'scheduled') {
            offers = offers.filter((o) => !store.isDone(o.id));
            // Even with nothing new, one visit a day keeps the Epic session alive.
            const visitedRecently = Date.now() - store.lastVisit < KEEP_ALIVE;
            if (store.user && !offers.length && !withCatalog && visitedRecently) {
                log('INFO', 'Rien de nouveau à récupérer.');
                return;
            }
        }

        const deps = { cfg, log, askHuman, interactive };
        signedIn = false;
        try {
            await openBrowser(!interactive);
            let user = await browser.checkLogin(page, deps);
            if (!user) {
                if (!interactive) {
                    log('INFO', user === null
                        ? 'Connexion à Epic nécessaire : ouverture d’une fenêtre.'
                        : 'Epic affiche une vérification de sécurité : ouverture d’une fenêtre.');
                    await openBrowser(false);
                }
                user = await browser.waitForLogin(page, { ...deps, interactive: true });
                signedIn = true;
                if (!interactive) {
                    await openBrowser(true); // the window closes, the rest is invisible
                    log('INFO', 'Connexion enregistrée : la suite se fait en arrière-plan.');
                }
            }
            signedIn = true;
            await store.setUser(user);
            await store.touch();
            status.attention = null;
            onChange();

            let finished = await claimList(offers, deps);
            if (finished && withCatalog) {
                const batch = await browser.discoverCatalog(page, {
                    cfg, limit: cfg.catalogBatch, priority: (id) => store.priority(id),
                });
                log('INFO', batch.length
                    ? `Catalogue gratuit : ${batch.length} jeu(x) à ajouter pendant ce passage.`
                    : 'Catalogue gratuit : tout est déjà dans la bibliothèque.');
                finished = await claimList(batch, deps, { bulk: true });
            }
            if (finished && interactive && store.needsHuman) await store.setNeedsHuman(null);
        } finally {
            await closeBrowser();
            signedIn = false;
        }
    }

    return {
        status,
        /** Starts a run in the background. Returns false if one is already going. */
        start(mode) {
            if (status.running || stopping) return false;
            status.running = true;
            onChange();
            this.done = execute(mode)
                .catch(async (error) => {
                    if (stopping) return;
                    const message = error.message.split('\n')[0];
                    log('ERROR', message);
                    if (!browser.isWindowClosed(error)) await notify(`Epic Games Claimer : ${message}`);
                })
                .finally(() => {
                    status.running = false;
                    status.attention = null;
                    onChange();
                    log('INFO', 'Fin de la routine.');
                });
            return true;
        },
        /** Closes the browser cleanly so its profile (the login) is flushed to disk. */
        async stop() {
            stopping = true;
            await closeBrowser();
        },
        done: Promise.resolve(),
    };
}
