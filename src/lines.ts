// One message per line, split at "\n" only. Node's readline also splits at U+2028 and U+2029, which apps built with Qt use
// between the lines of a text: half a message would be thrown away, and whoever asked would wait for nothing.
import { StringDecoder } from 'node:string_decoder';
import type { Readable } from 'node:stream';

export function onLines(from: Readable, each: (line: string) => void): void {
  const dec = new StringDecoder('utf8');
  let rest = '';
  from.on('data', (b: Buffer | string) => {
    rest += typeof b === 'string' ? b : dec.write(b);
    let nl: number;
    while ((nl = rest.indexOf('\n')) >= 0) { const line = rest.slice(0, nl); rest = rest.slice(nl + 1); if (line) each(line); }
  });
}
