# OAuth do ClusterJobs Vagas

O MCP só aceita tokens de acesso assinados pelo projeto Supabase configurado, com audiência exclusiva da URL canônica do MCP, identificador de cliente cadastrado e a marca `clusterjobs_mcp_access`. As rotas privadas da API REST e os fluxos de sessão do site recusam credenciais delegadas. O acesso normal ao catálogo público REST segue o contrato atual.

## Configuração

| Local | Variável | Valor |
| --- | --- | --- |
| API | `SUPABASE_URL` | URL raiz HTTPS do projeto, sem `/auth/v1`. |
| API | `MCP_PUBLIC_URL` | URL HTTPS exata, por exemplo `https://mcp.clusterjobs.com.br/mcp`. |
| API | `MCP_OAUTH_CLIENT_IDS` | UUIDs dos clientes OAuth aprovados, separados por vírgula. |
| Frontend | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Configuração de login existente do mesmo projeto. |
| Frontend | `MCP_OAUTH_CONSENT_ORIGIN` | Origem HTTPS exata do site de consentimento, por exemplo `https://clusterjobs.com.br`, sem barra final. |
| Frontend | `MCP_OAUTH_CLIENTS` | Objeto JSON indexado pelos mesmos UUIDs, cada um com `name` e `redirectUris`. |

No Supabase, revise o projeto e suas permissões antes de habilitar OAuth 2.1. Configure a Site URL para a origem de consentimento e o caminho `/oauth/consent`. Registre clientes fixos e mantenha o registro dinâmico desligado. Cada URL de retorno é exclusiva de um cliente no projeto. Use a URL exata indicada pelo Claude e pelo Codex. Para um conector personalizado do Claude, confira `https://claude.ai/api/mcp/auth_callback` em sua configuração. Para o Codex local, configure uma porta e use a URL de retorno indicada pelo CLI, incluindo host, porta e caminho. Um plugin público da OpenAI tem seu próprio cliente e callback de portal. O frontend aceita callbacks HTTPS e HTTP de loopback com porta explícita cadastrada.

Configure os clientes para pedir `openid` e, se necessário para renovação, `offline_access`. O consentimento recusa pedidos de `profile`, `email` ou `phone`. Se um cliente usar por padrão todos os escopos do servidor OIDC, confirme que sua configuração permite definir apenas os escopos do piloto antes de validar esse cliente. Esses escopos OAuth cuidam de login e renovação. As ações disponíveis seguem o contrato de consulta somente leitura do MCP.

## Hook do token de acesso

Use um Custom Access Token Hook do Supabase. Se já houver um hook, revise e integre a regra nele, preservando outras transformações e permissões. No exemplo, substitua os UUIDs e a audiência pelos valores cadastrados. O evento do Supabase informa o cliente OAuth. No retorno do hook, preserve as claims originais e adicione a audiência exclusiva e a marca de uso MCP só para os clientes da lista.

```sql
create function public.clusterjobs_mcp_access_token_hook(event jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  claims jsonb := event -> 'claims';
  oauth_client text := coalesce(event ->> 'client_id', claims ->> 'client_id');
begin
  if oauth_client in ('<uuid-do-cliente-claude>', '<uuid-do-cliente-codex>') then
    claims := claims || jsonb_build_object(
      'aud', 'https://mcp.clusterjobs.com.br/mcp',
      'client_id', oauth_client,
      'clusterjobs_mcp_access', true
    );
    event := jsonb_set(event, '{claims}', claims);
  end if;
  return event;
end;
$$;

revoke execute on function public.clusterjobs_mcp_access_token_hook(jsonb) from public, anon, authenticated;
grant execute on function public.clusterjobs_mcp_access_token_hook(jsonb) to supabase_auth_admin;
```

Siga a [configuração do hook e das permissões](https://supabase.com/docs/guides/auth/auth-hooks/custom-access-token-hook). A assinatura precisa usar a chave assimétrica do projeto e seu JWKS ativo sob `/auth/v1/.well-known/jwks.json`. O emissor deve ser a URL exata do projeto acrescida de `/auth/v1`. Verifique a descoberta de servidor de autorização e o fallback OpenID no projeto com cada cliente.

## Isolamento e validação antes da ativação

- Inventarie as APIs Data, Storage e Auth, as funções RPC, os buckets e as permissões antes de autorizar clientes. Revise as políticas RLS em tabelas e Storage para excluir os clientes MCP dos dados privados e das gravações. Se necessário, use políticas restritivas para que concessões permissivas anteriores não permitam acesso delegado. Valide também o efeito do token OAuth nos endpoints Auth do mesmo projeto. [Isolamento de clientes OAuth com RLS](https://supabase.com/docs/guides/auth/oauth-server/token-security).
- Com uma conta de teste, verifique que login direto, renovação e fluxos existentes continuam funcionando. Valide aprovação, recusa, retorno do login e conexão do Claude e do Codex com clientes fixos.
- Teste emissão e renovação com os dois clientes. Confira que o access token traz `iss`, `aud`, `sub`, `exp`, `client_id` e `clusterjobs_mcp_access` corretos sem registrar o token. Confirme que sessão direta, ID token e credenciais de outro projeto, cliente e recurso são recusados pelo MCP. Na API REST privada e nas APIs Supabase de dados, Storage e Auth, teste que o token delegado não obtém acesso privado nem permissão de escrita.
- Verifique que a descoberta pública RFC 9728 aponta para o emissor correto e o MCP responde `401` com `WWW-Authenticate` antes da conexão. Depois da autorização, valide resultados equivalentes da ferramenta com o catálogo do piloto nas duas plataformas.
