// Compiles the notification area icon (src/tray/Tray.cs) with the C# compiler that ships
// with Windows. Run on its own (npm run tray) for development; build.mjs calls it too.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

export function buildTray() {
    const csc = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    const output = path.join(root, 'src', 'tray', 'EpicGamesClaimerTray.exe');
    execFileSync(csc, ['-nologo', '-target:winexe', '-optimize', `-out:${output}`,
        '-r:System.Windows.Forms.dll', '-r:System.Drawing.dll', '-r:System.Web.Extensions.dll',
        path.join(root, 'src', 'tray', 'Tray.cs')], { stdio: 'inherit' });
    return output;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(buildTray());
