// The brain: when to look for free games, when to claim them in the background, and how
// to bring the user in, as rarely as possible, when a store insists on a human.
//
// - A light check (no browser) runs every hour and right when the next Epic giveaway starts.
// - Claims run in an invisible browser. A captcha there never waits: the game is put aside
//   ("needs-you") and the user is told once, when they are at the computer, with a link that
//   opens the checkout in their own browser, or a window that claims everything at once.
// - The free catalogs (Epic, Steam) are claimed a few games at a time, and pause for the day
//   at the first captcha. With "ask me first" they are proposed instead of claimed.
// - The user can refuse a game (never claimed, never mentioned again) and take a free Steam game
//   out of the library; both can be undone, and nothing brings such a game back by itself.
import { DECLINED, FINAL, LIBRARY } from './store.js';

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
const PROPOSALS = 12; // catalog games offered to the user at a time, when they want to choose
const VERIFY_AFTER = [1, 3, 10].map((m) => m * MINUTE);

const dayKey = (date) => date.toLocaleDateString('sv-SE');
const games = (n) => (n > 1 ? `${n} jeux` : '1 jeu');

export function createEngine({
    cfg, settings, store, log, stores, openBrowser, isWindowClosed, notifier, showBanner = async () => {},
    loadCookies = async () => [], saveCookies = async () => {},
    onChange = () => {}, now = () => new Date(), random = Math.random, timers = globalThis,
}) {
    const status = { running: null, attention: null, needsLogin: {}, lastCheck: null, nextRelease: null, lastError: null };
    const presence = { idle: null, present: false, awaySince: now().getTime(), lastReport: 0 };
    const notes = [];
    const deferredClaims = [];
    const catalogClaims = [];
    let lastReminder = 0;
    const queue = []; // passes asked while another one runs
    let soonTimer = null;
    let unseenProposals = 0; // proposed while the user was away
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
    const started = (item) => !item.starts || new Date(item.starts) <= now();
    const find = (key) => {
        const [name, ...rest] = String(key).split(':');
        return byName(name) ? store.get(name, rest.join(':')) : null;
    };
    const age = (item) => now() - new Date(item.updated ?? 0);

    /** Offers (not catalog) worth an attempt in this pass. */
    function claimable(name, interactive) {
        if (!offersOn(name)) return [];
        return store.list((item) => item.store === name && item.kind !== 'catalog' && started(item) && live(item) && (
            (item.status === 'pending')
            || (item.status === 'needs-you' && (interactive || age(item) > RETRY_BLOCKED_AFTER))
            || (item.status === 'failed' && (interactive || age(item) > RETRY_FAILED_AFTER))
        )).sort((a, b) => String(a.ends ?? '9').localeCompare(String(b.ends ?? '9')) || String(a.seen).localeCompare(String(b.seen)));
    }
    const needsYou = () => store.list((item) => item.status === 'needs-you' && item.kind !== 'catalog' && live(item));
    const waiting = (name) => store.list((item) => item.kind === 'catalog' && item.status === 'waiting' && (!name || item.store === name));

    const proposed = (name) => store.list((item) => item.kind === 'catalog' && item.status === 'proposed' && (!name || item.store === name));
    /** Catalog games the user asked for, one by one: claimed at once, whatever the daily pace. */
    const chosen = (name) => store.list((item) => item.kind === 'catalog' && item.store === name && item.status === 'pending' && item.wanted);
    /** Catalog games to claim before looking for others: these, and what was left to choose if the user no longer wants to. */
    const wanted = (name) => [...chosen(name), ...(settings.get().catalogAsk ? [] : proposed(name))];
    /** Named giveaways that have not started yet. */
    const upcoming = () => store.list((item) => item.status === 'pending' && !started(item) && live(item))
        .sort((a, b) => a.starts.localeCompare(b.starts));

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
        if (chosen(name).length) return true;
        if (catalog.lastPass && now() - new Date(catalog.lastPass) < (catalog.complete ? 24 * HOUR : CATALOG_EVERY)) return false;
        if (settings.get().catalogAsk && proposed(name).length >= PROPOSALS) return false;
        return catalogBudget(name) > 0;
    }
    /** Whether a pass works on a store's catalog. Only Epic's needs a human at times, hence a window. */
    const catalogWork = (name, interactive) => (interactive
        ? waiting(name).length + wanted(name).length > 0 || (name === 'epic' && !settings.get().catalogAsk && catalogDue(name))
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

    function announceProposals() {
        unseenProposals = 0;
        const items = proposed();
        if (items.length) pushNote({ title: `${games(items.length)} gratuit${items.length > 1 ? 's' : ''} à choisir`, text: items.map((item) => item.title).join(', '), url: cfg.dashboardUrl });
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
            if (unseenProposals) announceProposals();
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
        if (DECLINED.has(store.get(st.name, item.id)?.status)) { // refused while it was being claimed
            if (!LIBRARY.has(result.status)) return;
            log('WARNING', `${item.title} : le refus est arrivé trop tard, le jeu est déjà dans votre bibliothèque.`);
        }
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
            if (DECLINED.has(store.get(st.name, item.id)?.status)) continue; // refused since the pass started
            status.running.current = item.title;
            onChange();
            await deps.say(`Ajout de ${item.title} : ne fermez pas cette fenêtre, elle se ferme toute seule.`);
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
        if (!interactive && chosen(st.name).length) { // only what the user asked for, nothing else with it
            await claimAll(st, chosen(st.name).slice(0, CATALOG_BATCH), page, deps, { catalog: true });
            return;
        }
        const ask = settings.get().catalogAsk;
        const limit = interactive ? Math.max(10, waiting(st.name).length) : Math.min(CATALOG_BATCH, catalogBudget(st.name));
        if (limit <= 0) return;
        const items = [...(interactive ? waiting(st.name) : []), ...wanted(st.name)].slice(0, limit);
        const room = ask ? (interactive ? 0 : PROPOSALS - proposed(st.name).length) : limit - items.length;
        const offered = [];
        if (room > 0) {
            status.running.current = `catalogue gratuit ${st.label}`;
            onChange();
            const found = await st.discoverCatalog(page, { cfg, limit: room, priority: (id) => store.priority(st.name, id) });
            for (const item of found.items) {
                if (items.some((other) => other.id === item.id)) continue;
                const saved = await store.upsert(item);
                if (DECLINED.has(saved.status)) continue; // refused while the list was being read
                if (!ask || saved.wanted) items.push(saved);
                else offered.push(await store.record(saved, 'proposed'));
            }
        }
        const nothing = !items.length && !offered.length;
        await store.setCatalog(st.name, { lastPass: now().toISOString(), complete: nothing && room > 0 && !proposed(st.name).length });
        if (offered.length) {
            log('INFO', `Catalogue gratuit ${st.label} : ${games(offered.length)} à choisir dans le tableau de bord.`);
            unseenProposals = offered.length;
            if (presence.present) announceProposals();
        } else if (nothing && room > 0) {
            log('INFO', `Catalogue gratuit ${st.label} : rien de nouveau.`);
        }
        await claimAll(st, items, page, deps, { catalog: true });
    }

    /** Takes games out of the library, one after the other: only the ones the user named. */
    async function removeAll(st, items, page, deps) {
        for (const item of items) {
            status.running.current = `retrait de ${item.title}`;
            onChange();
            let result;
            try {
                result = await st.remove(page, item, deps);
            } catch (error) {
                if (isWindowClosed(error)) throw error;
                result = { status: 'failed', detail: reason(error) };
            }
            if (result.status === 'removed') {
                await store.noteRemoval(st.name, item.id, null);
                await store.record(store.get(st.name, item.id), 'removed', { detail: result.detail });
                log('SUCCESS', `Retiré de votre bibliothèque ${st.label} : ${item.title}${result.detail ? ` (${result.detail})` : ''}`);
            } else if (result.status === 'skipped') {
                log('INFO', `Simulation : ${item.title} aurait été retiré.`);
            } else {
                await store.noteRemoval(st.name, item.id, result.detail ?? 'raison inconnue');
                log('ERROR', `${item.title} n’a pas été retiré : ${result.detail ?? 'raison inconnue'}`);
                if (result.login) return flagLogin(st);
            }
            onChange();
        }
    }

    /** What a pass has to do, per store. */
    function plan(mode, keys) {
        if (mode === 'verify' || mode === 'remove') {
            const items = keys.map(find).filter((item) => item && (mode === 'verify' ? !FINAL.has(item.status) : LIBRARY.has(item.status) && byName(item.store).removable?.(item)));
            return [...new Set(items.map((item) => item.store))].map((name) => ({ st: byName(name), items: items.filter((item) => item.store === name) }));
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
            if (mode === 'resolve') log('INFO', 'Rien à récupérer pour le moment.');
            return;
        }
        log('INFO', {
            resolve: 'Ouverture de la fenêtre de récupération.', verify: 'Vérification de la bibliothèque.', remove: 'Retrait de la bibliothèque.',
        }[mode] ?? 'Récupération en arrière-plan.');
        const context = await openBrowser({ headless: !interactive, cookies: await loadCookies() });
        const page = context.pages()[0] ?? await context.newPage();
        // In a window, a line at the top always says what is going on.
        const say = async (text) => { if (interactive) await showBanner(page, text); };
        const deps = {
            cfg, log, interactive, humanDone, say,
            askHuman: async (message) => { askHuman(message); await say(`${message} Ne fermez pas la fenêtre ensuite.`); },
        };
        let signedIn = false;
        let failure = null;
        async function work(st) {
            await say(`Ouverture de votre session ${st.label}, quelques secondes : ne fermez pas cette fenêtre.`);
            if (!await ensureLogin(st, page, deps)) return;
            signedIn = true;
            const stop = await claimAll(st, claimable(st.name, interactive), page, deps);
            if (!stop && catalogWork(st.name, interactive)) await catalogPass(st, page, deps);
        }
        try {
            for (const { st, items } of jobs) {
                if (mode === 'remove') {
                    await removeAll(st, items, page, deps);
                    signedIn = true;
                    continue;
                }
                if (mode === 'verify') {
                    for (const item of items) {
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

    /** Starts a pass unless one is running; what the user asked for meanwhile runs right after. */
    function start(mode = 'background', { keys = [] } = {}) {
        if (status.running) {
            if (mode === 'background' || (mode === 'resolve' && status.running.mode === 'resolve')) return false;
            const same = queue.find((next) => next.mode === mode);
            if (same) same.keys = [...new Set([...same.keys, ...keys])];
            else queue.push({ mode, keys: [...keys] });
            return false;
        }
        status.running = { mode, keys, current: null, since: now().toISOString() };
        onChange();
        done = pass(mode, { keys })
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
                const next = queue.shift();
                if (next) start(next.mode, next);
            });
        return true;
    }

    // ---- the user's choices ----------------------------------------------------------------

    /** A check in a moment, once for several clicks in a row. */
    function checkSoon() {
        if (soonTimer) timers.clearTimeout(soonTimer);
        soonTimer = timers.setTimeout(() => check('choice'), 20_000);
    }
    const known = (key) => find(key) ?? (() => { throw new Error('Jeu inconnu.'); })();
    const removing = (key) => [status.running, ...queue].some((p) => p?.mode === 'remove' && p.keys.includes(key))
        && LIBRARY.has(find(key)?.status);

    /** Never claim this game, never mention it again. */
    async function refuse(key) {
        const item = known(key);
        if (LIBRARY.has(item.status)) throw new Error('Ce jeu est déjà dans votre bibliothèque.');
        if (item.status === 'removed') return;
        await store.record(item, 'refused');
        for (let i = notes.length - 1; i >= 0; i--) if (notes[i].url === goLink(item)) notes.splice(i, 1);
        log('INFO', `Refusé : ${item.title}. Il ne sera plus proposé.`);
        onChange();
    }

    /** The user wants this game: refused or removed before, proposed, or given up. */
    async function want(key) {
        const item = known(key);
        if (LIBRARY.has(item.status)) throw new Error('Ce jeu est déjà dans votre bibliothèque.');
        if (!live(item)) throw new Error('L’offre est terminée : ce jeu ne peut plus être récupéré.');
        if (item.kind === 'catalog' ? !settings.get()[`${item.store}Catalog`] : !offersOn(item.store)) {
            throw new Error(`${byName(item.store).label} : activez d’abord ${item.kind === 'catalog' ? 'le catalogue gratuit' : 'les jeux offerts'} dans les paramètres.`);
        }
        await store.reset(item.store, item.id);
        log('INFO', `${item.title} sera ajouté dès que possible.`);
        checkSoon();
        onChange();
    }

    /** Takes a free game out of the library, for good: only on the user's explicit request. */
    function remove(key) {
        const item = known(key);
        if (!LIBRARY.has(item.status)) throw new Error('Ce jeu n’est pas dans votre bibliothèque.');
        if (!byName(item.store).removable?.(item)) throw new Error(`${byName(item.store).label} ne permet pas de retirer ce jeu ici.`);
        return start('remove', { keys: [key] });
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
                    const { offers, upcoming: announced = [], nextStart } = await st.discover(s);
                    for (const offer of [...offers, ...announced]) {
                        const before = store.get(st.name, offer.id);
                        // The same offer seen earlier under another address: a refusal still holds.
                        const twin = !before && offer.offerId && store.list((item) => item.store === st.name && item.kind === offer.kind && item.offerId === offer.offerId)[0];
                        const item = await store.upsert(offer);
                        if (twin && !FINAL.has(twin.status)) await store.record(twin, 'unavailable', { detail: 'adresse remplacée' });
                        if (twin && DECLINED.has(twin.status)) await store.record(item, twin.status);
                        else if (!before && !FINAL.has(item.status)) log('INFO', `${started(item) ? 'Nouveau jeu gratuit' : 'Bientôt gratuit'} sur ${st.label} : ${offer.title}`);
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
                const item = find(key);
                if (item && !FINAL.has(item.status)) start('verify', { keys: [key] }); // after the running pass, if any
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
        if (soonTimer) timers.clearTimeout(soonTimer);
    }

    return {
        status,
        presence,
        begin,
        stop,
        check,
        start,
        opened,
        refuse,
        want,
        remove,
        removing,
        waiting,
        proposed,
        upcoming,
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
