# README — Guia real do repositório `lambda-api-next`

## Vagas públicas e histórico do candidato

- `GET /api/jobs` mostra somente abertas por padrão. `status=closed` consulta encerradas; `status=open` explicita o padrão. Outros valores retornam 400. `limit` e `lastKey` paginam dentro do status selecionado, inclusive quando uma página de scan DynamoDB não tem correspondências. `/api/jobs/mine` mantém o histórico da empresa.
- `GET /api/candidates/me/applications?status=open|closed|all` lista exclusivamente as candidaturas da identidade CANDIDATE autenticada (padrão `open`), com título/status atual da vaga e etapa da candidatura. Não aceita uma identidade de candidato enviada pelo cliente. `guid_vaga` preserva a consulta individual existente. Vagas removidas aparecem apenas em `all`, como indisponíveis.
- Vagas encerradas permanecem acessíveis pelo detalhe. Novas candidaturas são rejeitadas com 409; uma condição na transação DynamoDB impede a gravação caso a vaga seja encerrada depois da leitura inicial.

## BI de recrutamento e busca de candidatos

Todas as rotas `GET /api/bi/*` exigem o token Bearer do Supabase e um UUID presente em
`BI_ALLOWED_USER_SUBS`, independentemente do tipo de conta. Configure a lista no
ambiente da API com UUIDs separados por vírgula. Uma lista vazia desativa o acesso.

| Rota | Resultado |
|---|---|
| `/api/bi/access` | `{ data: { allowed: true } }` após autenticação e autorização. |
| `/api/bi/report` | Dashboard agregado. Aceita `vacancy` e `status`. |
| `/api/bi/export.csv` | CSV agregado com os mesmos filtros do dashboard. |
| `/api/bi/filters` | Contagem de perfis e valores disponíveis nos filtros de candidatos. |
| `/api/bi/candidates` | Seis cards por página. Aceita `page`, `text`, `city`, `seniority`, `model`, `contract`, `sector`, `area`, `team`, e parâmetros repetidos `hardSkill` e `softSkill`. |
| `/api/bi/candidates/:id` | Perfil por UUID, com metadados de currículo. |

As respostas JSON de sucesso usam `{ data }`. Os endpoints enviam
`Cache-Control: private, no-store`. Os erros usam o formato padrão da API com
400 para parâmetros inválidos, 401 para sessão ausente ou inválida, 403 para
acesso negado, 404 para perfil inexistente e 503 para dependência obrigatória indisponível.

Configure `AUTH_PROVIDER=supabase`, `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY`
para validação da sessão. Os agregados Auth usam `SUPABASE_SECRET_KEY` ou
`SUPABASE_SERVICE_ROLE_KEY` no servidor. A falta dessa chave ou uma falha na
consulta administrativa deixa os agregados Auth indisponíveis, mantendo as métricas DynamoDB.

O cache de cada fonte tem validade padrão de 180 segundos, ajustável com
`BI_CACHE_TTL_SECONDS`. O relatório informa `generated_at`, `collected_at`
e `sources_collected_at`. O CSV identifica a coleta usada. A função usa os nomes
de tabelas configurados em `JOB_TABLE_NAME`, `CANDIDATE_TABLE_NAME`,
`CANDIDATE_PROFILE_TABLE_NAME` e `USER_TABLE_NAME`, com permissão de
`dynamodb:Scan` para as quatro tabelas efetivas.

No harness, as fontes DynamoDB usam o armazenamento JSON. O launcher autoriza a
identidade fictícia `company` por padrão. Use `BI_ALLOWED_USER_SUBS` para substituir
a lista ou um valor vazio para desativar o BI. Uma base nova inclui **Helena BI Local**
com metadados fictícios de currículo. Para preservar uma base existente, escolha um
novo `HARNESS_DATA_DIR`. A consulta administrativa de Auth fica indisponível nesse modo.

## Envio de e-mail transacional

`POST /api/emails` envia uma mensagem para **um destinatário**, usando SMTP Brevo.
É um endpoint interno entre servidores: exige `Authorization: Bearer <EMAIL_SERVICE_TOKEN>`.
Essa chave é independente dos JWTs de usuários, inclusive COMPANY, e deve permanecer
somente no servidor. O front deve chamar seu próprio backend/BFF, que guarda essa chave.

### Configuração

