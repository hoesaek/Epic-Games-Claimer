import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { findBrowser } from '../browser-path.js';
import { parseFreeOffers } from '../feed.js';
import { createRunner } from '../runner.js';
import { nextRun, parseTimes } from '../schedule.js';
import { createDashboard } from '../server.js';
import { openStore } from '../store.js';

const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'claimer-'));

const element = (overrides = {}) => ({
    id: 'abc',
    title: 'Jeu',
    offerType: 'BASE_GAME',
    offerMappings: [{ pageSlug: 'jeu-123' }],
    price: { totalPrice: { discountPrice: 0 } },
    promotions: { promotionalOffers: [{ promotionalOffers: [{
        startDate: '2026-12-03T16:00:00Z', endDate: '2026-12-10T16:00:00Z',
        discountSetting: { discountPercentage: 0 },
    }] }] },
    ...overrides,
});
const feed = (...elements) => ({ data: { Catalog: { searchStore: { elements } } } });

test('feed: keeps only offers that are free right now', () => {
    const during = new Date('2026-12-05T00:00:00Z');
    const offers = parseFreeOffers(feed(
        element(),
        element({ id: 'paid', price: { totalPrice: { discountPrice: 999 } } }),
        element({ id: 'upcoming', promotions: { promotionalOffers: [] } }),
        element({ id: 'bundle', offerType: 'BUNDLE', offerMappings: [], productSlug: 'pack/home' }),
    ), during);
    assert.deepEqual(offers.map((o) => o.url), [
        'https://store.epicgames.com/en-US/p/jeu-123',
        'https://store.epicgames.com/en-US/bundles/pack',
    ]);
    assert.equal(parseFreeOffers(feed(element()), new Date('2026-12-11T00:00:00Z')).length, 0);
});

test('browser: finds an installed one on each system', () => {
    const only = (wanted) => (file) => file.replaceAll('\\', '/').endsWith(wanted);
    const env = { ProgramFiles: 'C:/Program Files', 'ProgramFiles(x86)': 'C:/Program Files (x86)' };
    assert.match(findBrowser('win32', env, only('msedge.exe')), /msedge\.exe$/);
    assert.match(findBrowser('darwin', {}, only('Google Chrome')), /Google Chrome$/);
    assert.equal(findBrowser('linux', {}, only('/usr/bin/chromium')), '/usr/bin/chromium');
    assert.equal(findBrowser('linux', {}, () => false), undefined);
});

test('schedule: picks the next time, today or tomorrow', () => {
    const times = parseTimes('23:05, 17:05');
    assert.equal(nextRun(times, new Date(2026, 11, 10, 12, 0)).getTime(), new Date(2026, 11, 10, 17, 5).getTime());
    assert.equal(nextRun(times, new Date(2026, 11, 10, 17, 5)).getTime(), new Date(2026, 11, 10, 23, 5).getTime());
    assert.equal(nextRun(times, new Date(2026, 11, 31, 23, 30)).getTime(), new Date(2027, 0, 1, 17, 5).getTime());
    assert.throws(() => parseTimes('25:00'));
});

test('store: persists claims per account', async () => {
    const dir = await tempDir();
    const store = await openStore(dir);
    await store.setUser('a');
    await store.record({ id: '1', title: 'Jeu' }, 'claimed');
    await store.record({ id: '1', title: 'Jeu' }, 'owned');
    await store.record({ id: '2', title: 'Raté' }, 'failed');

    const reopened = await openStore(dir);
    assert.equal(reopened.isDone('1'), true);
    assert.equal(reopened.isDone('2'), false, 'a failure is retried');
    assert.deepEqual(['1', '2', 'new'].map((id) => reopened.priority(id)), [null, 1, 0]);
    await reopened.record({ id: '2' }, 'failed', { countAttempt: false });
    await reopened.record({ id: '2' }, 'failed');
    await reopened.record({ id: '2' }, 'failed');
    assert.equal(reopened.priority('2'), null, 'given up after three real attempts');
    assert.equal(reopened.history().find((g) => g.title === 'Jeu').status, 'claimed');
    await reopened.setUser('b');
    assert.equal(reopened.isDone('1'), false);
});

