import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseTomlDocument, summarizeModelConfig, resolveQuotaEndpoint } from '../runtime/config-toml.mjs';
import { makeTempDir } from './helpers.mjs';

test('parseTomlDocument handles quoted alias keys, comments and strings', () => {
  const doc = parseTomlDocument(`
default_model = "kimi-code/k3.2-flash" # inline comment

[providers."managed:kimi-code"]
base_url = "https://api.kimi.com/coding/v1"
type = "kimi"
api_key = "secret-should-not-leak"

[providers."managed:kimi-code".oauth]
storage = "file"
key = "oauth/kimi-code"

[models."kimi-code/k3.2-flash"]
provider = "managed:kimi-code"
model = "k3.2-flash"
max_context_size = 1048576
display_name = "K3.2 Flash"
`);
  assert.equal(doc.default_model, 'kimi-code/k3.2-flash');
  assert.equal(doc.models['kimi-code/k3.2-flash'].max_context_size, 1048576);
  assert.equal(doc.providers['managed:kimi-code'].api_key, 'secret-should-not-leak');
});

test('summarizeModelConfig never exposes api_key and resolveQuotaEndpoint guards official hosts', () => {
  const tmp = makeTempDir();
  try {
    const configPath = path.join(tmp.dir, 'config.toml');
    fs.writeFileSync(configPath, `
default_model = "kimi-code/k3.2-flash"
[providers."managed:kimi-code"]
base_url = "https://api.kimi.com/coding/v1"
api_key = "sk-topsecret"
[providers."managed:kimi-code".oauth]
key = "oauth/kimi-code"
[models."kimi-code/k3.2-flash"]
provider = "managed:kimi-code"
display_name = "K3.2 Flash"
`);
    const summary = summarizeModelConfig(configPath);
    assert.equal(summary.models['kimi-code/k3.2-flash'].displayName, 'K3.2 Flash');
    assert.ok(!JSON.stringify(summary).includes('sk-topsecret'), 'api_key must never enter summary');

    const endpoint = resolveQuotaEndpoint(summary, '/cred');
    assert.equal(endpoint.usagesUrl, 'https://api.kimi.com/coding/v1/usages');
    assert.equal(endpoint.credentialPath, '/cred/kimi-code.json');

    // Non-official proxy host must never receive the OAuth bearer token.
    const evil = { ...summary, providers: { 'managed:kimi-code': { baseUrl: 'https://evil.example.com/coding/v1' } } };
    assert.equal(resolveQuotaEndpoint(evil, '/cred'), null);
  } finally {
    tmp.cleanup();
  }
});