Use `.env.example` como referência, sem colocar credenciais no Git. Exporte as variáveis
no processo que inicia a API; `npm start` não carrega `.env` automaticamente.

| Variável | Configuração |
| --- | --- |
| `SMTP_HOST` | Padrão: `smtp-relay.brevo.com` |
| `SMTP_PORT` | Padrão: `465`, com TLS desde a conexão; `587` continua disponível com STARTTLS obrigatório |
| `SMTP_USER` | Login SMTP fornecido pela Brevo; obrigatório |
| `SMTP_PASS` | Chave **SMTP** da Brevo, diferente da chave da API HTTP; obrigatória |
| `SMTP_FROM_EMAIL` | Remetente obrigatório; usar `no-reply@clusterjobs.com.br`, validado nos testes de entrega |
| `SMTP_FROM_NAME` | Padrão: `Cluster` |
| `EMAIL_SERVICE_TOKEN` | Chave exclusiva para autorizar este endpoint; obrigatória |

Gere `EMAIL_SERVICE_TOKEN` com pelo menos 32 bytes aleatórios, guarde-a de forma segura
e compartilhe-a apenas com os servidores chamadores. O arquivo local `inf-api-smtp.txt`
é ignorado pelo Git e não é lido pela aplicação.

A conexão valida o certificado TLS e usa limites de 5 segundos para conexão/saudação
e 10 segundos de inatividade do socket. Na Lambda, configure as variáveis no ambiente
e garanta saída de rede para o SMTP. O timeout da função e do gateway deve acomodar
esses tempos de conexão e transmissão. O workflow atual publica código, sem configurar
essas variáveis. A falta de configuração afeta o envio, sem impedir o restante da API de iniciar.

Para alinhar um ambiente existente, configure `SMTP_FROM_EMAIL=no-reply@clusterjobs.com.br`,
`SMTP_PORT=465` e `SMTP_FROM_NAME=Cluster`. Valores definidos no ambiente prevalecem
sobre os padrões do código: publicar a atualização não substitui variáveis já configuradas.
O remetente continua obrigatório, sem endereço de fallback no código.

### Requisição e resposta

Exemplo para um terminal Bash no servidor, com `EMAIL_SERVICE_TOKEN` já configurado:

```bash
curl -X POST http://localhost:3000/api/emails \
  -H "Authorization: Bearer ${EMAIL_SERVICE_TOKEN}" \
  -H 'Content-Type: application/json' \
  -d '{"to":"destinatario@example.com","subject":"Mensagem da ClusterJobs","text":"Olá!","html":"<p>Olá!</p>"}'
```

- `to`: um endereço simples válido, até 254 caracteres; sem nome de exibição ou lista.
- `subject`: texto não vazio de até 200 caracteres, sem quebras de linha; espaços externos são removidos.
- `text` e `html`: strings; pelo menos uma deve ter conteúdo não vazio. Podem ser enviadas juntas.
- Conteúdo combinado limitado a **51200 bytes UTF-8**. O limite HTTP global do Express é 100 KB.
- Campos adicionais são rejeitados, incluindo `from`, anexos, cabeçalhos, CC e CCO.

Após o servidor SMTP aceitar a mensagem, retorna `202`:

```json
{
  "data": {
    "status": "accepted",
    "messageId": "<identificador-da-mensagem>"
  }
}
```

`accepted` confirma apenas o aceite SMTP, **não a entrega na caixa de entrada**.
Não há fila própria, histórico, webhook de entrega ou repetição automática. Uma nova
chamada pode enviar outra mensagem. Em timeout ou falha de conexão após a transmissão,
o aceite pode ser desconhecido; confira os registros transacionais da Brevo antes de repetir.

Erros seguem `{ "message": "..." }`, sem credenciais, conteúdo ou resposta bruta do SMTP:

| Status | Significado |
| --- | --- |
| `400` | Payload inválido ou conteúdo acima de 50 KB |
| `401` | Chave de serviço ausente ou inválida |
| `413` | Requisição acima do limite HTTP global |
| `502` | Rejeição, erro de autenticação ou falha de conexão SMTP |
| `503` | Configuração ausente/inválida ou envio bloqueado no harness local |
| `504` | Timeout SMTP; aceite desconhecido |

Logs registram identificador da requisição, duração e resultado; no sucesso incluem
`messageId`. Não registram destinatário, assunto, corpo ou credenciais.

### Testes

