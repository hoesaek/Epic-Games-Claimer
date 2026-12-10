// Runs the real claim code against fake store pages: no request ever reaches Epic.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { claimOffer, discoverCatalog, ensureLogin, openBrowser } from '../claimer.js';

const chromiumPath = process.env.CHROMIUM_PATH;

const nav = (loggedIn) => `<egs-navigation isloggedin="${loggedIn}" displayname="Testeur"></egs-navigation>`;

// The checkout iframe of a product page, with an optional captcha step.
const checkoutFrame = (captcha) => `
    <label class="payment-checkbox"><input type="checkbox">EU</label>
    <button id="order">Add to library</button>
    <div id="h_captcha_challenge_checkout_free_prod" hidden><iframe></iframe></div>
    <button id="agree" hidden>I Accept</button>
    <script>
        const $ = (id) => document.getElementById(id);
        const next = () => { $('agree').hidden = false; };
        window.solve = () => { $('h_captcha_challenge_checkout_free_prod').hidden = true; next(); };
        $('order').onclick = () => {
            $('order').hidden = true;
            if (${captcha}) $('h_captcha_challenge_checkout_free_prod').hidden = false; else next();
        };
        $('agree').onclick = () => parent.document.body.append('Thanks for your order!');
    </script>`;

const product = ({ label = 'Get', captcha = false, ageGate = false }) => `
    <button data-testid="purchase-cta-button" ${ageGate ? 'hidden' : ''}>Loading</button>
    ${ageGate ? '<button id="age">Continue</button>' : ''}
    <script>
        const cta = document.querySelector('[data-testid="purchase-cta-button"]');
        const age = document.getElementById('age');
        if (age) age.onclick = () => { age.remove(); cta.hidden = false; };
        setTimeout(() => { cta.textContent = ${JSON.stringify(label)}; }, 100);
        cta.onclick = () => {
            window.clicked = true;
            const box = document.createElement('div');
            box.id = 'webPurchaseContainer';
            const frame = document.createElement('iframe');
            frame.srcdoc = ${JSON.stringify(checkoutFrame(captcha)).replaceAll('</', '<\\/')};
            box.append(frame);
            document.body.append(box);
        };
    </script>`;

const PAGES = {
    normal: product({}),
    owned: product({ label: 'In Library' }),
    paid: product({ label: 'Buy Now' }),
    age: product({ ageGate: true }),
    captcha: product({ captcha: true }),
};

// Two pages of free games, then an empty one.
const CATALOG = [['un', 'deux-0a1b2c', 'trois'], ['quatre', 'cinq']];

describe('claim flow', { skip: !chromiumPath && 'CHROMIUM_PATH non défini' }, () => {
    let context;
    let page;
    let loggedIn = true;
    const asked = [];
    const deps = {
        cfg: {
            chromiumPath, headless: process.env.HEADED !== '1', pollInterval: 50,
            catalogMaxPages: 10, listTimeout: 1500,
            pageTimeout: 8000, loginTimeout: 8000, orderTimeout: 6000, captchaTimeout: 6000,
        },
        log: () => {},
        askHuman: async (message) => { asked.push(message); },
    };
    const offer = (slug) => ({ id: slug, title: slug, url: `https://store.epicgames.com/en-US/p/${slug}` });

    before(async () => {
        deps.cfg.profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claimer-profile-'));
        context = await openBrowser(deps.cfg, [
            { name: 'session', value: 'kept', domain: '.epicgames.com', path: '/', expires: -1 },
        ]);
        await context.route('**/*', (route) => {
            const url = new URL(route.request().url());
            const html = (body) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><body>${body}</body>` });
            if (url.pathname === '/id/login') {
                // The "user" signs in after a moment and is sent back to the store.
                return html(`<script>setTimeout(() => location.href = 'https://store.epicgames.com/en-US/free-games?done=1', 300)</script>`);
            }
            if (url.pathname === '/en-US/free-games') {
                if (url.searchParams.has('done')) loggedIn = true;
                return html(nav(loggedIn));
            }
            if (url.pathname === '/en-US/browse') {
                const slugs = CATALOG[Number(url.searchParams.get('start')) / 40] ?? [];
                return html(slugs.map((slug) => `<a href="/en-US/p/${slug}?lang=en-US">${slug}</a>`).join(''));
            }
            const body = PAGES[url.pathname.split('/').pop()];
            return body ? html(body) : route.abort();
        });
        page = context.pages()[0] ?? await context.newPage();
    });

    after(async () => { await context?.close(); });

    test('restores saved session cookies', async () => {
        assert.ok((await context.cookies()).some((cookie) => cookie.name === 'session'));
    });

    test('detects an existing login', async () => {
        assert.equal(await ensureLogin(page, deps), 'Testeur');
        assert.equal(asked.length, 0);
    });

    test('asks the user to sign in, then continues', async () => {
        loggedIn = false;
        assert.equal(await ensureLogin(page, deps), 'Testeur');
        assert.equal(asked.length, 1);
    });

    test('claims a free game (checkbox, order, EU confirmation)', async () => {
        assert.deepEqual(await claimOffer(page, offer('normal'), deps), { status: 'claimed' });
    });

    test('passes the age gate', async () => {
        assert.deepEqual(await claimOffer(page, offer('age'), deps), { status: 'claimed' });
    });

    test('walks the free catalog, untried games first', async () => {
        const priority = (id) => ({ un: null, 'deux-0a1b2c': 1 }[id] === undefined ? 0 : { un: null, 'deux-0a1b2c': 1 }[id]);
        const all = await discoverCatalog(page, { cfg: deps.cfg, limit: 10, priority });
        assert.deepEqual(all.map((o) => o.id), ['trois', 'quatre', 'cinq', 'deux-0a1b2c']);
        assert.equal(all.at(-1).title, 'deux');
        const first = await discoverCatalog(page, { cfg: deps.cfg, limit: 1, priority });
        assert.deepEqual(first.map((o) => o.id), ['trois']);
    });

    test('recognises an owned game', async () => {
        assert.deepEqual(await claimOffer(page, offer('owned'), deps), { status: 'owned' });
    });

    test('never clicks a paid button', async () => {
        assert.equal((await claimOffer(page, offer('paid'), deps)).status, 'failed');
        assert.equal(await page.evaluate(() => window.clicked), undefined);
    });

    test('waits for the user on a captcha', async () => {
        const solving = { ...deps, askHuman: async () => {
            const frame = page.frames().find((f) => f !== page.mainFrame());
            setTimeout(() => frame.evaluate(() => window.solve()).catch(() => {}), 300);
        } };
        assert.deepEqual(await claimOffer(page, offer('captcha'), solving), { status: 'claimed' });
    });

    test('reports a captcha nobody solved', async () => {
        const result = await claimOffer(page, offer('captcha'), deps);
        assert.equal(result.status, 'failed');
        assert.equal(result.blocked, true);
    });
});
