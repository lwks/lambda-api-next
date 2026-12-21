const { Buffer } = require('node:buffer');

function createMcpOidcAdapter(project, key, request = fetch) {
  const endpoint = new URL('/rest/v1/rpc/clusterjobs_mcp_oauth_store', project);
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (!key.startsWith('sb_secret_')) headers.Authorization = `Bearer ${key}`;

  return class McpOidcAdapter {
    constructor(model) {
      this.model = model;
    }

    async run(operation, id, payload, expiresIn) {
      const res = await request(endpoint, {
        method: 'POST',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        body: JSON.stringify({
          operation, entry_model: this.model, entry_key: id,
          entry_payload: payload, ttl_seconds: expiresIn,
        }),
      });
      if (!res.ok) throw new Error('OAuth store unavailable');
      const data = await res.text();
      return data.length ? JSON.parse(data) : null;
    }

    upsert(id, payload, expiresIn) { return this.run('upsert', id, payload, expiresIn); }
    find(id) { return this.run('find', id); }
    findByUid(uid) { return this.run('findByUid', uid); }
    findByUserCode(code) { return this.run('findByUserCode', code); }
    destroy(id) { return this.run('destroy', id); }
    revokeByGrantId(id) { return this.run('revokeByGrantId', id); }

    async consume(id) {
      if (await this.run('consume', id) !== true) {
        throw new Error('OAuth credential already consumed or expired');
      }
    }
  };
}

function isOpaqueToken(value) {
  return typeof value === 'string' && Buffer.byteLength(value) <= 256 && /^[\w-]+$/.test(value);
}

module.exports = { createMcpOidcAdapter, isOpaqueToken };
