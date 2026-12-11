// What the app needs from Windows: opening a page in the user's browser, starting with the
// session, and the notification area icon (a small helper program, see tray/Tray.cs).
import { execFile, spawn } from 'node:child_process';

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';

const run = (command, args) => new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true, timeout: 20_000 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
});

/** Opens a link in the default browser (the user's own, not the app's). */
export function openUrl(url) {
    if (!/^https?:\/\//.test(url)) return;
    spawn('rundll32', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true })
        .on('error', () => {}).unref();
}

/**
 * Starts `executable` when the user logs in to Windows, or stops doing so. An entry left by
 * a copy in another folder is only replaced when enabling, never removed when disabling.
 */
export async function setAutostart(enabled, executable, { exec = run, name = 'EpicGamesClaimer' } = {}) {
    const current = await exec('reg', ['query', RUN_KEY, '/v', name]).then((out) => /REG_SZ\s+(.+)/.exec(out)?.[1].trim() ?? null, () => null);
    const ours = current?.replace(/^"|"$/g, '').toLowerCase() === executable.toLowerCase();
    if (enabled && !ours) await exec('reg', ['add', RUN_KEY, '/v', name, '/t', 'REG_SZ', '/d', `"${executable}"`, '/f']);
    else if (!enabled && ours) await exec('reg', ['delete', RUN_KEY, '/v', name, '/f']).catch(() => {});
}

/** Keeps the notification area icon running for as long as the app runs. */
export function startTray({ executable, baseUrl, log, spawnImpl = spawn }) {
    let stopping = false;
    let restarts = 0;
    let child = null;
    const launch = () => {
        child = spawnImpl(executable, [baseUrl, String(process.pid)], { stdio: 'ignore', windowsHide: true });
        child.on('error', (error) => log('WARNING', `Icône de notification indisponible : ${error.message}`));
        child.on('exit', () => {
            if (stopping) return;
            if (++restarts > 5) return log('WARNING', 'L’icône de notification s’est fermée plusieurs fois : utilisez le tableau de bord.');
            setTimeout(launch, 2000);
        });
    };
    launch();
    return { stop() { stopping = true; child?.kill(); } };
}
