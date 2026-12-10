// What the portable version needs from the operating system: notifications, opening a
// page in the user's browser, and starting with the session. All best effort.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const NAME = 'EpicGamesClaimer';
const TITLE = 'Epic Games Claimer';

// windowsHide: without it, each command would flash a console window.
const run = (command, args, options = {}) => new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true, timeout: 20_000, ...options }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
});

export function openUrl(url, platform = process.platform) {
    const [command, args] = {
        win32: ['rundll32', ['url.dll,FileProtocolHandler', url]],
        darwin: ['open', [url]],
    }[platform] ?? ['xdg-open', [url]];
    spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
}

const escapeXml = (text) => text.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

// Shown under the name of Windows PowerShell, the only sender available without an installer.
const TOAST = `
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml($env:EGC_TOAST)
$sender = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($sender).Show([Windows.UI.Notifications.ToastNotification]::new($xml))
`;

/** The command that shows a notification; clicking it opens `url` when one is given. */
export function notificationCommand(message, url, platform = process.platform) {
    if (platform === 'win32') {
        const launch = url ? ` activationType="protocol" launch="${escapeXml(url)}"` : '';
        const xml = `<toast${launch}><visual><binding template="ToastGeneric">`
            + `<text>${TITLE}</text><text>${escapeXml(message)}</text></binding></visual></toast>`;
        return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(TOAST, 'utf16le').toString('base64')],
            { env: { ...process.env, EGC_TOAST: xml } }];
    }
    if (platform === 'darwin') {
        return ['osascript', ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', TITLE, message], {}];
    }
    return ['notify-send', ['--app-name', TITLE, TITLE, message], {}];
}

export function notify(message, url, { platform = process.platform, exec = run } = {}) {
    const [command, args, options] = notificationCommand(message, url, platform);
    return exec(command, args, options).catch(() => {});
}

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';

const launchAgent = (executable) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.epicgamesclaimer</string>
  <key>ProgramArguments</key><array><string>${escapeXml(executable)}</string><string>--foreground</string></array>
  <key>RunAtLoad</key><true/>
</dict></plist>
`;
const desktopEntry = (executable) => `[Desktop Entry]
Type=Application
Name=${TITLE}
Exec="${executable.replace(/(["`$\\])/g, '\\$1')}" --foreground
X-GNOME-Autostart-enabled=true
NoDisplay=true
`;

/** Starts `executable` (or stops starting it) when the user logs in. */
export async function setAutostart(enabled, executable, { platform = process.platform, exec = run, home = os.homedir(), name = NAME } = {}) {
    if (platform === 'win32') {
        if (enabled) await exec('reg', ['add', RUN_KEY, '/v', name, '/t', 'REG_SZ', '/d', `"${executable}"`, '/f']);
        else await exec('reg', ['delete', RUN_KEY, '/v', name, '/f']).catch(() => {});
        return;
    }
    const file = platform === 'darwin'
        ? path.join(home, 'Library', 'LaunchAgents', 'com.epicgamesclaimer.plist')
        : path.join(home, '.config', 'autostart', 'epic-games-claimer.desktop');
    if (!enabled) return fs.rm(file, { force: true });
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, platform === 'darwin' ? launchAgent(executable) : desktopEntry(executable));
}
