// The engine with fake stores and browser: what runs where (invisible or in a window), and
// what the user is told, and when.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createEngine, reason } from '../src/engine.js';
import { openSettings } from '../src/settings.js';
import { openStore } from '../src/store.js';

const BLOCKED = { status: 'failed', detail: 'captcha demandé', blocked: true };

async function setup(settingsChanges = {}) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'egc-engine-'));
    const store = await openStore(dir);
    const settings = await openSettings(dir);
    await settings.update({ epicCatalog: false, steamCatalog: false, ...settingsChanges });
    const calls = { opened: [], claims: [], remote: [], logins: [], removed: [] };
    const state = {
        epic: { user: 'Testeur', offers: [], catalog: [], results: {}, owned: new Set(), nextStart: null },
        steam: { user: null, offers: [], catalog: [], results: {}, owned: new Set() },
    };
    const later = [];
    const logs = [];
    const fakeOffer = (name, offer) => {
        const { id, ...rest } = typeof offer === 'string' ? { id: offer } : offer;
        return { store: name, id, title: id, kind: name === 'epic' ? 'giveaway' : 'promo', url: `https://${name}/${id}`, ...rest };
    };
    const fake = (name, label) => ({
        name,
        label,
        discover: async () => (state[name].down ? Promise.reject(new Error(`${label} ne répond pas\ndétail`)) : {
            offers: state[name].offers.map((offer) => fakeOffer(name, offer)),
            upcoming: (state[name].upcoming ?? []).map((offer) => fakeOffer(name, offer)),
            nextStart: state[name].nextStart,
        }),
        checkLogin: async () => (typeof state[name].user === 'function' ? state[name].user() : state[name].user),
        waitForLogin: async (page, deps) => {
            calls.logins.push(name);
            await deps.askHuman(`Connectez-vous à ${label}`);
            state[name].user = 'Nouveau';
            return 'Nouveau';
        },
        claim: async (page, item, deps) => {
            calls.claims.push(`${item.id}:${deps.interactive ? 'fenêtre' : 'invisible'}`);
            const result = state[name].results[item.id];
            return (typeof result === 'function' ? result() : result) ?? { status: 'claimed' };
        },
        isOwned: async (page, item) => state[name].owned.has(item.id),
        ...(name === 'steam' ? {
            removable: (item) => item.kind === 'catalog',
            remove: async (page, item) => {
                calls.removed.push(item.id);
                return state.steam.removals?.[item.id] ?? { status: 'removed' };
            },
        } : {}),
        userLink: (item) => `https://checkout.${name}/${item.id}`,
        discoverCatalog: async (page, { limit, priority }) => {
            if (state[name].catalogDown) throw new Error(`catalogue ${label} illisible`);
            return {
                items: state[name].catalog.filter((id) => priority(id) !== null).slice(0, limit)
                    .map((id) => ({ store: name, id, title: id, kind: 'catalog', url: `https://${name}/${id}` })),
                seen: state[name].catalog.length,
            };
        },
    });
    const engine = createEngine({
        cfg: { dashboardUrl: 'http://127.0.0.1:8080', claimPause: [0, 0] },
        settings,
        store,
        log: (level, message) => logs.push(message),
        stores: { epic: fake('epic', 'Epic Games'), steam: fake('steam', 'Steam') },
        openBrowser: async ({ headless }) => {
            calls.opened.push(headless ? 'invisible' : 'fenêtre');
            return { pages: () => [{}], cookies: async () => [], close: async () => {} };
        },
        isWindowClosed: () => false,
        notifier: { send: async (event) => { calls.remote.push(event); return []; } },
        // Long delays (link verification, release) are kept to be fired by hand.
        timers: {
            setTimeout: (fn, ms) => (ms > 1000 ? later.push({ fn, ms }) : setTimeout(fn, ms)),
            clearTimeout: () => {},
            setInterval: () => 0,
            clearInterval: () => {},
        },
    });
    const check = async () => { await engine.check(); await engine.done; };
    const run = async (mode, options) => { engine.start(mode, options); await engine.done; };
    const notes = () => { const all = []; for (let n = engine.takeNote(); n; n = engine.takeNote()) all.push(n); return all; };
    return { engine, store, settings, calls, state, later, logs, check, run, notes };
}

