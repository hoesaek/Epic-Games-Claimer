// Notifications outside the PC: a Discord channel and/or the ntfy phone app.
// (Windows notifications go through the notification area icon, see engine.js.)
const COLORS = { claimed: 0x2ecc71, 'needs-you': 0xf39c12, login: 0x3498db, test: 0x95a5a6 };

export function createNotifier({ settings, log = () => {}, fetchImpl = fetch }) {
    const post = async (url, body, name) => {
        const response = await fetchImpl(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) throw new Error(`${name} a répondu ${response.status}`);
    };

    const discord = (url, event) => post(url, {
        username: 'Epic Games Claimer',
        embeds: [{ title: event.title.slice(0, 256), description: event.text, url: event.url, color: COLORS[event.type] ?? COLORS.test }],
    }, 'Discord');

    // JSON publishing (UTF-8 titles, buttons): POST to the server root, the topic in the body.
    function ntfy(url, event) {
        const target = new URL(url);
        const body = {
            topic: target.pathname.slice(1),
            title: event.title,
            message: event.text,
            tags: [event.type === 'claimed' ? 'video_game' : event.type === 'needs-you' ? 'point_right' : 'bell'],
            priority: event.type === 'needs-you' ? 4 : 3,
        };
        if (event.url) {
            body.click = event.url;
            body.actions = [{ action: 'view', label: event.type === 'needs-you' ? 'Ajouter le jeu' : 'Ouvrir', url: event.url }];
        }
        return post(`${target.origin}/`, body, 'ntfy');
    }

    /** Sends to every configured channel; returns what happened per channel. */
    async function send(event) {
        const s = settings.get();
        const jobs = [];
        if (s.discordWebhook) jobs.push(['Discord', discord(s.discordWebhook, event)]);
        if (s.ntfyUrl) jobs.push(['ntfy', ntfy(s.ntfyUrl, event)]);
        const results = await Promise.allSettled(jobs.map(([, job]) => job));
        return jobs.map(([channel], index) => {
            const result = results[index];
            if (result.status === 'rejected') log('WARNING', `Notification ${channel} non envoyée : ${result.reason.message}`);
            return { channel, ok: result.status === 'fulfilled', error: result.reason?.message };
        });
    }

    return { send };
}
