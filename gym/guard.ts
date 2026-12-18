// Practice runs only inside a virtual Mac. On 2026-12-16 loading gym/run.ts for a harmless look started practice on the
// user's own Mac; this check asks the hardware, so no flag, variable or import can get around it.
import { execFileSync } from 'node:child_process';

export const isVirtualMac = (model: string) => /^VirtualMac/i.test(model.trim());

export function onlyInVm(model = execFileSync('/usr/sbin/sysctl', ['-n', 'hw.model'], { encoding: 'utf8' })): void {
  if (!isVirtualMac(model)) throw new Error(`practice runs only in the virtual Mac, never on this one (${model.trim()})`);
}
