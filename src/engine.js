// The brain: when to look for free games, when to claim them in the background, and how
// to bring the user in, as rarely as possible, when a store insists on a human.
//
// - A light check (no browser) runs every hour and right when the next Epic giveaway starts.
// - Claims run in an invisible browser. A captcha there never waits: the game is put aside
//   ("needs-you") and the user is told once, when they are at the computer, with a link that
//   opens the checkout in their own browser, or a window that claims everything at once.
// - The free catalogs (Epic, Steam) are claimed a few games at a time, and pause for the day
//   at the first captcha.
import { FINAL } from './store.js';

/** An error as one readable line: no call log, no terminal colours. */
export const reason = (error) => String(error?.message ?? error).split('\n')[0].replace(/\x1b\[[0-9;]*m/g, '').trim();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const PRESENT_IDLE = 90; // seconds without input after which the user is "away"
const AWAY_BEFORE_REMINDER = 10 * MINUTE;
const REMINDER_EVERY = 4 * HOUR;
const RETRY_BLOCKED_AFTER = 6 * HOUR;
const RETRY_FAILED_AFTER = 3 * HOUR;
const CATALOG_EVERY = 3 * HOUR;
const CATALOG_BATCH = 5;
const VERIFY_AFTER = [1, 3, 10].map((m) => m * MINUTE);

const dayKey = (date) => date.toLocaleDateString('sv-SE');
const games = (n) => (n > 1 ? `${n} jeux` : '1 jeu');

export function createEngine({
    cfg, settings, store, log, stores, openBrowser, isWindowClosed, notifier,
    loadCookies = async () => [], saveCookies = async () => {},
    onChange = () => {}, now = () => new Date(), random = Math.random, timers = globalThis,
}) {
    const status = { running: null, attention: null, needsLogin: {}, lastCheck: null, nextRelease: null, lastError: null };
    const presence = { idle: null, present: false, awaySince: now().getTime(), lastReport: 0 };
    const notes = [];
    const deferredClaims = [];
    const catalogClaims = [];
    let lastReminder = 0;
    let queued = null;
    let checking = false;
    let done = Promise.resolve();
    const handles = [];

    const enabled = () => {
        const s = settings.get();
        return Object.values(stores).filter((st) => offersOn(st.name) || s[`${st.name}Catalog`]);
    };
    /** The setting for limited-time offers, per store. */
    const offersOn = (name) => settings.get()[name === 'epic' ? 'epicGiveaways' : name];
    const byName = (name) => stores[name];
    const live = (item) => !item.ends || new Date(item.ends) > now();
    const age = (item) => now() - new Date(item.updated ?? 0);

    /** Offers (not catalog) worth an attempt in this pass. */
    function claimable(name, interactive) {
        if (!offersOn(name)) return [];
        return store.list((item) => item.store === name && item.kind !== 'catalog' && live(item) && (
            (item.status === 'pending')
            || (item.status === 'needs-you' && (interactive || age(item) > RETRY_BLOCKED_AFTER))
            || (item.status === 'failed' && (interactive || age(item) > RETRY_FAILED_AFTER))
        )).sort((a, b) => String(a.ends ?? '9').localeCompare(String(b.ends ?? '9')) || String(a.seen).localeCompare(String(b.seen)));
    }
    const needsYou = () => store.list((item) => item.status === 'needs-you' && item.kind !== 'catalog' && live(item));
    const waiting = (name) => store.list((item) => item.kind === 'catalog' && item.status === 'waiting' && (!name || item.store === name));

    function catalogBudget(name) {
        const catalog = store.catalog(name);
        const used = catalog.day === dayKey(now()) ? catalog.count ?? 0 : 0;
        return settings.get().catalogPerDay - used;
    }
    function catalogDue(name) {
        const catalog = store.catalog(name);
        if (!settings.get()[`${name}Catalog`] || !stores[name]?.discoverCatalog) return false;
        // Epic is the main store. Nobody is asked to sign in to another one just for its catalog.
        if (name !== 'epic' && !store.account(name)) return false;
        if (catalog.pausedUntil && new Date(catalog.pausedUntil) > now()) return false;
        if (catalog.lastPass && now() - new Date(catalog.lastPass) < (catalog.complete ? 24 * HOUR : CATALOG_EVERY)) return false;
        return catalogBudget(name) > 0;
    }
    /** Whether a pass works on a store's catalog. Only Epic's needs a human at times, hence a window. */
    const catalogWork = (name, interactive) => (interactive
        ? waiting(name).length > 0 || (name === 'epic' && catalogDue(name))
        : catalogDue(name));

    // ---- notifications ----------------------------------------------------------------

    function pushNote(note) {
        if (!settings.get().windowsNotifications) return;
        notes.push({ id: `${Date.now()}-${notes.length}`, ...note });
        if (notes.length > 3) notes.shift();
        onChange();
    }
    const goLink = (item) => `${cfg.dashboardUrl}/go/${encodeURIComponent(`${item.store}:${item.id}`)}`;
    const directLink = (item) => byName(item.store)?.userLink?.(item) ?? item.url;

    /** What waits for the user, in the order it is offered to them. */
    function attention() {
        const logins = Object.keys(status.needsLogin).filter((name) => byName(name));
        const items = needsYou();
        const queue = waiting().length;
        return { logins, items, queue, count: logins.length + items.length + (queue ? 1 : 0) };
    }

    /** Tells the user what needs them: at once if they are here, else when they come back. */
    function remind({ force = false } = {}) {
        if (!presence.present) return;
        const a = attention();
        if (!a.count || (!force && now() - lastReminder < REMINDER_EVERY)) return;
        lastReminder = now().getTime();
        if (a.logins.length) {
            const st = byName(a.logins[0]);
            pushNote({ title: `Connexion ${st.label} requise`, text: 'Cliquez pour vous connecter. Vous n’aurez à le faire qu’une fois.', action: '/api/resolve' });
        } else if (a.items.length === 1) {
            const [item] = a.items;
            pushNote({ title: `${item.title} est gratuit`, text: `${byName(item.store).label} demande une vérification : cliquez pour l’ajouter en un clic.`, url: goLink(item) });
        } else if (a.items.length) {
            pushNote({ title: `${games(a.items.length)} gratuits à récupérer`, text: 'Une vérification est demandée : cliquez pour tout récupérer dans une seule fenêtre.', action: '/api/resolve' });
        } else if (a.queue) {
            pushNote({ title: 'Catalogue gratuit en pause', text: `${a.queue} jeux attendent une vérification : cliquez pour les récupérer dans une fenêtre.`, action: '/api/resolve' });
        }
    }

    function announceClaim(item) {
        if (item.kind === 'catalog') {
            catalogClaims.push(item.title); // one message for the whole pass
            return;
        }
        notifier.send({ type: 'claimed', title: `Ajouté : ${item.title}`, text: `${byName(item.store).label} : ajouté à votre bibliothèque.`, url: item.url }).catch(() => {});
        if (presence.present) pushNote({ title: 'Jeu ajouté à votre bibliothèque', text: item.title, url: item.url });
        else deferredClaims.push(item.title);
    }

    function flushCatalogClaims() {
        if (!catalogClaims.length) return;
        const titles = catalogClaims.splice(0);
        const title = `${games(titles.length)} du catalogue gratuit ajouté${titles.length > 1 ? 's' : ''}`;
        notifier.send({ type: 'claimed', title, text: titles.join(', ') }).catch(() => {});
        if (presence.present) pushNote({ title, text: titles.join(', ') });
        else deferredClaims.push(...titles);
    }

    function announceBlocked(item) {
        const st = byName(item.store);
        if (!item.remoteNotified) {
            notifier.send({ type: 'needs-you', title: `${item.title} est gratuit`, text: `${st.label} demande une vérification. Ouvrez ce lien pour l’ajouter.`, url: directLink(item) }).catch(() => {});
            item.remoteNotified = true; // `item` is the stored record
            store.save();
        }
        lastReminder = 0;
        remind();
    }

    function flagLogin(st, securityCheck) {
        const first = !status.needsLogin[st.name];
        status.needsLogin[st.name] = true;
        if (first) {
            log('WARNING', securityCheck
                ? `${st.label} affiche une vérification de sécurité : elle se fera dans une fenêtre.`
                : `Connexion ${st.label} requise : vous serez prévenu quand vous serez devant l’ordinateur.`);
            notifier.send({ type: 'login', title: `Connexion ${st.label} requise`, text: 'Ouvrez l’icône Epic Games Claimer sur votre PC et cliquez sur « Se connecter ».' }).catch(() => {});
            lastReminder = 0;
            remind();
        }
    }

    // ---- presence (reported by the notification area icon) -------------------------------

    function reportIdle(seconds) {
        const t = now().getTime();
        presence.idle = seconds;
        presence.lastReport = t;
        const present = seconds < PRESENT_IDLE;
        if (present && !presence.present) {
            const away = t - presence.awaySince;
            presence.present = true;
            if (deferredClaims.length) {
                const titles = deferredClaims.splice(0);
                pushNote({ title: `${games(titles.length)} ajouté${titles.length > 1 ? 's' : ''} pendant votre absence`, text: titles.join(', ') });
            }
            if (away >= AWAY_BEFORE_REMINDER) lastReminder = 0;
            remind();
        } else if (!present && presence.present) {
            presence.present = false;
            presence.awaySince = t - seconds * 1000;
        }
    }

    // ---- browser passes ------------------------------------------------------------------

    function askHuman(message) {
        status.attention = message;
        log('WARNING', message);
        pushNote({ title: 'Action requise', text: message });
        onChange();
    }
    function humanDone() {
        if (!status.attention) return;
        status.attention = null;
        onChange();
    }

    const pause = () => {
        const [min, max] = cfg.claimPause;
        return new Promise((resolve) => timers.setTimeout(resolve, min + random() * (max - min)));
    };

    async function ensureLogin(st, page, deps) {
        const user = await st.checkLogin(page, { ...deps, account: store.account(st.name) });
        if (user) {
            await store.setAccount(st.name, user);
            delete status.needsLogin[st.name];
            return true;
        }
        if (!deps.interactive) {
            flagLogin(st, user === undefined);
            return false;
        }
        const name = await st.waitForLogin(page, deps);
        humanDone();
        await store.setAccount(st.name, name);
        delete status.needsLogin[st.name];
        return true;
    }

    async function handle(st, item, result, deps) {
        switch (result.status) {
            case 'claimed':
                await store.record(item, 'claimed');
                log('SUCCESS', `Ajouté à votre bibliothèque ${st.label} : ${item.title}`);
                announceClaim(item);
                break;
            case 'owned':
                await store.record(item, 'owned');
                log('INFO', `Déjà dans la bibliothèque : ${item.title}`);
                break;
            case 'unavailable':
                await store.record(item, 'unavailable', { detail: result.detail });
                log('INFO', `Non disponible pour ce compte : ${item.title}${result.detail ? ` (${result.detail})` : ''}`);
                break;
            case 'skipped':
                log('INFO', `Simulation : ${item.title} aurait été récupéré.`);
                break;
            default:
                if (result.blocked && !deps.interactive) {
                    const saved = await store.record(item, item.kind === 'catalog' ? 'waiting' : 'needs-you', { detail: result.detail, countAttempt: false });
                    log('WARNING', `${st.label} demande une vérification pour ${item.title} : mis de côté.`);
                    if (item.kind !== 'catalog') announceBlocked(saved);
                } else {
                    await store.record(item, 'failed', { detail: result.detail, countAttempt: !result.blocked });
                    log('ERROR', `Échec : ${item.title} (${result.detail ?? 'raison inconnue'})`);
                }
        }
        onChange();
    }

    /** Claims items one after the other. Returns true when the series must stop. */
    async function claimAll(st, items, page, deps, { catalog = false } = {}) {
        let failures = 0;
        let renewed = false;
        for (let index = 0; index < items.length; index++) {
            const item = items[index];
            if (index > 0) await pause();
            status.running.current = item.title;
            onChange();
            log('INFO', `${st.label} : ${item.title}`);
            let result;
            try {
                result = await st.claim(page, item, deps);
            } catch (error) {
                if (isWindowClosed(error)) throw error;
                result = { status: 'failed', detail: reason(error) };
            }
            if (result.login) {
                // The session ended during the pass: not the game's fault. Renew it once, else ask.
                const user = !renewed && await st.checkLogin(page, { ...deps, account: store.account(st.name), renew: true }).catch(() => null);
                renewed = true;
                if (user) {
                    log('INFO', `Session ${st.label} renouvelée.`);
                    index--; // the same game again, signed in this time
                    continue;
                }
                flagLogin(st);
                return true;
            }
            await handle(st, item, result, deps);
            if (catalog && result.status === 'claimed') { // the daily pace counts games added
                const catalogState = store.catalog(st.name);
                const today = dayKey(now());
                await store.setCatalog(st.name, { day: today, count: (catalogState.day === today ? catalogState.count ?? 0 : 0) + 1 });
            }
            if (result.blocked && !deps.interactive) {
                if (catalog) {
                    const tomorrow = new Date(now());
                    tomorrow.setHours(24, 0, 0, 0);
                    await store.setCatalog(st.name, { pausedUntil: tomorrow.toISOString() });
                    log('INFO', `Catalogue gratuit ${st.label} en pause jusqu’à demain (vérification demandée).`);
                }
                return true;
            }
            failures = result.status === 'failed' ? failures + 1 : 0;
            if (failures >= 3) {
                log('WARNING', `${st.label} : trois échecs de suite, reprise au prochain passage.`);
                return true;
            }
        }
        return false;
    }

    async function catalogPass(st, page, deps) {
        const interactive = deps.interactive;
        const limit = interactive ? Math.max(10, waiting(st.name).length) : Math.min(CATALOG_BATCH, catalogBudget(st.name));
        if (limit <= 0) return;
        const items = interactive ? waiting(st.name).slice(0, limit) : [];
        if (items.length < limit) {
            status.running.current = `catalogue gratuit ${st.label}`;
            onChange();
            const found = await st.discoverCatalog(page, { cfg, limit: limit - items.length, priority: (id) => store.priority(st.name, id) });
            for (const item of found.items) if (!items.some((other) => other.id === item.id)) items.push(item);
        }
        await store.setCatalog(st.name, { lastPass: now().toISOString(), complete: items.length === 0 });
        if (!items.length) {
            log('INFO', `Catalogue gratuit ${st.label} : tout est déjà dans votre bibliothèque.`);
            return;
        }
        const saved = [];
        for (const item of items) saved.push(await store.upsert(item));
        await claimAll(st, saved, page, deps, { catalog: true });
    }

    /** What a pass has to do, per store. */
    function plan(mode, keys) {
        if (mode === 'verify') {
            return [...new Set(keys.map((key) => key.split(':')[0]))].filter(byName).map((name) => ({ st: byName(name) }));
        }
        return enabled().filter((st) => {
            const work = claimable(st.name, mode !== 'background').length > 0
                || catalogWork(st.name, mode !== 'background');
            if (mode === 'background') return work;
            return work || status.needsLogin[st.name] || !store.account(st.name) && st.name === 'epic';
        }).map((st) => ({ st }));
    }

    async function pass(mode, { keys = [] } = {}) {
        const interactive = mode === 'resolve';
        const jobs = plan(mode, keys);
        if (!jobs.length) {
            if (mode !== 'background') log('INFO', 'Rien à récupérer pour le moment.');
            return;
        }
        log('INFO', interactive ? 'Ouverture de la fenêtre de récupération.' : mode === 'verify' ? 'Vérification de la bibliothèque.' : 'Récupération en arrière-plan.');
        const context = await openBrowser({ headless: !interactive, cookies: await loadCookies() });
        const page = context.pages()[0] ?? await context.newPage();
        const deps = { cfg, log, interactive, askHuman, humanDone };
        let signedIn = false;
        let failure = null;
        async function work(st) {
            if (!await ensureLogin(st, page, deps)) return;
            signedIn = true;
            const stop = await claimAll(st, claimable(st.name, interactive), page, deps);
            if (!stop && catalogWork(st.name, interactive)) await catalogPass(st, page, deps);
        }
        try {
            for (const { st } of jobs) {
                if (mode === 'verify') {
                    for (const key of keys.filter((k) => k.startsWith(`${st.name}:`))) {
                        const item = store.get(st.name, key.slice(st.name.length + 1));
                        if (!item || FINAL.has(item.status)) continue;
                        if (await st.isOwned(page, item, deps).catch(() => false)) {
                            await handle(st, item, { status: 'claimed' }, deps);
                        }
                    }
                    signedIn = true;
                    continue;
                }
                try {
                    await work(st);
                } catch (error) { // one store in trouble never keeps the others from being claimed
                    if (isWindowClosed(error)) throw error;
                    failure = `${st.label} : ${reason(error)}`;
                    log('ERROR', `Récupération interrompue : ${failure}`);
                }
            }
            status.lastError = failure;
        } catch (error) {
            if (!isWindowClosed(error)) throw error;
            log('WARNING', 'Fenêtre fermée : récupération interrompue.');
        } finally {
            if (signedIn) await saveCookies(await context.cookies().catch(() => [])).catch(() => {});
            await context.close().catch(() => {});
        }
    }

    /** Starts a pass unless one is running; window passes asked meanwhile run right after. */
    function start(mode = 'background', options = {}) {
        if (status.running) {
            if (mode !== 'background' && mode !== status.running.mode) queued = { mode, options };
            return false;
        }
        status.running = { mode, current: null, since: now().toISOString() };
        onChange();
        done = pass(mode, options)
            .catch((error) => {
                status.lastError = reason(error);
                log('ERROR', `Récupération interrompue : ${reason(error)}`);
            })
            .finally(() => {
                flushCatalogClaims();
                status.running = null;
                status.attention = null;
                onChange();
                remind();
                if (queued) {
                    const next = queued;
                    queued = null;
                    start(next.mode, next.options);
                }
            });
        return true;
    }

    // ---- light checks and timers ---------------------------------------------------------

    let releaseTimer = null;
    function scheduleRelease(date) {
        if (releaseTimer) timers.clearTimeout(releaseTimer);
        releaseTimer = null;
        status.nextRelease = date ? date.toISOString() : null;
        if (!date) return;
        const delay = date - now() + 90_000;
        if (delay > 0 && delay < 24 * HOUR) releaseTimer = timers.setTimeout(() => check('release'), delay);
    }

    async function check(origin = 'scheduled') {
        if (checking) return;
        checking = true;
        try {
            const s = settings.get();
            let next = null;
            for (const st of enabled()) {
                if (!offersOn(st.name)) continue;
                try {
                    const { offers, nextStart } = await st.discover(s);
                    for (const offer of offers) {
                        const known = store.get(st.name, offer.id);
                        const item = await store.upsert(offer);
                        if (!known && !FINAL.has(item.status)) log('INFO', `Nouveau jeu gratuit sur ${st.label} : ${offer.title}`);
                    }
                    if (nextStart && (!next || nextStart < next)) next = nextStart;
                } catch (error) {
                    log('WARNING', `${st.label} : ${reason(error)}`);
                }
            }
            status.lastCheck = now().toISOString();
            if (settings.get().epicGiveaways) scheduleRelease(next);
            if (plan('background').length) start('background');
            else if (origin === 'manual') log('INFO', 'Aucun nouveau jeu gratuit pour le moment.');
        } finally {
            checking = false;
            onChange();
        }
    }

    /** The user opened the one-click link: check a few times whether the game arrived. */
    function opened(key) {
        for (const delay of VERIFY_AFTER) {
            handles.push(timers.setTimeout(() => {
                const [name, ...rest] = key.split(':');
                const item = store.get(name, rest.join(':'));
                if (item && !FINAL.has(item.status) && !start('verify', { keys: [key] })) {
                    handles.push(timers.setTimeout(() => start('verify', { keys: [key] }), 2 * MINUTE));
                }
            }, delay));
        }
    }

    function begin() {
        handles.push(timers.setTimeout(async () => {
            await check('startup');
            // First launch: nobody is signed in yet, the user is here, open the window.
            if (!store.account('epic') && enabled().some((st) => st.name === 'epic')) {
                await done;
                start('resolve');
            }
        }, 3000));
        // Hourly, and after the computer wakes up from sleep.
        handles.push(timers.setInterval(() => {
            const last = status.lastCheck ? new Date(status.lastCheck) : new Date(0);
            if (now() - last >= HOUR - MINUTE) check('scheduled');
        }, MINUTE));
    }

    function stop() {
        for (const handle of handles) {
            timers.clearTimeout(handle);
            timers.clearInterval(handle);
        }
        if (releaseTimer) timers.clearTimeout(releaseTimer);
    }

    return {
        status,
        presence,
        begin,
        stop,
        check,
        start,
        opened,
        reportIdle,
        attention,
        remind,
        directLink,
        goLink,
        note: pushNote,
        takeNote: () => notes.shift() ?? null,
        get done() { return done; },
    };
}
