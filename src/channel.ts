import * as fs from 'node:fs';

export interface InitMessage {
  stdin?: Record<string, unknown>;
  [key: string]: unknown;
}

export type Probe = string;
export type Ask = (names: Probe[]) => Promise<Record<string, unknown>>;

export interface Channel {
  init: Promise<InitMessage>;
  ask: Ask;
  replyLine: (line: string) => void;
}

export function createChannel(): Channel {
  let remainder: Buffer = Buffer.alloc(0);
  let eof = false;
  let reading = false;
  let nextId = 1;
  let initSettled = false;
  const pending = new Map<number, (answers: Record<string, unknown>) => void>();
  let resolveInit!: (msg: InitMessage) => void;

  const init = new Promise<InitMessage>((resolve) => {
    resolveInit = resolve;
  });

  const handleLine = (raw: string) => {
    if (!raw.trim()) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (typeof msg.id === 'number' && pending.has(msg.id)) {
      const done = pending.get(msg.id)!;
      pending.delete(msg.id);
      done(msg.answers && typeof msg.answers === 'object' ? (msg.answers as Record<string, unknown>) : {});
      return;
    }
    if (!initSettled && ('stdin' in msg || 'paths' in msg)) {
      initSettled = true;
      resolveInit(msg as unknown as InitMessage);
    }
  };

  const pump = () => {
    if (reading || eof) return;
    reading = true;
    const buf = Buffer.allocUnsafe(65536);
    fs.read(0, buf, 0, buf.length, null, (err, bytesRead) => {
      reading = false;
      if (err || bytesRead <= 0) {
        eof = true;
        for (const done of pending.values()) done({});
        pending.clear();
        if (!initSettled) {
          initSettled = true;
          resolveInit({ stdin: {}, modelConfig: { models: {}, providers: {} }, hudConfig: {}, paths: { sessionDir: null, agentsDir: null, dataDir: '', configJson: '' }, env: {} });
        }
        return;
      }
      const chunk = buf.subarray(0, bytesRead);
      remainder = remainder.length > 0 ? Buffer.concat([remainder, chunk]) : chunk;
      let nl = remainder.indexOf(0x0a);
      while (nl !== -1) {
        const line = remainder.subarray(0, nl).toString('utf8').replace(/\r$/, '');
        remainder = remainder.subarray(nl + 1);
        handleLine(line);
        nl = remainder.indexOf(0x0a);
      }
      pump();
    });
  };
  pump();

  const ask: Ask = (names) =>
    new Promise((resolve) => {
      if (eof) return resolve({});
      const id = nextId++;
      pending.set(id, resolve);
      try {
        fs.writeSync(1, `${JSON.stringify({ id, ask: names })}\n`);
      } catch {
        pending.delete(id);
        resolve({});
      }
    });

  return {
    init,
    ask,
    replyLine: (line: string) => {
      try { fs.writeSync(1, `${JSON.stringify({ line })}\n`); } catch {}
    },
  };
}