test('a new giveaway is claimed invisibly; the user hears of it when back at the PC', async () => {
    const { engine, calls, state, check, notes, store } = await setup();
    state.epic.offers = ['jeu-offert'];
    await check();
    assert.deepEqual(calls.opened, ['invisible']);
    assert.deepEqual(calls.claims, ['jeu-offert:invisible']);
    assert.equal(store.get('epic', 'jeu-offert').status, 'claimed');
    assert.equal(calls.remote[0].title, 'Ajouté : jeu-offert');
    assert.deepEqual(notes(), [], 'away: no Windows notification yet');

    engine.reportIdle(3);
    assert.deepEqual(notes().map((n) => n.title), ['1 jeu ajouté pendant votre absence']);

    await check();
    assert.equal(calls.opened.length, 1, 'nothing new: no browser');
});

test('a captcha never waits: the game is put aside, the phone gets the checkout link at once', async () => {
    const { engine, calls, state, check, notes, store } = await setup();
    state.epic.offers = ['captcha'];
    state.epic.results.captcha = BLOCKED;
    await check();
    assert.equal(store.get('epic', 'captcha').status, 'needs-you');
    assert.equal(store.get('epic', 'captcha').attempts, 0, 'not counted against the game');
    assert.deepEqual(calls.remote.map((e) => [e.type, e.url]), [['needs-you', 'https://checkout.epic/captcha']]);
    assert.deepEqual(notes(), []);

    engine.reportIdle(5); // the user sits down
    const [note] = notes();
    assert.equal(note.title, 'captcha est gratuit');
    assert.equal(note.url, 'http://127.0.0.1:8080/go/epic%3Acaptcha', 'one click: checkout in their own browser');

    engine.reportIdle(500);
    engine.reportIdle(2);
    assert.deepEqual(notes(), [], 'not repeated every time they come back');
    await check();
    assert.equal(calls.remote.length, 1, 'the phone is told once');
    assert.deepEqual(calls.claims, ['captcha:invisible'], 'not retried right away');
});

test('several games waiting: one window gets them all', async () => {
    const { engine, calls, state, check, notes, run, store } = await setup();
    state.epic.offers = ['a', 'b'];
    state.epic.results.a = BLOCKED;
    engine.reportIdle(0);
    await check();
    assert.deepEqual(calls.claims, ['a:invisible'], 'the series stops at the first captcha');
    assert.equal(notes().at(-1).title, 'a est gratuit');
    // b is still pending; the next pass would try it. Make it need the user too:
    state.epic.results.b = BLOCKED;
    await run('background');
    engine.remind({ force: true });
    const note = notes().at(-1);
    assert.deepEqual([note.title, note.action], ['2 jeux gratuits à récupérer', '/api/resolve']);

    state.epic.results = {};
    await run('resolve');
    assert.equal(calls.opened.at(-1), 'fenêtre');
    assert.deepEqual(calls.claims.slice(-2), ['a:fenêtre', 'b:fenêtre']);
    assert.deepEqual(['a', 'b'].map((id) => store.get('epic', id).status), ['claimed', 'claimed']);
    assert.equal(engine.attention().count, 0);
});

test('the one-click link: the library is checked a few minutes later', async () => {
    const { engine, state, check, later, store } = await setup();
    state.epic.offers = ['lien'];
    state.epic.results.lien = BLOCKED;
    await check();
    engine.opened('epic:lien');
    assert.deepEqual(later.map((t) => t.ms), [60_000, 180_000, 600_000]);
    state.epic.owned.add('lien'); // the user clicked "Place Order"
    later[0].fn();
    await engine.done;
    assert.equal(store.get('epic', 'lien').status, 'claimed');
});

