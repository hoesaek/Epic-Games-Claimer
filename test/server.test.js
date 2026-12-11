import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { setAutostart } from '../src/desktop.js';
import { createLog } from '../src/log.js';
import { createNotifier } from '../src/notify.js';
import { createServer } from '../src/server.js';

test('local server: own host only, CSRF header on actions, one-click links', async () => {
    const opened = [];
    const { server } = createServer({
        log: createLog(),
        routes: {
            'GET /api/status': () => ({ ok: 1 }),
            'POST /api/claim': () => ({ message: 'lancé' }),
            'POST /api/tray': (params) => ({ idle: Number(params.get('idle')) }),
        },
        redirect: async (key) => (key === 'epic:jeu' ? (opened.push(key), 'https://store.epicgames.com/purchase?offers=1-ns-id') : null),
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        assert.equal((await (await fetch(`${base}/api/health`)).json()).app, 'epic-games-claimer');
        assert.match(await (await fetch(`${base}/`)).text(), /Epic Games Claimer/);
        assert.deepEqual(await (await fetch(`${base}/api/status`)).json(), { ok: 1 });
        assert.equal((await fetch(`${base}/api/claim`, { method: 'POST' })).status, 403, 'no header: refused');
        const headers = { 'X-Requested-With': 'dashboard' };
        assert.equal((await (await fetch(`${base}/api/claim`, { method: 'POST', headers })).json()).message, 'lancé');
        assert.deepEqual(await (await fetch(`${base}/api/tray?idle=12`, { method: 'POST', headers })).json(), { idle: 12 });

        const go = await fetch(`${base}/go/epic%3Ajeu`, { redirect: 'manual' });
        assert.equal(go.status, 302);
        assert.equal(go.headers.get('location'), 'https://store.epicgames.com/purchase?offers=1-ns-id');
        assert.deepEqual(opened, ['epic:jeu']);
        assert.equal((await fetch(`${base}/go/epic%3Aautre`, { redirect: 'manual' })).status, 404);

        // A page of another site resolving to 127.0.0.1 (DNS rebinding) is refused.
        const status = await new Promise((resolve) => {
            http.get(`${base}/api/status`, { headers: { host: 'evil.example' } }, (response) => resolve(response.statusCode));
        });
        assert.equal(status, 403);
    } finally {
        server.close();
    }
});

test('notifications: Discord and ntfy payloads', async () => {
    const sent = [];
    const fetchImpl = async (url, options) => { sent.push([url, JSON.parse(options.body)]); return { ok: true }; };
    const settings = { get: () => ({ discordWebhook: 'https://discord.com/api/webhooks/1/abc', ntfyUrl: 'https://ntfy.sh/mon-sujet' }) };
    const results = await createNotifier({ settings, fetchImpl }).send({ type: 'needs-you', title: 'Jeu est gratuit', text: 'Vérification', url: 'https://checkout' });
    assert.deepEqual(results.map((r) => [r.channel, r.ok]), [['Discord', true], ['ntfy', true]]);
    assert.equal(sent[0][0], 'https://discord.com/api/webhooks/1/abc');
    assert.equal(sent[0][1].embeds[0].url, 'https://checkout');
    assert.equal(sent[1][0], 'https://ntfy.sh/');
    assert.deepEqual([sent[1][1].topic, sent[1][1].click, sent[1][1].actions[0].label], ['mon-sujet', 'https://checkout', 'Ajouter le jeu']);

    const failing = await createNotifier({ settings, fetchImpl: async () => ({ ok: false, status: 404 }) }).send({ type: 'test', title: 't', text: 't' });
    assert.deepEqual(failing.map((r) => r.error), ['Discord a répondu 404', 'ntfy a répondu 404']);
});

test('start with Windows: Run key, never removing the entry of another copy', async () => {
    const exe = 'D:\\Epic Claimer\\EpicGamesClaimer.exe';
    let value = null;
    const calls = [];
    const exec = async (command, args) => {
        calls.push(args[0]);
        if (args[0] === 'query') {
            if (value === null) throw new Error('absent');
            return `    EpicGamesClaimer    REG_SZ    ${value}\r\n`;
        }
        if (args[0] === 'add') value = args[args.indexOf('/d') + 1];
        if (args[0] === 'delete') value = null;
        return '';
    };
    await setAutostart(true, exe, { exec });
    assert.equal(value, `"${exe}"`);
    await setAutostart(true, exe, { exec });
    assert.deepEqual(calls, ['query', 'add', 'query'], 'already there: left alone');
    await setAutostart(false, 'C:\\Temp\\copie\\EpicGamesClaimer.exe', { exec });
    assert.equal(value, `"${exe}"`, 'a test copy does not remove the real entry');
    await setAutostart(false, exe, { exec });
    assert.equal(value, null);
});