Execute `npm test`. Os testes do endpoint usam Jest/Supertest com transporte SMTP
simulado e não disparam e-mails reais. Cobrem autenticação, validação, limites UTF-8,
aceite, rejeição, timeout, configuração, proteção dos dados e o contrato em `/docs.json`.
O envio real é bloqueado em `HARNESS_MODE=local`.

Em 22/11/2026, foi confirmada a entrega dos testes manuais para Hotmail e Gmail com
`no-reply@clusterjobs.com.br`: texto simples via Python, HTML via SMTP direto e
texto/HTML via Nodemailer na porta 587, além do teste na porta 465 com TLS desde
a conexão e nome `Cluster`, conforme a configuração do Supabase.
As duas portas funcionaram; não foi necessário alterar o formato das mensagens.
Esses testes foram disparos SMTP independentes, não uma validação do endpoint
implantado. A resposta `202 accepted` permanece indicando apenas aceite SMTP.

API REST construída com Express e empacotada com `serverless-http` para execução em AWS Lambda. A aplicação usa DynamoDB (AWS SDK v3) como camada de persistência e organiza a lógica em camadas de controllers, services, utilitários e middlewares reutilizáveis.

## 1) Escopo real do repositório

- Node.js 20.x (compatível com 22.x)
- Quatro tabelas DynamoDB: `Empresas` (`cd_cnpj`), `Usuarios` (`cd_cpf`), `Candidaturas` e `Vagas` (`guid_id`)
- Variáveis de ambiente por tabela; sem elas, a API usa os nomes padrão acima
- Configuração de Supabase Auth ou Amazon Cognito para validação de JWT Bearer nas rotas protegidas

Ele **não** contém o front-end em Next.js. O nome do repositório inclui `next`, mas a base atual é um backend JavaScript/CommonJS com rotas HTTP, controllers e integração com DynamoDB.

```text
src/
├── app.js                  # Instância Express + middlewares globais
├── handler.js              # Adaptador Lambda (exporta handler.lambdaHandler)
├── local.js                # Runner local (node src/local.js)
├── auth/                   # Seleção e validação do provedor de identidade
│   └── accessTokenVerifier.js
├── middleware/             # Middlewares reutilizáveis
│   └── auth.js
├── aws_services/           # Clientes e integrações AWS SDK v3
│   └── dynamoClient.js
├── controllers/            # Controllers com regras HTTP e validação
├── routes/                 # Definições de rotas Express
├── services/               # Regras de negócio / DynamoDB access
├── tests/                  # Testes automatizados
└── utils/                  # Utilitários (erros, responses, paginação, validação)
```

## 4) Comportamento HTTP real da aplicação

### Endpoints fora de `/api`

* `GET /health` → retorna `{ "status": "ok" }`
* `GET /docs` → Swagger UI
* `GET /docs.json` → OpenAPI em JSON
* `POST /mcp` → servidor MCP de leitura **ClusterJobs Vagas**
* `POST /mcp-empresas` → servidor MCP somente leitura **ClusterJobs Empresas**

### MCP ClusterJobs Vagas

O servidor usa Streamable HTTP no endereço HTTPS da aplicação com o caminho `/mcp`. Após a autorização OAuth 2.1 no ClusterJobs, a ferramenta `buscar_vagas` consulta vagas públicas abertas. Aceita `palavra_chave`, `cidade`, `uf` e `modalidade` combináveis. Cidade e UF são as cadastradas na vaga, inclusive para trabalho remoto. A resposta inclui os campos publicados e o link oficial de candidatura. Se houver `proximo_cursor`, repita os mesmos filtros e passe o valor como `cursor` para continuar. Uma página vazia que trouxe cursor ainda pode ter correspondências nas páginas seguintes.

O servidor roda sem estado de sessão e sem exigir streaming nas chamadas de busca. No Lambda, confirme que o API Gateway encaminha `POST /mcp` e `GET /.well-known/oauth-protected-resource/mcp` ao handler e preserva os cabeçalhos MCP, `WWW-Authenticate` e o `Content-Type` da resposta. Para validar o endpoint antes da submissão aos diretórios, conecte a mesma URL ao Claude como conector personalizado e ao Codex como servidor MCP remoto. Consulte a [configuração de OAuth do MCP](docs/MCP_OAUTH.md). A suíte de integração usa dados fictícios e cobre o handler da API Gateway v2.