test('signed out: told when at the PC, then one window to sign in and claim', async () => {
    const { engine, calls, state, check, notes, run, store } = await setup();
    state.epic.user = null;
    state.epic.offers = ['jeu'];
    await check();
    assert.deepEqual(calls.claims, []);
    assert.equal(calls.remote[0].type, 'login');
    engine.reportIdle(1);
    const [note] = notes();
    assert.deepEqual([note.title, note.action], ['Connexion Epic Games requise', '/api/resolve']);

    await run('resolve');
    assert.deepEqual(calls.logins, ['epic']);
    assert.deepEqual(calls.claims, ['jeu:fenêtre']);
    assert.equal(store.account('epic'), 'Nouveau');
    assert.equal(engine.attention().count, 0);
});

test('Epic does not answer: said in the log, and Steam is checked all the same', async () => {
    const { calls, state, check, store, logs } = await setup();
    state.epic.down = true;
    state.steam.user = 'Testeur';
    state.steam.offers = ['s1'];
    await check();
    assert.ok(logs.includes('Epic Games : Epic Games ne répond pas'), logs.join(' | '));
    assert.deepEqual(calls.claims, ['s1:invisible']);
    assert.equal(store.get('steam', 's1').status, 'claimed');
});

test('Steam: offers seen before signing in are claimed once signed in', async () => {
    const { calls, state, check, run, store } = await setup();
    state.steam.offers = ['204450'];
    await check();
    assert.equal(store.get('steam', '204450').status, 'pending');
    await run('resolve');
    assert.deepEqual(calls.logins, ['steam']);
    assert.equal(store.get('steam', '204450').status, 'claimed');
});

test('catalog: a few games per day, paused until tomorrow at the first captcha', async () => {
    const { calls, state, check, run, store } = await setup({ epicCatalog: true, catalogPerDay: 3 });
    state.epic.catalog = ['c1', 'c2', 'c3', 'c4', 'c5'];
    await check();
    assert.deepEqual(calls.claims, ['c1:invisible', 'c2:invisible', 'c3:invisible']);
    assert.deepEqual(calls.remote.map((e) => [e.title, e.text]), [['3 jeux du catalogue gratuit ajoutés', 'c1, c2, c3']], 'one message per pass');
    await store.setCatalog('epic', { lastPass: '2000-01-01T00:00:00Z' });
    await check();
    assert.equal(calls.claims.length, 3, 'daily budget used');

    await store.setCatalog('epic', { day: '2000-01-01', lastPass: '2000-01-01T00:00:00Z' }); // a new day
    state.epic.results.c5 = BLOCKED;
    await check();
    assert.deepEqual(calls.claims.slice(3), ['c4:invisible', 'c5:invisible']);
    assert.equal(store.get('epic', 'c5').status, 'waiting');
    assert.ok(new Date(store.catalog('epic').pausedUntil) > new Date());

    state.epic.results = {};
    await run('resolve');
    assert.deepEqual(calls.claims.slice(5), ['c5:fenêtre']);
    assert.equal(store.get('epic', 'c5').status, 'claimed');
});

test('three failures in a row end the series; the release time is scheduled', async () => {
    const { calls, state, check, later, store } = await setup();
    state.epic.offers = ['f1', 'f2', 'f3', 'f4'];
    for (const id of state.epic.offers) state.epic.results[id] = { status: 'failed', detail: 'refus' };
    state.epic.nextStart = new Date(Date.now() + 3_600_000);
    await check();
    assert.deepEqual(calls.claims, ['f1:invisible', 'f2:invisible', 'f3:invisible']);
    assert.equal(store.get('epic', 'f1').attempts, 1);
    assert.ok(later.some((t) => t.ms > 3_600_000 && t.ms < 3_700_000), 'a check right after the release');
});

