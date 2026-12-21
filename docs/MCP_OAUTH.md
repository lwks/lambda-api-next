# OAuth do ClusterJobs Vagas

Claude e Codex autenticam via OAuth no emissor privado do MCP. O Supabase
continua sendo o provedor de login do site e do consentimento inicial, com um
cliente confidencial de primeira parte. O backend troca o código do Supabase no
servidor e descarta os tokens upstream após validar a identidade. Credenciais do
MCP são limitadas à busca de vagas e não servem como sessão do Supabase ou do ATS.

## Configuração

- `MCP_PUBLIC_URL`: URL HTTPS do endpoint `/mcp`, sem barra final.
- `MCP_OIDC_CLIENTS_JSON`: objeto JSON indexado por ID de cliente OAuth público,
  com arrays de URLs de retorno exatas. Use os clientes independentes do Claude
  e do Codex. Exemplo de valores: `https://claude.ai/api/mcp/auth_callback` e a
  URL de loopback com a porta fixa e o caminho informados pelo Codex.
- `MCP_OIDC_ALLOWED_SUBJECTS_JSON`: opcional. Objeto JSON indexado pelo ID do
  cliente com arrays de IDs das contas de teste. Uma chave com array vazio
  bloqueia esse cliente. Um cliente sem chave usa as contas autenticadas do site.
- `MCP_OIDC_JWKS`: JWKS privado com chave de assinatura EC P-256 e `kid` único.
  `MCP_OIDC_COOKIE_KEYS`: chaves aleatórias base64url de pelo menos 32 bytes,
  separadas por vírgula. Para girar as chaves, mantenha as chaves anteriores
  durante a janela de validação e coloque a mais nova primeiro.
- `SUPABASE_URL`, `SUPABASE_SECRET_KEY`: URL e credencial server-side do projeto
  atual. Também se aceita `SUPABASE_SERVICE_ROLE_KEY` quando a credencial é legada.
- `MCP_SUPABASE_CLIENT_ID`, `MCP_SUPABASE_CLIENT_SECRET`: cliente fixo
  confidencial do Supabase Auth, com `client_secret_post` e URL de retorno
  `<origem HTTPS da API>/oauth/mcp/supabase/callback`.

Mantenha o registro dinâmico desligado. No front, configure
`MCP_OAUTH_CONSENT_ORIGIN` e restrinja `MCP_OAUTH_CLIENTS` ao cliente confidencial
interno e ao seu callback HTTPS. O login e a tela de consentimento do site
continuam com a configuração Next/Supabase existente. O emissor MCP abre um
segundo consentimento para identificar a aplicação externa e a permissão de
consulta, especialmente se solicitar renovação. Solicite `jobs:read` para a
busca e `offline_access` para a renovação. O escopo `openid` é opcional para os
clientes que precisam de um ID token, emitido pelo próprio provedor MCP.

Execute [mcp-oauth-store.sql](./mcp-oauth-store.sql) no projeto. A tabela privada
usa RLS e uma RPC executável apenas pela credencial de serviço da Lambda entre
os roles de API. O adapter aplica expiração de cada registro nas leituras e
remove registros expirados em lotes durante gravações.

O servidor anuncia o emissor `<origem HTTPS da API>/oauth/mcp` em
`/.well-known/oauth-protected-resource/mcp`. O documento RFC 8414 fica em
`/.well-known/oauth-authorization-server/oauth/mcp`. Os clientes podem usar
também `/oauth/mcp/.well-known/openid-configuration`.

## Transição, verificação e retorno

1. Faça a migração SQL, registre o cliente Supabase **confidencial** e publique
   a allowlist desse cliente no front. Configure os segredos no backend e
   implante o emissor isolado. O MCP responde 503 com configuração incompleta.
2. Revogue somente as concessões e sessões dos clientes públicos antigos no
   Supabase e desative esses clientes para impedir emissão ou renovação de
   credenciais legadas. Confirme que um token antigo não consulta dados da
   conta. A ação é específica aos clientes do MCP, sem rotação global.
3. Confira os metadados do provedor e o 401 sem token. Reconecte Claude e Codex
   com os mesmos IDs públicos configurados no **novo emissor** e rode
   `buscar_vagas`. Verifique o fluxo com os dois consentimentos, retorno
   seguro, código de uso único, PKCE e renovação.
4. Confirme que o bearer MCP válido no `/mcp` é recusado na API privada do ATS e
   nos endpoints de conta, dados e Storage do Supabase. Verifique novamente
   com o token renovado. O login direto com uma conta de teste deve seguir
   acessando a própria conta e o perfil ATS.
5. Se o emissor isolado falhar durante a migração, interrompa o MCP até a
   correção. Mantenha os clientes Supabase legados desativados. O login direto e
   a API ATS não dependem do estado do emissor MCP.

Referências: [OAuth e MCP](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization),
[oidc-provider](https://oidc-provider.dev/) e
[Supabase Auth OAuth 2.1](https://supabase.com/docs/guides/auth/oauth-server).
