// Read-only, secret-free projection of Kimi Code's config.toml.
// Never returns api_key or any credential field to the caged logic.

import fs from 'node:fs';

function stripTomlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === '"') {
      if (ch === '\\') i++;
      else if (ch === '"') quote = null;
    } else if (quote === "'") {
      if (ch === "'") quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlKey(raw) {
  const s = raw.trim();
  if (s.startsWith('"')) {
    const end = findClosingDouble(s, 0);
    return end === -1 ? null : JSON.parse(s.slice(0, end + 1));
  }
  if (s.startsWith("'")) {
    const end = s.indexOf("'", 1);
    return end === -1 ? null : s.slice(1, end);
  }
  return /^[A-Za-z0-9_-]+$/.test(s) ? s : null;
}

function findClosingDouble(s, start) {
  for (let i = start + 1; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === '"') return i;
  }
  return -1;
}

function parseTableHeader(text) {
  const inner = text.trim();
  const keys = [];
  let i = 0;
  while (i < inner.length) {
    while (inner[i] === ' ' || inner[i] === '\t') i++;
    if (inner[i] === '"' || inner[i] === "'") {
      const quote = inner[i];
      let value = '';
      i++;
      while (i < inner.length) {
        if (quote === '"' && inner[i] === '\\') {
          const next = inner[i + 1];
          value += next === 'n' ? '\n' : next === 't' ? '\t' : next === 'r' ? '\r' : next ?? '';
          i += 2;
          continue;
        }
        if (inner[i] === quote) break;
        value += inner[i++];
      }
      if (inner[i] !== quote) return null;
      i++;
      keys.push(value);
    } else {
      const start = i;
      while (i < inner.length && inner[i] !== '.' && inner[i] !== ' ' && inner[i] !== '\t') i++;
      const bare = inner.slice(start, i);
      if (!/^[A-Za-z0-9_-]+$/.test(bare)) return null;
      keys.push(bare);
    }
    while (inner[i] === ' ' || inner[i] === '\t') i++;
    if (i < inner.length) {
      if (inner[i] !== '.') return null;
      i++;
    }
  }
  return keys.length ? keys : null;
}

function parseScalar(raw) {
  const s = raw.trim();
  if (!s) return undefined;
  if (s.startsWith('"')) {
    try { return JSON.parse(s); } catch { return undefined; }
  }
  if (s.startsWith("'")) {
    const end = s.indexOf("'", 1);
    return end === -1 ? undefined : s.slice(1, end);
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^[+-]?\d+$/.test(s)) return Number(s);
  return undefined;
}

/** Parse config.toml into a nested plain object (skips arrays and multiline strings safely). */
export function parseTomlDocument(text) {
  const root = {};
  let current = root;
  let skipTriple = null;
  const lines = String(text ?? '').split('\n');
  for (let rawLine of lines) {
    if (skipTriple) {
      if (rawLine.includes(skipTriple)) skipTriple = null;
      continue;
    }
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    if (line.startsWith('[') && line.endsWith(']') && !line.startsWith('[[')) {
      const keys = parseTableHeader(line.slice(1, -1));
      if (!keys) continue;
      current = root;
      for (const key of keys) {
        if (!Object.prototype.hasOwnProperty.call(current, key) || typeof current[key] !== 'object' || current[key] === null || Array.isArray(current[key])) {
          current[key] = {};
        }
        current = current[key];
      }
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = parseTomlKey(line.slice(0, eq));
    if (!key) continue;
    const rawValue = line.slice(eq + 1).trim();
    if (rawValue.startsWith('"""') || rawValue.startsWith("'''")) {
      const triple = rawValue.slice(0, 3);
      if (!rawValue.slice(3).includes(triple)) skipTriple = triple;
      continue;
    }
    const value = parseScalar(rawValue);
    if (value !== undefined) current[key] = value;
  }
  return root;
}

export function summarizeModelConfig(configPath) {
  let doc = {};
  try {
    doc = parseTomlDocument(fs.readFileSync(configPath, 'utf8'));
  } catch {}
  const models = {};
  const rawModels = doc.models && typeof doc.models === 'object' ? doc.models : {};
  for (const [alias, spec] of Object.entries(rawModels)) {
    if (!spec || typeof spec !== 'object') continue;
    models[alias] = {
      provider: typeof spec.provider === 'string' ? spec.provider : undefined,
      model: typeof spec.model === 'string' ? spec.model : undefined,
      displayName: typeof spec.display_name === 'string' ? spec.display_name : undefined,
      maxContextSize: typeof spec.max_context_size === 'number' ? spec.max_context_size : undefined,
      defaultEffort: typeof spec.default_effort === 'string' ? spec.default_effort : undefined,
    };
  }
  const providers = {};
  const rawProviders = doc.providers && typeof doc.providers === 'object' ? doc.providers : {};
  for (const [name, spec] of Object.entries(rawProviders)) {
    if (!spec || typeof spec !== 'object') continue;
    const oauth = spec.oauth && typeof spec.oauth === 'object' ? spec.oauth : null;
    providers[name] = {
      type: typeof spec.type === 'string' ? spec.type : undefined,
      baseUrl: typeof spec.base_url === 'string' ? spec.base_url : undefined,
      oauthKey: oauth && typeof oauth.key === 'string' ? oauth.key : undefined,
      oauthHost: oauth && typeof oauth.oauth_host === 'string' ? oauth.oauth_host : undefined,
    };
  }
  return {
    defaultModel: typeof doc.default_model === 'string' ? doc.default_model : undefined,
    defaultEffort:
      doc.thinking && typeof doc.thinking === 'object' && typeof doc.thinking.effort === 'string'
        ? doc.thinking.effort
        : undefined,
    models,
    providers,
  };
}

const OFFICIAL_QUOTA_HOSTS = { 'api.kimi.com': 1, 'api.kimi.ai': 1 };

/**
 * Resolve quota endpoint + credential file for the managed kimi-code provider.
 * Only official Kimi hosts are ever contacted with the OAuth token.
 */
export function resolveQuotaEndpoint(summary, credentialsDir) {
  const managed = summary?.providers?.['managed:kimi-code'];
  const baseUrl = (managed?.baseUrl || 'https://api.kimi.com/coding/v1').replace(/\/+$/, '');
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !OFFICIAL_QUOTA_HOSTS[url.hostname]) return null;

  let oauthKey = managed?.oauthKey || 'oauth/kimi-code';
  // When an explicit oauth_host differs from base_url host, follow the oauth key's own env suffix slot.
  const m = /^oauth\/(kimi-code(?:-env-[0-9a-f]{16})?)$/.exec(oauthKey);
  if (!m) oauthKey = 'oauth/kimi-code';
  const fileName = `${oauthKey.slice('oauth/'.length)}.json`;
  return {
    usagesUrl: `${url.origin}${url.pathname}/usages`,
    origin: url.origin,
    oauthKey,
    credentialPath: `${credentialsDir}/${fileName}`,
  };
}