test('a session that ends during a pass is renewed once; it is never the game\'s fault', async () => {
    const { engine, calls, state, check, store } = await setup();
    state.epic.offers = ['e1', 'e2', 'e3'];
    let first = true;
    state.epic.results.e1 = () => (first ? ((first = false), { status: 'failed', detail: 'la session Epic a expiré', login: true }) : undefined);
    await check();
    assert.deepEqual(calls.claims, ['e1:invisible', 'e1:invisible', 'e2:invisible', 'e3:invisible'], 'renewed: the same game again, then the others');
    assert.equal(store.get('epic', 'e1').status, 'claimed');
    assert.equal(store.get('epic', 'e1').attempts ?? 0, 0, 'no failure counted');
    assert.equal(engine.status.needsLogin.epic, undefined);

    // Renewal impossible (password asked): the pass stops and the user is asked, once.
    const other = await setup();
    let calls2 = 0;
    other.state.epic.user = () => (++calls2 === 1 ? 'Testeur' : null);
    other.state.epic.offers = ['g1', 'g2'];
    other.state.epic.results.g1 = { status: 'failed', detail: 'la session Epic a expiré', login: true };
    await other.check();
    assert.deepEqual(other.calls.claims, ['g1:invisible']);
    assert.equal(other.store.get('epic', 'g1').attempts ?? 0, 0);
    assert.equal(other.engine.status.needsLogin.epic, true);
    assert.deepEqual(other.calls.remote.map((e) => e.title), ['Connexion Epic Games requise']);
});

test('steam catalog: its own pace, in the background only, and no sign-in asked just for it', async () => {
    const { calls, state, check, run, store, engine } = await setup({ epicCatalog: true, steamCatalog: true, catalogPerDay: 2 });
    state.epic.catalog = ['e1', 'e2', 'e3'];
    state.steam.catalog = ['s1', 's2', 's3'];
    await check();
    assert.deepEqual(calls.claims, ['e1:invisible', 'e2:invisible'], 'never signed in to Steam: left alone');
    assert.equal(engine.status.needsLogin.steam, undefined);

    state.steam.user = 'Joueur';
    await store.setAccount('steam', 'Joueur');
    await run('resolve');
    assert.equal(calls.claims.length, 2, 'the window is for what needs a human');
    await check();
    assert.deepEqual(calls.claims.slice(2), ['s1:invisible', 's2:invisible'], 'the games added from Epic do not count');
    assert.deepEqual([store.catalog('epic').count, store.catalog('steam').count], [2, 2]);
    await store.setCatalog('steam', { lastPass: '2000-01-01T00:00:00Z' });
    await check();
    assert.equal(calls.claims.length, 4, 'daily pace reached');
});

test('a store in trouble does not keep the other one from being claimed', async () => {
    const { calls, state, check, engine, logs } = await setup({ epicCatalog: true });
    state.epic.catalogDown = true;
    state.steam.user = 'Joueur';
    state.steam.offers = ['promo'];
    await check();
    assert.deepEqual(calls.claims, ['promo:invisible']);
    assert.equal(engine.status.lastError, 'Epic Games : catalogue Epic Games illisible');
    assert.ok(logs.includes('Récupération interrompue : Epic Games : catalogue Epic Games illisible'));
});

test('steam promotions turned off: the ones already found are left alone, the catalog goes on', async () => {
    const { calls, state, check, settings, store } = await setup();
    state.steam.offers = ['promo'];
    state.steam.catalog = ['s1'];
    await check(); // signed out: the promotion stays to be claimed
    assert.equal(store.get('steam', 'promo').status, 'pending');
    await settings.update({ steam: false, steamCatalog: true });
    state.steam.user = 'Joueur';
    await store.setAccount('steam', 'Joueur');
    await check();
    assert.deepEqual(calls.claims, ['s1:invisible']);
});

test('catalog: only games added count toward the daily pace', async () => {
    const { calls, state, check, store } = await setup({ epicCatalog: true, catalogPerDay: 2 });
    state.epic.catalog = ['c1', 'c2', 'c3'];
    state.epic.results.c1 = { status: 'failed', detail: 'refus' };
    await check();
    assert.deepEqual(calls.claims, ['c1:invisible', 'c2:invisible']);
    assert.equal(store.catalog('epic').count, 1);
});

const steamCatalog = async (catalog, more = {}) => {
    const all = await setup({ epicGiveaways: false, steamCatalog: true, ...more });
    all.state.steam.user = 'Joueur';
    all.state.steam.catalog = catalog;
    await all.store.setAccount('steam', 'Joueur');
    all.again = async () => { await all.store.setCatalog('steam', { lastPass: null, complete: false }); await all.check(); };
    return all;
};

