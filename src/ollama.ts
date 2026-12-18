// Append-only chat session against Ollama. Never edit earlier messages: Ollama's prefix
// cache then re-uses the whole conversation and only the new observation is processed
// (~0.1 s instead of re-reading everything). Model-agnostic: replies are plain text lines (protocol.ts),
// so any Ollama model that follows instructions works.

/** train: false marks a reply that is context only, not something to learn from (practice data). */
export type Msg = { role: 'system' | 'user' | 'assistant'; content: string; images?: string[]; train?: boolean };

export type Turn = {
  text: string;
  ttftMs: number;
  totalMs: number;
  prefillMs: number;
  decodeMs: number;
  promptTokens: number;
  outputTokens: number;
  thoughts?: string; // what it thought first (not part of the conversation)
};

export type SessionOpts = {
  host: string; // e.g. http://127.0.0.1:11435
  model: string;
  /** Does the thinking (default: the same). A model trained on quick replies forgets how to think, so the original does it. */
  thinkModel?: string;
  numCtx: number;
  system: string;
  keepAlive?: string;
  /** Teacher runs for training data: let the model reason first (its reasoning is not kept), and sample. */
  think?: false | 'low' | 'high';
  temperature?: number;
};

export class ChatSession {
  opts: SessionOpts;
  messages: Msg[];
  /** Earlier conversations of this run, kept when reset() starts over (for training data). */
  archive: Msg[][] = [];
  lastPromptTokens = 0;

  constructor(opts: SessionOpts) {
    this.opts = opts;
    this.messages = [{ role: 'system', content: opts.system }];
  }

  /** Start over (context nearly full): keep only the system prompt plus a fresh first message. */
  reset() {
    if (this.messages.length > 1) this.archive.push(this.messages);
    this.messages = [{ role: 'system', content: this.opts.system }];
    this.lastPromptTokens = 0;
  }

  /**
   * Process a message without keeping it or generating a reply: fills Ollama's cache so a later
   * message that starts with the same text only pays for what comes after it.
   */
  async prefill(content: string): Promise<number> {
    const t0 = performance.now();
    const res = await fetch(`${this.opts.host}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.opts.model,
        messages: [...this.messages, { role: 'user', content }],
        stream: false,
        think: false,
        keep_alive: this.opts.keepAlive ?? '30m',
        options: { temperature: 0, num_ctx: this.opts.numCtx, num_predict: 1 },
      }),
    });
    await res.text();
    return performance.now() - t0;
  }

  /** Record a turn written by a script instead of a model (practice demonstrations). */
  scripted(content: string, text: string, train = true): Turn {
    this.messages.push({ role: 'user', content }, train ? { role: 'assistant', content: text } : { role: 'assistant', content: text, train: false });
    return { text, ttftMs: 0, totalMs: 0, prefillMs: 0, decodeMs: 0, promptTokens: 0, outputTokens: 0 };
  }

  /** `think`: give this one reply time to think. The thoughts are not kept in the conversation. */
  async send(content: string, signal?: AbortSignal, images?: string[], think: false | 'low' | 'high' = this.opts.think ?? false, byHead = false): Promise<Turn> {
    this.messages.push(images?.length ? { role: 'user', content, images } : { role: 'user', content });
    const t0 = performance.now();
    const res = await fetch(`${this.opts.host}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        model: think || byHead ? (this.opts.thinkModel ?? this.opts.model) : this.opts.model, // (pictures too: the quick model was only trained on text)
        messages: this.messages,
        stream: true,
        think,
        keep_alive: this.opts.keepAlive ?? '30m',
        // num_ctx must never change between calls: a different value reloads the model.
        options: { temperature: this.opts.temperature ?? 0, num_ctx: this.opts.numCtx, num_predict: think ? (think === 'high' ? 6000 : 3000) : 900 },
      }),
    });
    if (!res.ok || !res.body) throw new Error(`Ollama ${res.status}: ${await res.text()}`);
    let text = '';
    let ttft = 0;
    let final: any = {};
    let thoughts = '';
    let buf = '';
    const decoder = new TextDecoder();
    for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const c = JSON.parse(line);
        if (c.error) throw new Error(`Ollama: ${c.error}`);
        const piece = c.message?.content ?? '';
        thoughts += c.message?.thinking ?? '';
        if (piece && !ttft) ttft = performance.now() - t0;
        text += piece;
        if (c.done) final = c;
      }
    }
    // Append exactly what the model produced, so the next request's prefix matches the cache.
    this.messages.push({ role: 'assistant', content: text });
    this.lastPromptTokens = final.prompt_eval_count ?? 0;
    return {
      text,
      ttftMs: ttft,
      totalMs: performance.now() - t0,
      prefillMs: (final.prompt_eval_duration ?? 0) / 1e6,
      decodeMs: (final.eval_duration ?? 0) / 1e6,
      promptTokens: final.prompt_eval_count ?? 0,
      outputTokens: final.eval_count ?? 0,
      ...(think ? { thoughts } : {}),
    };
  }
}

/** Is this model in the Ollama at `host`? False when Ollama is not there or says no. */
export async function hasModel(host: string, model: string): Promise<boolean> {
  try {
    const tags = await (await fetch(`${host}/api/tags`, { signal: AbortSignal.timeout(2000) })).json();
    return !!tags.models?.some((m: any) => m.name === model || m.model === model);
  } catch {
    return false;
  }
}

export async function checkHost(host: string, model: string): Promise<string | null> {
  try {
    const v = await fetch(`${host}/api/version`, { signal: AbortSignal.timeout(2000) });
    if (!v.ok) return `Ollama at ${host} answered ${v.status}`;
    const tags = await (await fetch(`${host}/api/tags`)).json();
    if (!tags.models?.some((m: any) => m.name === model || m.model === model)) return `model ${model} not found at ${host}`;
    return null;
  } catch {
    return `no Ollama at ${host}`;
  }
}