async function fakeRunner(overrides = {}) {
    const dir = await tempDir();
    const store = await openStore(dir);
    const calls = { opened: 0, claimed: [], saved: 0 };
    const state = { result: { status: 'claimed' }, offers: [], catalog: [], login: async () => 'testeur' };
    const browser = {
        openBrowser: async () => (calls.opened++, {
            pages: () => [{ screenshot: async () => {} }],
            cookies: async () => (calls.saved++, []),
            close: async () => {},
        }),
        ensureLogin: () => state.login(),
        claimOffer: async (page, offer) => (calls.claimed.push(offer.id), state.result),
        discoverCatalog: async (page, { priority }) => state.catalog.filter((o) => priority(o.id) !== null),
    };
    const runner = createRunner({
        cfg: { screenshotDir: path.join(dir, 'shots'), claimCatalog: false, claimPause: 0, ...overrides },
        store, browser, log: () => {}, onChange: () => {}, fetchOffers: async () => state.offers,
    });
    const run = async (mode) => { runner.start(mode); await runner.done; };
    return { runner, run, calls, state, store };
}
const games = (...ids) => ids.map((id) => ({ id, title: id }));

test('runner: no browser when there is nothing new, one run at a time', async () => {
    const { runner, run, calls, state } = await fakeRunner();
    state.offers = games('1', '2');

    assert.equal(runner.start('scheduled'), true);
    assert.equal(runner.start('manual'), false);
    await runner.done;
    assert.deepEqual([calls.opened, calls.claimed], [1, ['1', '2']]);

    await run('scheduled');
    assert.equal(calls.opened, 1, 'already claimed and visited today: browser not started');
});

test('runner: after one login, claims the giveaways then the free catalog, once each', async () => {
    const { run, calls, state } = await fakeRunner({ claimCatalog: true });
    state.offers = games('offert');
    state.catalog = games('offert', 'libre-1', 'libre-2');

    await run('scheduled');
    assert.deepEqual(calls.claimed, ['offert', 'libre-1', 'libre-2']);

    state.catalog.push(...games('nouveau'));
    await run('scheduled');
    assert.deepEqual(calls.claimed.slice(3), ['nouveau'], 'only the new game');
});

test('runner: an unanswered captcha stops everything and is not counted against the game', async () => {
    const { run, calls, state, store } = await fakeRunner({ claimCatalog: true });
    state.offers = games('1', '2');
    state.catalog = games('3');
    state.result = { status: 'failed', detail: 'captcha', blocked: true };

    await run('scheduled');
    assert.deepEqual(calls.claimed, ['1']);
    assert.equal(store.priority('1'), 1);
});

test('runner: a bulk run stops after three failures in a row', async () => {
    const { run, calls, state } = await fakeRunner({ claimCatalog: true });
    state.catalog = games('a', 'b', 'c', 'd');
    state.result = { status: 'failed', detail: 'refus' };

    await run('catalog');
    assert.deepEqual(calls.claimed, ['a', 'b', 'c']);
});

test('runner: a failed login does not overwrite the saved session', async () => {
    const { run, calls, state, runner } = await fakeRunner();
    state.login = async () => { throw new Error('Délai de connexion dépassé.'); };

    await run('login');
    assert.equal(calls.saved, 0);
    assert.equal(runner.status.running, false);
});

test('dashboard: password, CSRF header and busy state', async (t) => {
    const started = [];
    const dashboard = createDashboard({
        cfg: { dashboardPassword: 'secret:é' },
        getStatus: () => ({}), getHistory: () => [],
        startRun: (mode) => started.push(mode) === 1,
    });
    await new Promise((resolve) => dashboard.server.listen(0, resolve));
    t.after(() => dashboard.server.close());
    const base = `http://127.0.0.1:${dashboard.server.address().port}`;
    const auth = { authorization: `Basic ${Buffer.from('x:secret:é').toString('base64')}` };
    const post = (headers) => fetch(`${base}/api/claim`, { method: 'POST', headers });

    assert.equal((await fetch(`${base}/api/health`)).status, 200);
    assert.equal((await fetch(`${base}/`)).status, 401);
    assert.equal((await fetch(`${base}/`, { headers: auth })).status, 200);
    assert.equal((await post(auth)).status, 403);
    assert.equal((await post({ ...auth, 'x-requested-with': 'dashboard' })).status, 202);
    assert.equal((await post({ ...auth, 'x-requested-with': 'dashboard' })).status, 409);
    assert.equal((await fetch(`${base}/../package.json`, { headers: auth })).status, 404);
});