test('a removed game never comes back by itself, only when the user asks', async () => {
    const { engine, store, calls, check, again, logs } = await steamCatalog(['un', 'deux']);
    await check();
    assert.deepEqual(calls.claims, ['un:invisible', 'deux:invisible']);

    assert.equal(engine.remove('steam:un'), true);
    assert.equal(engine.removing('steam:un'), true);
    await engine.done;
    assert.deepEqual(calls.removed, ['un'], 'only the game that was named');
    assert.equal(store.get('steam', 'un').status, 'removed');
    assert.equal(engine.removing('steam:un'), false);
    assert.ok(logs.some((line) => line.startsWith('Retiré de votre bibliothèque Steam : un')));

    await again();
    assert.equal(calls.claims.length, 2, 'the catalog leaves it alone');

    await engine.want('steam:un');
    await check();
    assert.equal(calls.claims.at(-1), 'un:invisible');
    assert.equal(store.get('steam', 'un').status, 'claimed');
});

test('a removal that fails changes nothing, says why, and is only offered where the store allows it', async () => {
    const { engine, store, state, calls, check } = await steamCatalog(['un'], { epicGiveaways: true });
    state.epic.offers = ['offert'];
    state.steam.offers = ['promo'];
    state.steam.removals = { un: { status: 'failed', detail: 'Steam n’a pas confirmé' } };
    await check();
    engine.remove('steam:un');
    await engine.done;
    assert.equal(store.get('steam', 'un').status, 'claimed');
    assert.equal(store.get('steam', 'un').removal, 'Steam n’a pas confirmé');
    assert.throws(() => engine.remove('epic:offert'), /Epic Games ne permet pas/);
    assert.throws(() => engine.remove('steam:promo'), /Steam ne permet pas/);
    assert.throws(() => engine.remove('steam:inconnu'), /inconnu/);
    await assert.rejects(engine.refuse('epic:offert'), /déjà dans votre bibliothèque/);
    assert.deepEqual(calls.removed, ['un']);

    state.steam.removals = { un: { status: 'failed', detail: 'non connecté à Steam', login: true } };
    engine.remove('steam:un');
    await engine.done;
    assert.equal(engine.status.needsLogin.steam, true);
});

test('choices made while a pass runs: a refused game is skipped, removals wait their turn and none is lost', async () => {
    const { engine, store, state, calls, check, again, logs } = await steamCatalog(['a', 'b']);
    await check();
    state.steam.catalog = ['a', 'b', 'c', 'd', 'e'];
    state.steam.results = {
        c: () => {
            engine.refuse('steam:c'); // too late: this one is being added
            engine.refuse('steam:d');
            assert.equal(engine.remove('steam:a'), false);
            engine.start('verify', { keys: ['steam:e'] });
            assert.equal(engine.remove('steam:b'), false);
            assert.equal(engine.removing('steam:b'), true);
            return { status: 'claimed' };
        },
    };
    await again();
    while (engine.status.running) await engine.done;
    assert.deepEqual(calls.claims.slice(2), ['c:invisible', 'e:invisible']);
    assert.equal(store.get('steam', 'c').status, 'claimed', 'the truth, not the wish');
    assert.ok(logs.some((line) => line.startsWith('c : le refus est arrivé trop tard')));
    assert.equal(store.get('steam', 'd').status, 'refused');
    assert.deepEqual(calls.removed, ['a', 'b']);
});

test('a refused game is never claimed nor mentioned again; undoing it works while the offer lasts', async () => {
    const { engine, store, state, calls, check, run, notes } = await setup();
    engine.reportIdle(3);
    state.epic.offers = ['bof'];
    state.epic.results = { bof: BLOCKED };
    await check();
    assert.equal(engine.attention().count, 1);
    assert.equal(engine.takeNote().title, 'bof est gratuit');
    await engine.refuse('epic:bof');
    assert.equal(engine.attention().count, 0);
    assert.deepEqual(notes(), []);
    await run('resolve');
    await check();
    assert.equal(calls.claims.length, 1);

    state.epic.results = {};
    await engine.want('epic:bof');
    await check();
    assert.equal(store.get('epic', 'bof').status, 'claimed');

    await store.upsert({ store: 'epic', id: 'fini', title: 'fini', kind: 'giveaway', url: 'https://epic/fini', ends: '2020-01-01T00:00:00.000Z' });
    await engine.refuse('epic:fini');
    await assert.rejects(engine.want('epic:fini'), /terminée/);
});

