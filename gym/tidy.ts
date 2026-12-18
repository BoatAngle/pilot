// Every try starts in the same state. Unsaved documents come back when an app opens again, disk images stay mounted, and
// files a run put in the wrong place stay there: without this, each test runs in a messier Mac than the one before it,
// and models tested later look worse than they are. Only in the practice VM, and only things made since practice began.
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { onlyInVm } from './guard.ts';

/** Apps that bring unsaved documents back, with the container that keeps them. */
const DOCS: Record<string, string> = { Preview: 'com.apple.Preview', TextEdit: 'com.apple.TextEdit', Numbers: 'com.apple.Numbers', Keynote: 'com.apple.Keynote', Pages: 'com.apple.Pages', 'Script Editor': 'com.apple.ScriptEditor2' };
const PLACES = ['.', 'Documents', 'Desktop', 'Downloads', 'Pictures'];

/** Mounted disk images that lie in the home folder: image file -> its devices. */
export function images(info: string, home: string): { file: string; dev: string }[] {
  return info.split(/^=+$/m).flatMap((part) => {
    const file = part.match(/^image-path\s*:\s*(.+)$/m)?.[1].trim(), dev = part.match(/^(\/dev\/disk\d+)\s/m)?.[1];
    return file?.startsWith(`${home}/`) && dev ? [{ file, dev }] : [];
  });
}

/** What was made in a folder since `since` (never hidden files). */
export function madeSince(dir: string, since: number): string[] {
  return (existsSync(dir) ? readdirSync(dir) : []).filter((f) => !f.startsWith('.')).map((f) => join(dir, f)).filter((f) => { try { return statSync(f).birthtimeMs >= since; } catch { return false; } });
}

export async function tidy(sh: (cmd: string, args?: string[]) => string, quit: (app: string) => Promise<void>, since: number, home = process.env.HOME!): Promise<void> {
  onlyInVm();
  for (const [app, id] of Object.entries(DOCS)) {
    const box = join(home, 'Library/Containers', id, 'Data/Library/Autosave Information');
    let left: string[] = []; try { left = readdirSync(box); } catch { /* never opened */ }
    if (!left.length) continue;
    await quit(app);
    for (const f of left) rmSync(join(box, f), { recursive: true, force: true });
  }
  let info = ''; try { info = sh('hdiutil', ['info']); } catch { /* none */ }
  for (const { dev } of images(info, home)) { try { sh('hdiutil', ['detach', dev, '-force']); } catch { /* gone already */ } }
  for (const p of PLACES) for (const f of madeSince(join(home, p), since)) rmSync(f, { recursive: true, force: true });
}
