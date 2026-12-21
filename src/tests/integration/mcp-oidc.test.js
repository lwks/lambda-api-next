const { execFileSync } = require('node:child_process');
const path = require('node:path');

test('isolated OAuth provider issues and rotates MCP credentials through the HTTP flow', () => {
  expect(() => execFileSync(process.execPath, [
    path.join(__dirname, 'mcp-oidc-flow.cjs'),
  ], { timeout: 20000, stdio: 'pipe' })).not.toThrow();
});
