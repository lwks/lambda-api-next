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

## ClusterJobs Empresas

Conector MCP separado, somente leitura, para empresas consultarem as próprias
vagas e candidaturas. Roda na mesma Lambda com um **emissor OAuth independente**
em `/oauth/mcp-empresas`: instância própria do oidc-provider, JWKS, chaves e
nomes de cookie (`_cje_session`, `_cje_interaction`, `_cje_interaction_resume`
e `__Host-cje_mcp_upstream_*`), cliente confidencial Supabase e armazenamento
próprios. O escopo é `empresa:read`, com `offline_access` para renovação e
`openid` opcional. Um token do Vagas é recusado em `/mcp-empresas`, um token
do Empresas é recusado em `/mcp`, e nenhum deles serve como sessão da API `/api`.
A configuração do Vagas não muda.

### Variáveis

- `MCP_EMPRESAS_PUBLIC_URL`: URL HTTPS do endpoint, obrigatoriamente com o
  caminho `/mcp-empresas` e sem barra final.
- `MCP_EMPRESAS_OIDC_CLIENTS_JSON`: objeto JSON indexado por ID de cliente OAuth
  público (UUID), com arrays de URLs de retorno exatas. Os IDs precisam ser
  diferentes dos de `MCP_OIDC_CLIENTS_JSON`: o Claude recebe um novo client ID.
- `MCP_EMPRESAS_OIDC_ALLOWED_SUBJECTS_JSON`: **obrigatória**. Objeto JSON com uma
  chave para cada cliente e o array de IDs (UUID) das contas Supabase liberadas.
  Cliente sem chave, variável ausente ou JSON inválido deixa a configuração
  inválida e o MCP responde 503. Array vazio bloqueia o cliente.
- `MCP_EMPRESAS_OIDC_JWKS`: JWKS privado com chave EC P-256 e `kid` único,
  diferente da chave do Vagas.
- `MCP_EMPRESAS_OIDC_COOKIE_KEYS`: chaves base64url de pelo menos 32 bytes,
  separadas por vírgula, diferentes das chaves do Vagas.
- `MCP_EMPRESAS_SUPABASE_CLIENT_ID`, `MCP_EMPRESAS_SUPABASE_CLIENT_SECRET`: novo
  cliente confidencial do Supabase Auth, com `client_secret_post` e URL de
  retorno `<origem HTTPS da API>/oauth/mcp-empresas/supabase/callback`. Não
  reaproveite o cliente do Vagas.
- `SUPABASE_URL` e `SUPABASE_SECRET_KEY` (ou `SUPABASE_SERVICE_ROLE_KEY`) são
  compartilhadas: servem ao armazenamento e à consulta ao Auth Admin.

A configuração é recusada (503) se qualquer client ID, cliente Supabase, chave
de cookie ou chave privada do JWKS coincidir com os do Vagas, ou se as variáveis
do Vagas presentes estiverem ilegíveis.

### Armazenamento

Execute [mcp-empresas-oauth-store.sql](./mcp-empresas-oauth-store.sql) no projeto
Supabase. Ele cria o schema `mcp_empresas_oauth_private`, com RLS, e a RPC
`public.clusterjobs_mcp_empresas_oauth_store`, executável apenas pelo
`service_role`. O comportamento é o mesmo do armazenamento do Vagas, em tabela
separada.

### Rotas

- `POST /mcp-empresas`: servidor MCP (Streamable HTTP, sem sessão). Sem token,
  401 com `WWW-Authenticate` apontando para
  `/.well-known/oauth-protected-resource/mcp-empresas` e `scope="empresa:read"`.
- `GET /.well-known/oauth-protected-resource/mcp-empresas`: metadados do recurso.
- `GET /.well-known/oauth-authorization-server/oauth/mcp-empresas`: documento
  RFC 8414. Também há `/oauth/mcp-empresas/.well-known/openid-configuration`.
- `/oauth/mcp-empresas/*`: `authorize`, `token`, `jwks`, `interaction`,
  `supabase/callback` e revogação.

### Controle de acesso

- No login, o emissor aceita apenas contas cujo JWT Supabase verificado traga
  `app_metadata.account_type = COMPANY` e que estejam na lista do cliente.
- Em cada `tools/call`, consulta `GET /auth/v1/admin/users/{sub}` com a chave de
  serviço e exige `COMPANY` sem banimento. Conta inexistente, erro ou timeout
  (5 s) recusam a chamada. Em seguida, `companyAccessService.context` recusa
  vínculo inativo e empresa inativa.
- O consentimento mostra "Conectar ClusterJobs Empresas". No front, o cliente
  confidencial do Empresas entra em `MCP_OAUTH_CLIENTS` com
  `"connector": "empresas"`.

### Passos de infraestrutura

1. Supabase: execute `mcp-empresas-oauth-store.sql` e registre o novo cliente
   OAuth confidencial com o callback acima.
2. Front em produção: inclua esse cliente em `MCP_OAUTH_CLIENTS` com
   `"connector": "empresas"` e o mesmo callback.
3. Lambda: configure as variáveis `MCP_EMPRESAS_*` (gere JWKS e chaves de cookie
   novos) e a lista de contas liberadas.
4. API Gateway: se não houver rota `$default`, encaminhe `POST /mcp-empresas`,
   `OPTIONS /mcp-empresas`, `GET /.well-known/oauth-protected-resource/mcp-empresas`,
   `GET /.well-known/oauth-authorization-server/oauth/mcp-empresas` e
   `ANY /oauth/mcp-empresas/{proxy+}` ao handler.
5. Claude: cadastre um novo client ID e o callback, e conecte a URL
   `<origem HTTPS da API>/mcp-empresas`.
6. Verifique os metadados, o 401 sem token, o fluxo com os dois consentimentos,
   as três ferramentas com uma conta liberada e a recusa de token do Vagas no
   Empresas (e vice-versa) e na API `/api`.

Referências: [OAuth e MCP](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization),
[oidc-provider](https://oidc-provider.dev/) e
[Supabase Auth OAuth 2.1](https://supabase.com/docs/guides/auth/oauth-server).
