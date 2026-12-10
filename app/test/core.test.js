import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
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
    assert.equal(reopened.history().find((g) => g.title === 'Jeu').status, 'claimed');
    await reopened.setUser('b');
    assert.equal(reopened.isDone('1'), false);
});

test('runner: no browser when there is nothing new, one run at a time, unattended captcha stops', async () => {
    const dir = await tempDir();
    const store = await openStore(dir);
    let opened = 0;
    let claimed = 0;
    let result = { status: 'claimed' };
    const page = { screenshot: async () => {} };
    const browser = {
        openBrowser: async () => (opened++, { pages: () => [page], cookies: async () => [], close: async () => {} }),
        ensureLogin: async () => 'testeur',
        claimOffer: async () => (claimed++, result),
    };
    const offers = [{ id: '1', title: 'Un' }, { id: '2', title: 'Deux' }];
    const runner = createRunner({
        cfg: { screenshotDir: path.join(dir, 'shots') }, store, browser,
        log: () => {}, onChange: () => {}, fetchOffers: async () => offers,
    });

    assert.equal(runner.start('scheduled'), true);
    assert.equal(runner.start('manual'), false);
    await runner.done;
    assert.deepEqual([opened, claimed], [1, 2]);

    runner.start('scheduled');
    await runner.done;
    assert.equal(opened, 1, 'already claimed: browser not started');

    offers.splice(0, 2, { id: '3', title: 'Trois' }, { id: '4', title: 'Quatre' });
    result = { status: 'failed', detail: 'captcha', blocked: true };
    runner.start('scheduled');
    await runner.done;
    assert.equal(claimed, 3, 'stops after the first blocked offer');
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