### MCP ClusterJobs Empresas

Conector separado do ClusterJobs Vagas, somente leitura, em `POST /mcp-empresas` (não `/mcp/empresas`, porque `/mcp` captura os subcaminhos). Tem emissor OAuth próprio em `/oauth/mcp-empresas`, com escopo `empresa:read` (mais `offline_access` e, opcionalmente, `openid`), chaves, cookies, cliente Supabase e armazenamento próprios. Só os client IDs e as contas listados em `MCP_EMPRESAS_OIDC_ALLOWED_SUBJECTS_JSON` conseguem se conectar. Sem essa lista, ou com qualquer configuração incompleta, o endpoint responde 503. Um token de um conector é recusado no outro e na API `/api`.

Em cada `tools/call`, o servidor confere no Supabase Auth Admin que a conta continua `COMPANY` e sem banimento e depois valida o vínculo empresarial (`companyAccessService.context`). Qualquer falha recusa a chamada. Os papéis seguem o site: GESTOR vê todas as vagas da empresa, RECRUTADOR só as dele e LEGADO as do próprio `owner_sub`.

Ferramentas, todas com `readOnlyHint`:

* `listar_minhas_vagas(status=abertas|encerradas|todas, limite, cursor)`: ID, título, status, ciclo, cidade/UF/modalidade, data de criação e candidaturas do ciclo atual.
* `resumo_pipeline(vaga)`: total por etapa (Novos, Entrevista RH, Entrevista Técnica, Proposta, Contratado, Rejeitado), sempre nessa ordem e com zeros, mais o total. Não retorna dados de candidatos.
* `candidatos_da_vaga(vaga, etapa?, limite, cursor)`: ID da candidatura, nome, etapa, data, e-mail, telefone, cidade/UF, senioridade, pretensão salarial e mensagem (até 1000 caracteres). Nunca retorna CPF/documento, data de nascimento, endereço, salário atual, anotações ou CV.

