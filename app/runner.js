// Orchestrates one run at a time: what to claim, with which browser, and who to tell.
import fs from 'node:fs/promises';
import path from 'node:path';
import * as epic from './claimer.js';
import { fetchFreeOffers } from './feed.js';

const MESSAGES = {
    claimed: ['SUCCESS', 'Récupéré'],
    owned: ['INFO', 'Déjà dans la bibliothèque'],
    unavailable: ['WARNING', 'Indisponible dans votre région'],
    'requires-base-game': ['WARNING', 'Nécessite le jeu de base'],
    skipped: ['INFO', 'DRY_RUN actif, commande non passée'],
    failed: ['ERROR', 'Échec'],
};

const KEEP_ALIVE = 20 * 3_600_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createRunner({ cfg, store, log, onChange, fetchOffers = fetchFreeOffers, browser = epic }) {
    const status = { running: false, attention: null };
    let context = null;
    let stopping = false;
    let signedIn = false;

    async function notify(message) {
        if (!cfg.notifyUrl) return;
        const discord = cfg.notifyUrl.includes('discord.com/api/webhooks/');
        await fetch(cfg.notifyUrl, {
            method: 'POST',
            headers: { 'content-type': discord ? 'application/json' : 'text/plain; charset=utf-8' },
            body: discord ? JSON.stringify({ content: message }) : message,
            signal: AbortSignal.timeout(15_000),
        }).catch((error) => log('WARNING', `Notification non envoyée : ${error.message}`));
    }

    async function askHuman(message) {
        status.attention = message;
        onChange();
        log('WARNING', message);
        await notify(`Epic Games Claimer : ${message}`);
    }

    /** Returns false when it had to give up (unanswered captcha, repeated failures, shutdown). */
    async function claimList(page, offers, deps, { bulk = false } = {}) {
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
                result = { status: 'failed', detail: error.message.split('\n')[0] };
            }
            status.attention = null;
            onChange();

            const [level, text] = MESSAGES[result.status];
            log(level, `${text} : ${offer.title}${result.detail ? ` (${result.detail})` : ''}`);
            if (result.status !== 'skipped') {
                await store.record(offer, result.status, { countAttempt: !result.blocked });
            }
            if (result.status === 'claimed') {
                added.push(offer.title);
                if (!bulk) await notify(`Jeu récupéré : ${offer.title}\n${offer.url}`);
            }
            if (result.status === 'failed') {
                await fs.mkdir(cfg.screenshotDir, { recursive: true });
                await page.screenshot({ path: path.join(cfg.screenshotDir, `${offer.id}.png`) }).catch(() => {});
                if (!bulk) await notify(`Échec pour ${offer.title} : ${result.detail}\n${offer.url}`);
            }

            failuresInARow = result.status === 'failed' ? failuresInARow + 1 : 0;
            // Insisting after a refusal would only trigger more captchas.
            if (result.blocked || (bulk && failuresInARow >= 3)) {
                log('WARNING', 'Arrêt de la série, reprise au prochain passage.');
                goOn = false;
                break;
            }
            const ordered = result.status === 'claimed' || result.status === 'failed';
            if (bulk && ordered && index < offers.length - 1) await sleep(cfg.claimPause);
        }

        if (bulk && added.length) await notify(`${added.length} jeu(x) gratuit(s) ajouté(s) : ${added.join(', ')}`);
        return goOn;
    }

    /** mode: "scheduled" | "manual" | "login" | "catalog" */
    async function execute(mode) {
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

        context = await browser.openBrowser(cfg, await store.loadCookies());
        try {
            const page = context.pages()[0] ?? await context.newPage();
            const deps = { cfg, log, askHuman };
            await store.setUser(await browser.ensureLogin(page, deps));
            signedIn = true;
            await store.touch();
            status.attention = null;
            onChange();

            if (!await claimList(page, offers, deps) || !withCatalog) return;

            const batch = await browser.discoverCatalog(page, {
                cfg, limit: cfg.catalogBatch, priority: (id) => store.priority(id),
            });
            log('INFO', batch.length
                ? `Catalogue gratuit : ${batch.length} jeu(x) à ajouter pendant ce passage.`
                : 'Catalogue gratuit : tout est déjà dans la bibliothèque.');
            await claimList(page, batch, deps, { bulk: true });
        } finally {
            await saveSession();
            await context.close().catch(() => {});
            context = null;
        }
    }

    // Only a signed-in session is saved: a timed-out login must not overwrite a good one.
    async function saveSession() {
        if (!signedIn || !context) return;
        await context.cookies().then((cookies) => store.saveCookies(cookies)).catch(() => {});
        signedIn = false;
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
                    log('ERROR', error.message.split('\n')[0]);
                    await notify(`Epic Games Claimer : ${error.message.split('\n')[0]}`);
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
            if (!context) return;
            await saveSession();
            await context?.close().catch(() => {});
        },
        done: Promise.resolve(),
    };
}
