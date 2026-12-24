const { execFileSync } = require('node:child_process');
const path = require('node:path');

test('ClusterJobs Empresas OAuth issuer runs beside Vagas and keeps tokens apart', () => {
  expect(() => execFileSync(process.execPath, [
    path.join(__dirname, 'mcp-empresas-oidc-flow.cjs'),
  ], { timeout: 30000, stdio: 'pipe' })).not.toThrow();
});