Só o ciclo atual da vaga é considerado (em vaga encerrada, o último ciclo), por isso o resultado pode diferir do quadro, que mostra finalistas de ciclos anteriores. Vaga inexistente, de outra empresa ou fora do alcance do recrutador recebe sempre "Vaga não encontrada ou indisponível.". O limite padrão é 25 e o máximo, 50. O cursor fica atrelado à ferramenta e aos filtros. Os logs de erro registram apenas a ferramenta e o tipo do erro. Variáveis, SQL e passos de infraestrutura estão em [MCP_OAUTH.md](docs/MCP_OAUTH.md#clusterjobs-empresas). No API Gateway, encaminhe `POST /mcp-empresas`, `OPTIONS /mcp-empresas`, `GET /.well-known/oauth-protected-resource/mcp-empresas`, `GET /.well-known/oauth-authorization-server/oauth/mcp-empresas` e `ANY /oauth/mcp-empresas/{proxy+}` ao handler, caso não haja rota `$default`.

### Prefixo principal da API

Todas as rotas de negócio ficam sob **`/api`**.

## 5) Rotas reais expostas

## Variáveis de ambiente

### DynamoDB

```bash
export CANDIDATE_TABLE_NAME=Candidaturas
export COMPANY_TABLE_NAME=Empresas
export USER_TABLE_NAME=Usuarios
export JOB_TABLE_NAME=Vagas
export AWS_REGION=us-east-1
export CV_S3_BUCKET=cluster
```

CV storage uses private S3 objects under `cvs/`. Set `CV_S3_BUCKET=cluster` on the Lambda and grant its execution role `s3:PutObject` and `s3:GetObject` on `arn:aws:s3:::cluster/cvs/*`. Keep S3 Block Public Access enabled. Configure bucket CORS to allow the frontend origin to issue `PUT` requests with the `Content-Type` and `If-None-Match` headers and expose `ETag`. The Lambda checks uploaded object size and content type before saving the CV reference.

### Supabase Auth

Para o front com login Supabase, configure `AUTH_PROVIDER=supabase`, `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY` na Lambda. URL e chave publicável devem pertencer ao mesmo projeto usado pelo front. Não use a service role key para validar requisições.

```bash
export AUTH_PROVIDER=supabase
export SUPABASE_URL=https://<project-ref>.supabase.co
export SUPABASE_PUBLISHABLE_KEY=<publishable-key>
```

`POST /api/jobs` e `GET /api/candidates/by-job-guids` exigem `app_metadata.account_type=COMPANY`.

### Amazon Cognito JWT

> A API usa **`access_token`** como padrão para autorização. O backend **não implementa login/logout/callback**: ele apenas valida o JWT Bearer enviado nas rotas protegidas.

```bash
export AUTH_PROVIDER=cognito
export COGNITO_REGION=us-east-1
export COGNITO_USER_POOL_ID=us-east-1_abc123
export COGNITO_APP_CLIENT_ID=4h57exampleclientid
# opcional: exige que o access_token contenha este scope
export COGNITO_REQUIRED_SCOPE=jobs:write
# opcional: lista CSV de grupos aceitos
export COGNITO_ALLOWED_GROUPS=admins,recruiters
```

### O que é validado no JWT

A validação é feita com `aws-jwt-verify` e cobre, no mínimo:

- assinatura do token
- expiração (`exp`)
- emissor (`iss`)
- uso do token (`token_use=access`)
- `client_id` do app client configurado
- `scope` obrigatório, quando `COGNITO_REQUIRED_SCOPE` estiver configurado
- `cognito:groups`, quando `COGNITO_ALLOWED_GROUPS` estiver configurado

Quando o token é validado com sucesso, a API anexa no request/contexto autenticado:

- `sub`
- `scope` (array)
- `groups`
- `username`
- `clientId`
- `tokenUse`
- `claims` (payload completo validado)

## Executar localmente

1. Instale as dependências:

   ```bash
   npm install
   ```

2. Exporte as variáveis de DynamoDB e do provedor de identidade escolhido.
3. Rode o servidor local:

### `/api/companies`

* `POST /api/companies`
* `GET /api/companies`
* `GET /api/companies/:id`
* `PUT /api/companies/:id`
* `DELETE /api/companies/:id`

**Campo mínimo exigido no create:**

## Autenticação e autorização

### Header esperado

```http
Authorization: Bearer <access_token>
```

### Rotas públicas

As rotas abaixo permanecem públicas para preservar a arquitetura atual e evitar breaking changes desnecessários nos fluxos já usados pelo front:

- `GET /health`
- `GET /docs`
- `GET /docs.json`
- `GET /api/jobs`
- `GET /api/jobs/:id`
- `POST /api/candidates`
- `GET /api/zips/:zip`

#### Decisão sobre `/api/zips`

`/api/zips` permanece pública porque a consulta de CEP é usada no preenchimento de formulários do front e não expõe dados sensíveis. Isso evita exigir autenticação para um lookup utilitário de endereço.

### Rotas protegidas

Todas as demais rotas sob `/api` exigem JWT Bearer válido do Cognito. Exemplos:

- `GET /api/candidates`
- `GET /api/candidates/by-job-guids`
- `GET /api/candidates/:id`
- `PUT /api/candidates/:id`
- `DELETE /api/candidates/:id`
- `POST /api/jobs`
- `PUT /api/jobs/:id`
- `DELETE /api/jobs/:id`
- `POST /api/companies`
- `GET /api/companies`
- `GET /api/users`
- demais operações administrativas sob `/api/companies` e `/api/users`

### Respostas padronizadas de autenticação

#### `401 Unauthorized`

Usado para token ausente, Bearer malformado, token inválido ou expirado.

```json
{
  "message": "Unauthorized",
  "details": {
    "reason": "invalid_token"
  }
}
```

Outros `reason` possíveis:

- `missing_authorization_header`
- `malformed_bearer_token`
- `invalid_token`

#### `403 Forbidden`

Usado quando o token é válido, mas não tem `scope` ou grupo suficiente.

```json
{
  "message": "Forbidden",
  "details": {
    "reason": "insufficient_scope",
    "requiredScope": "jobs:write",
    "scope": ["openid", "jobs:read"]
  }
}
```

Exemplo para grupos:

```json
{
  "message": "Forbidden",
  "details": {
    "reason": "insufficient_group",
    "allowedGroups": ["admins", "recruiters"],
    "groups": ["candidates"]
  }
}
```

## Endpoints

Todos os endpoints são versionados sob `/api`.

* `POST /api/users`
* `GET /api/users`
* `GET /api/users/:id`
* `PUT /api/users/:id`
* `DELETE /api/users/:id`

**Campo mínimo exigido no create:**

### Saúde

* `POST /api/jobs`
* `GET /api/jobs`
* `GET /api/jobs/:id`
* `PUT /api/jobs/:id`
* `DELETE /api/jobs/:id`

**Campo mínimo exigido no create:**

| Método | Rota | Autenticação | Descrição | Body (JSON) |
| --- | --- | --- | --- | --- |
| `POST` | `/` | Pública | Cria um candidato | `{ "fullName": string, "email": string, "guid_id": string, "guid_vaga": string, ... }` |
| `GET` | `/by-job-guids?guid_vaga=...` | JWT | Lista candidaturas por `guid_vaga` (query) | — |
| `GET` | `/` | JWT | Lista candidatos (suporta `limit` e `lastKey`) | — |
| `GET` | `/:id` | JWT | Obtém um candidato | — |
| `PUT` | `/:id` | JWT | Atualiza candidato | Campos parciais |
| `DELETE` | `/:id` | JWT | Remove candidato | — |

### `/api/zips`

* `GET /api/zips/:zip`

Consulta CEP brasileiro e retorna a localização como **string** formatada, encapsulada em `data`.

Exemplo de resposta:

```json
{
  "data": "Rua X - Bairro Y - São Paulo/SP"
}
```

### Empresas (`/api/companies`)

| Método | Rota | Autenticação | Descrição | Body (JSON) |
| --- | --- | --- | --- | --- |
| `POST` | `/` | JWT | Cria empresa | `{ "name": string, "cd_cnpj": string, ... }` |
| `GET` | `/` | JWT | Lista empresas (`limit`, `lastKey`) | — |
| `GET` | `/:id` | JWT | Obtém empresa | — |
| `PUT` | `/:id` | JWT | Atualiza empresa | Campos parciais |
| `DELETE` | `/:id` | JWT | Remove empresa | — |

### Validação de CEP

| Método | Rota | Autenticação | Descrição | Body (JSON) |
| --- | --- | --- | --- | --- |
| `POST` | `/` | JWT | Cria usuário | `{ "username": string, "role": string, "cd_cpf": string, ... }` |
| `GET` | `/` | JWT | Lista usuários (`limit`, `lastKey`) | — |
| `GET` | `/:id` | JWT | Obtém usuário | — |
| `PUT` | `/:id` | JWT | Atualiza usuário | Campos parciais |
| `DELETE` | `/:id` | JWT | Remove usuário | — |

* `12345678`
* `12345-678`

| Método | Rota | Autenticação | Descrição | Body (JSON) |
| --- | --- | --- | --- | --- |
| `POST` | `/` | JWT | Cria vaga | `{ "title": string, "companyId": string, "guid_id": string, ... }` |
| `GET` | `/` | Pública | Lista vagas (`limit`, `lastKey`) | — |
| `GET` | `/:id` | Pública | Obtém vaga | — |
| `PUT` | `/:id` | JWT | Atualiza vaga | Campos parciais |
| `DELETE` | `/:id` | JWT | Remove vaga | — |

## 7) Formato real de resposta

| Método | Rota | Autenticação | Descrição | Body (JSON) |
| --- | --- | --- | --- | --- |
| `GET` | `/:zip` | Pública | Consulta cidade e estado a partir de um CEP brasileiro (8 dígitos, com ou sem hífen) | — |

Respostas de sucesso usam o helper padrão:

```json
{ "data": ... }
```

### Criação

Criações retornam:

* **status `201`**
* body no formato `{ "data": ... }`

### Delete

Deletes retornam:

* **status `204`**
* **sem body**

### Erros

Erros retornam:

```json
{ "message": "..." }
```

ou, quando houver detalhes:

```json
{ "message": "...", "details": { ... } }
```

## 8) CORS real

O middleware global de CORS hoje aplica:

* `Access-Control-Allow-Origin: *`
* `Access-Control-Allow-Methods: GET,POST,PUT,DELETE,OPTIONS`
* `Access-Control-Allow-Headers: Content-Type, Authorization, X-Requested-With`

Requests `OPTIONS` retornam **`204`** diretamente.

> Observação importante: **`PATCH` não está liberado** no CORS e também **não existe rota PATCH**.

## 9) Persistência real no DynamoDB

A persistência é centralizada em `entityServiceFactory.js`.

### Modelo de chave

Todos os registros seguem:

* `pk = <ENTITYTYPE>#<id>` em maiúsculas
* `sk = ENTITY`

Exemplos:

* candidate → `pk = CANDIDATE#<id>`
* company → `pk = COMPANY#<id>`
* user → `pk = USER#<id>`
* job → `pk = JOB#<id>`

### Campos gerados automaticamente

Ao criar um item, o backend acrescenta:

* `id` (UUID, se não vier no payload)
* `entityType`
* `pk`
* `sk`
* `createdAt`
* `updatedAt`

### Update

No update:

* `id` e `entityType` não são sobrescritos pela expressão de update
* `updatedAt` é sempre atualizado
* se nenhum campo válido for enviado, a API apenas retorna o registro atual

## 10) Paginação real

Listagens de CRUD usam:

* `limit` (default `20`, mínimo `1`, máximo `100`)
* `lastKey` (token em Base64URL)

O token recebido em `lastKey` é decodificado; se vier inválido, a API simplesmente ignora o token e segue sem cursor.

Resposta típica de listagem:

```json
{
  "data": {
    "items": [],
    "lastKey": "..."
  }
}
```

**Erros comuns:**

* autenticação/autorização
* integração com Cognito
* front-end em Next.js
* BFF do Next
* rotas `PATCH`
* testes automatizados
* validação avançada de contratos
* acesso por índices secundários (GSI/LSI) para listagens principais

## Paginação

Se você estiver atuando neste código:

## Respostas e erros

- Sucesso padrão: `{ "data": ... }`
- Erros de validação retornam `400` com `{ "message": string, "details": { ... } }`.
- Falhas de autenticação retornam `401`.
- Falhas de autorização retornam `403`.
- Entidades inexistentes retornam `404`.

## Testes

A suíte automatizada usa Jest + Supertest e cobre autenticação Supabase e Cognito, autorização por tipo de conta e as chaves reais das tabelas DynamoDB, incluindo:

- sucesso com token válido
- `401` sem header `Authorization`
- `401` com Bearer malformado
- `401` com token inválido
- `401` com token expirado (mockado)
- `403` por `scope` ou grupo insuficiente
- bypass correto das rotas públicas

Comandos úteis:

```bash
npm test
npm run test:coverage
```

## Deploy na AWS Lambda

1. Garanta que o pacote contenha `src/handler.js` e configure `CANDIDATE_TABLE_NAME`, `COMPANY_TABLE_NAME`, `USER_TABLE_NAME` e `JOB_TABLE_NAME` se os nomes das tabelas diferirem dos padrões.
2. Configure a runtime para **Node.js 22.x** ou superior.
3. Configure `AUTH_PROVIDER=supabase`, `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY` na Lambda que atende à URL do front. Para Cognito, use `AUTH_PROVIDER=cognito`, `COGNITO_REGION`, `COGNITO_USER_POOL_ID` e `COGNITO_APP_CLIENT_ID`.
4. Use qualquer ferramenta de empacotamento (SAM, Serverless Framework, AWS CDK) apontando para `handler.lambdaHandler`.
5. Conceda `dynamodb:PutItem`, `GetItem`, `DeleteItem` e `Scan` na tabela `Vagas`, e `Scan` na tabela `Candidaturas`, além das permissões exigidas pelas outras rotas.
6. O workflow de `develop` atualiza apenas o código, não as variáveis da Lambda. Confira a função, URL, versão, logs no CloudWatch e configuração antes de publicar. Configuração de autenticação ausente retorna `503`, token inválido `401`, provedor indisponível `502` e papel incorreto `403`.

## Harness local com front e back

O modo `dev:local` usa JSON e arquivos locais, com identidades fictícias reconhecidas pelo front e pela API. Para subir tudo, mantenha `front-nex-ats` e `lambda-api-next` em pastas irmãs e execute `npm --prefix ../front-nex-ats run dev:local`. Não exige AWS, Supabase real ou Docker.

Veja [docs/LOCAL_HARNESS.md](docs/LOCAL_HARNESS.md) para dados de exemplo, reset, configuração de portas e testes. As validações de perfil e propriedade continuam ativas; selecione o perfil pela barra amarela no front.

## Perfil reutilizável e candidaturas

A tabela DynamoDB `candidato_perfil` usa chave de partição String `candidato_sub`. Configure `CANDIDATE_PROFILE_TABLE_NAME=candidato_perfil` na Lambda. A chave é derivada exclusivamente do `sub` do token autenticado; os clientes não escolhem a identidade. A tabela existente `Candidaturas` continua usando `guid_id` como chave. Para as novas operações, o papel da Lambda precisa de `dynamodb:GetItem` e `dynamodb:PutItem` nas tabelas `candidato_perfil` e `Candidaturas`, além de `dynamodb:ConditionCheckItem` nas tabelas `candidato_perfil` e `Vagas`; mantenha também as permissões de leitura e atualização já utilizadas. As tabelas devem estar na mesma conta e região da transação.

Rotas de candidato: `GET/PUT /api/candidates/me/profile`, `POST /api/candidates/me/cv-upload`, `GET /api/candidates/me/applications?guid_vaga=<id>` e `POST /api/candidates/applications`. O perfil registra `version`, `lgpdAccepted` e `lgpdAcceptedAt`; novo aceite é obrigatório após 21 dias. O envio exige confirmação de compartilhamento por candidatura. `USE_SAVED_PROFILE` reutiliza os dados e `UPDATE_PROFILE` atualiza o perfil; `profileVersion` protege contra alterações concorrentes. A candidatura usa um UUID estável derivado do `sub` e da vaga, com gravação condicional para impedir duplicidade. Uma transação verifica a vaga aberta e grava perfil e candidatura de forma atômica.

Cada versão nova de CV recebe chave `cvs/{sub}/profile/{uuid}.{ext}`. O upload novo exige o cabeçalho assinado `If-None-Match: *`, que impede sobrescrever um objeto já existente; inclua `If-None-Match` nos cabeçalhos permitidos pelo CORS do bucket. `KEEP` usa o CV do perfil, `REPLACE` atualiza o perfil e a nova candidatura, e `REMOVE` envia a candidatura sem CV sem alterar o perfil. Candidaturas antigas não são associadas automaticamente a contas por nome, documento ou e-mail. A rota antiga `POST /api/candidates` permanece para clientes anteriores, mas passa pelas regras de identidade e unicidade. O harness local simula as operações com JSON e arquivos; não comprova IAM, transações DynamoDB distribuídas nem assinatura S3 real.


## Responsáveis, permissões e publicação

- Hiring Manager atual gerencia a vaga; Recruiter atribuído movimenta candidatos, registra notas e envia e-mails. Outros gestores da empresa consultam, inclusive CVs; recruiters não atribuídos não acessam a vaga.
- Empresa operacional (`EMPRESA#<id>`) precisa configurar `hiring_manager_subs` e `recruiter_subs` com identificadores de membros ativos da mesma empresa, nos papéis GESTOR e RECRUTADOR. As opções e a validação são por identificador, nunca pelo nome apresentado.
- **Preflight antes de publicar:** conferir, somente por acesso administrativo autorizado, os identificadores Auth e os vínculos operacionais de Lucas IA (único Hiring Manager inicial) e Lucas, Joao e Italo (recruiters). Configurar essas listas por identificador em mudança operacional própria. Esta implementação não cria contas, não altera vínculos publicados e não presume que as quatro contas estejam verificadas. Sem configuração, cadastro/edição empresarial retorna 503; consultas existentes permanecem disponíveis.
- Criação empresarial exige `gestor_responsavel_sub` e `recrutador_responsavel_sub`. Edição/PATCH de responsáveis exige `versao_responsaveis` observada (0 para registros antigos). Só o Hiring Manager atual pode trocar responsáveis em vaga aberta. Preenchimento do Recruiter torna-se obrigatório na próxima edição das vagas antigas.
- Trocas geram eventos imutáveis na tabela operacional, com autor, data, anterior/novo e versão. Vaga e evento são escritos na mesma transação; conflito retorna 409. GET `/jobs/:id/responsaveis/historico?before=<versão>` retorna até 20 eventos e `nextCursor`; dados restritos não aparecem nas respostas públicas.
- POST `/jobs/:id/notifications` recebe JWT do usuário, `candidateId`, `ciclo`, `subject`, `text`; autoriza envio independentemente da leitura, resolve destinatário no servidor e envia somente uma mensagem para um endereço. Funciona após encerrar, apenas no ciclo atual. Aceite SMTP não comprova entrega; resultado incerto não tem retry automático.
- O menu ATS do cabeçalho da Empresa oferece Pipeline de candidaturas (`/empresa/candidaturas`) e Relatórios (`/empresa/relatorio`), no desktop e celular.
