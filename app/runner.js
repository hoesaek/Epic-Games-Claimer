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

export function createRunner({ cfg, store, log, onChange, fetchOffers = fetchFreeOffers, browser = epic }) {
    const status = { running: false, attention: null };
    let context = null;
    let stopping = false;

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

    async function claimAll(page, offers, deps) {
        for (const offer of offers) {
            if (stopping) return;
            log('INFO', `Analyse : ${offer.title}`);
            let result;
            try {
                result = await browser.claimOffer(page, offer, deps);
            } catch (error) {
                if (stopping) return; // the browser was closed under our feet
                result = { status: 'failed', detail: error.message.split('\n')[0] };
            }
            status.attention = null;
            onChange();

            const [level, text] = MESSAGES[result.status];
            log(level, `${text} : ${offer.title}${result.detail ? ` (${result.detail})` : ''}`);
            if (result.status !== 'skipped') await store.record(offer, result.status);
            if (result.status === 'claimed') await notify(`Jeu récupéré : ${offer.title}\n${offer.url}`);
            if (result.status === 'failed') {
                await fs.mkdir(cfg.screenshotDir, { recursive: true });
                await page.screenshot({ path: path.join(cfg.screenshotDir, `${offer.id}.png`) }).catch(() => {});
                await notify(`Échec pour ${offer.title} : ${result.detail}\n${offer.url}`);
            }
            // Nobody answered the captcha: insisting would only trigger more of them.
            if (result.blocked) return;
        }
    }

    /** mode: "scheduled" | "manual" | "login" | "f2p" */
    async function execute(mode) {
        let offers = [];
        if (mode !== 'f2p') {
            offers = await fetchOffers(cfg.country);
            log('INFO', offers.length
                ? `Jeux gratuits actuels : ${offers.map((o) => o.title).join(', ')}`
                : 'Aucun jeu gratuit en ce moment.');
            // Unattended runs only start a browser when there is something new.
            if (mode === 'scheduled' && store.user && offers.every((o) => store.isDone(o.id))) {
                log('INFO', 'Rien de nouveau à récupérer.');
                return;
            }
        }

        context = await browser.openBrowser(cfg, await store.loadCookies());
        try {
            const page = context.pages()[0] ?? await context.newPage();
            const deps = { cfg, log, askHuman };
            await store.setUser(await browser.ensureLogin(page, deps));
            status.attention = null;
            onChange();
            if (mode === 'f2p') {
                offers = await browser.discoverFreeToPlay(page, cfg.f2pLimit, (id) => store.isDone(id));
                log('INFO', `${offers.length} jeux free-to-play à traiter (maximum ${cfg.f2pLimit} par lancement).`);
            }
            await claimAll(page, offers, deps);
        } finally {
            await context.cookies().then((cookies) => store.saveCookies(cookies)).catch(() => {});
            await context.close().catch(() => {});
            context = null;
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
            await context.cookies().then((cookies) => store.saveCookies(cookies)).catch(() => {});
            await context.close().catch(() => {});
        },
        done: Promise.resolve(),
    };
}