test('an announced giveaway waits for its start, and can be refused beforehand', async () => {
    const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
    const { engine, store, state, calls, check, logs } = await setup();
    const [oui, non] = ['oui', 'non'].map((id) => ({ id, offerId: `offre-${id}`, starts: day(1), ends: day(8) }));
    state.epic.upcoming = [oui, non];
    await check();
    assert.deepEqual(calls.claims, []);
    assert.deepEqual(engine.upcoming().map((item) => item.id).sort(), ['non', 'oui']);
    assert.ok(logs.includes('Bientôt gratuit sur Epic Games : oui'));
    await engine.refuse('epic:non');

    // Out now, both under a new address.
    state.epic.upcoming = [];
    state.epic.offers = [oui, non].map((offer) => ({ ...offer, id: `${offer.id}-2`, starts: day(-1) }));
    await check();
    assert.deepEqual(calls.claims, ['oui-2:invisible']);
    assert.equal(store.get('epic', 'non-2').status, 'refused');
    assert.deepEqual(engine.upcoming(), []);
});

test('ask me first: catalog games are proposed, only the chosen ones are added', async () => {
    const { engine, store, calls, check, again, notes, settings } = await steamCatalog(['a', 'b', 'c'], { catalogAsk: true });
    await check();
    assert.deepEqual(calls.claims, []);
    assert.deepEqual(engine.proposed().map((item) => item.id).sort(), ['a', 'b', 'c']);
    engine.reportIdle(3);
    assert.deepEqual(notes().map((n) => n.title), ['3 jeux gratuits à choisir']);

    await engine.want('steam:a');
    await engine.refuse('steam:b');
    await check();
    assert.deepEqual(calls.claims, ['a:invisible']);
    await again();
    assert.deepEqual(calls.claims, ['a:invisible'], 'c still waits for an answer');

    await settings.update({ catalogAsk: false });
    await again();
    assert.deepEqual(calls.claims, ['a:invisible', 'c:invisible'], 'automatic again, except what was refused');
    assert.equal(store.get('steam', 'b').status, 'refused');
    await settings.update({ steamCatalog: false });
    await assert.rejects(engine.want('steam:b'), /activez d’abord/);
});

test('a game the user asks for is added at once and alone, even when the daily pace is used up', async () => {
    const { engine, store, calls, check } = await steamCatalog(['a', 'b', 'c', 'd'], { catalogPerDay: 2 });
    await check();
    assert.deepEqual(calls.claims, ['a:invisible', 'b:invisible']);
    assert.equal(engine.remove('steam:a'), true);
    await engine.done;

    await engine.want('steam:a');
    await check();
    assert.deepEqual(calls.claims, ['a:invisible', 'b:invisible', 'a:invisible']);
    await check();
    assert.equal(calls.claims.length, 3, 'the others keep to the pace');

    // Pace left, nothing due yet: one click still brings that one game only.
    const other = await steamCatalog(['a'], { catalogPerDay: 10 });
    await other.check();
    other.state.steam.catalog = ['a', 'e', 'f'];
    other.engine.remove('steam:a');
    await other.engine.done;
    await other.engine.want('steam:a');
    await other.check();
    assert.deepEqual(other.calls.claims, ['a:invisible', 'a:invisible']);
    assert.equal(store.get('steam', 'a').status, 'claimed');
});

test('errors are told in one readable line', () => {
    const error = new Error('locator.click: Timeout 60000ms exceeded.\nCall log:\n\x1b[2m  - waiting for locator\x1b[22m');
    assert.equal(reason(error), 'locator.click: Timeout 60000ms exceeded.');
    assert.equal(reason('\x1b[31mrefus\x1b[0m'), 'refus');
});
