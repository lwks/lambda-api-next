# Guia do Front-end (NEX ATS) 

## Equipe do workspace

- Antes de iniciar planejamento ou implementação, confira branch e `git status`. Em `develop` ou `main`, avise o usuário e aguarde resposta humana antes de continuar.
- Diretório de trabalho: antes de validar ou executar comandos, anote o diretório em que começou. Prefira não trocar de pasta: use caminhos absolutos, `npm --prefix`, `git -C` ou `Push-Location`/`Pop-Location`. Se precisar navegar entre pastas, volte ao diretório inicial ao terminar, inclusive após falhas, e não encerre a tarefa em outro caminho.
- Abra a pasta pai no Codex e siga `../AGENTS.md`, cuja fonte versionada é `../front-nex-ats/docs/AGENTS.parent.md`. A equipe e a instalação estão em `../front-nex-ats/docs/codex/README.md`; os TOMLs dessa pasta são a fonte única para `../.codex/`.
- No Plan mode, toda feature ou bug concreto passa por PM → Tech Lead antes do plano final, com parecer breve se simples. Ambos apenas analisam; dúvidas e revisões de critérios passam pelo coordenador ao usuário quando necessário. Conversas genéricas sobre agentes não acionam o fluxo. Na implementação simples, Dev → QA; na complexa, use a análise já feita e siga Dev → QA → revisão final do Tech Lead. Sem plano prévio, PM → Tech Lead precedem o Dev na implementação complexa. Somente o coordenador cria subtarefas.
- Durante a validação, somente QA controla os processos do harness, após autorização humana explícita repassada pelo coordenador para os comandos e alcance concedidos. Reset exige autorização explícita própria. Sem autorização, continue verificações permitidas e registre a validação do harness como pendente.

Este documento foi criado para facilitar o trabalho de agentes (Codex) e desenvolvedores no repositório **backend**, explicando de forma prática como o front-end atual funciona, quais telas existem, quais contratos de integração já estão sendo usados e quais flexibilidades de payload/resposta o front já implementa.

> Objetivo: permitir que o backend exponha respostas compatíveis com o front sem precisar deduzir comportamento pela UI.

---

## 1) Visão geral do projeto

- Projeto: **NEX People Solutions / NexJob**.
- Tipo: aplicação web em **Next.js (App Router)**.
- Função principal: publicar vagas e receber candidaturas.
- Linguagem: TypeScript.
- UI: Tailwind + componentes baseados em Radix/ShadCN.

### Stack relevante

- Next.js `16.x`
- React `19.x`
- `fetch` nativo do Next (server/client)
- `lucide-react` para ícones
- API consumida via `NEXT_PUBLIC_API_BASE_URL` (com fallback default no código)

---

## 2) Rotas de tela (front-end)

### `/` — Listagem de vagas

**Comportamento**
- Busca vagas no backend (`GET /jobs` no base URL configurado).
- Renderiza cards com:
  - título
  - empresa
  - localização
  - tipo de trabalho/contratação
  - resumo/descrição
- Ao clicar em “Ver mais”, abre modal com detalhes e botão “Candidatar-se”.

**Regra de candidatura**
- Se API retornar link externo de candidatura (`applyUrl` e variantes), botão abre link externo.
- Caso contrário, fallback para rota interna: `/candidaturas?vaga=<id>`.

---

### `/candidaturas` — Onboarding do candidato (multi-step)

Fluxo em **4 etapas**:
1. Dados pessoais
2. Dados profissionais
3. Upload de currículo (PDF)
4. Interesses profissionais

Ao finalizar:
- Monta payload com dados do candidato.
- Gera `guid_id` no front (`crypto.randomUUID`).
- Preenche `cd_cnpj` com valor aleatório (placeholder temporário no front).
- Envia `POST /api/candidates` (proxy interno do Next), que repassa para backend.

---

### `/jobs/create` — Criação de vaga

Formulário para criação de vaga com validações client-side:
- título mínimo
- descrição mínima
- faixa salarial válida
- CEP com consulta para preencher cidade/estado

Ao salvar:
- Monta payload padronizado para vaga.
- Gera `guid_id` no front.
- Define `status: "Aberto"`.
- Envia `POST /api/jobs` (proxy interno do Next), que repassa para backend.

---

### `/empresa/candidaturas` — Pipeline visual (mock)

- Tela de board Kanban para candidaturas por etapa.
- Atualmente alimentada por **dados mockados locais** (sem integração real).
- Útil como referência de UX para futuras rotas de empresa e movimentação de status.

---

## 3) Endpoints que o front usa hoje

## 3.1 Endpoints diretos ao backend

Base URL: `NEXT_PUBLIC_API_BASE_URL` (se não existir, usa fallback interno no `config.ts`).

- `GET {BASE}/jobs` — listagem de vagas.
- `GET {BASE}/zips/:zip` — consulta CEP (em alguns cenários, via proxy).
- (existe configuração para users/candidates/applications, mas nem tudo está ativo em tela).

## 3.2 Endpoints proxy internos do Next (BFF leve)

Esses endpoints existem no front para contornar CORS, padronizar cabeçalhos e repassar resposta do backend:

- `POST /api/jobs` → repassa para `{BASE}/jobs`
- `POST /api/candidates` → repassa para `{BASE}/candidates`
- `GET /api/zips/:zip` → repassa para `{BASE}/zips/:zip`
- `OPTIONS` em rotas `/api/*` respondem CORS com status `204`

### CORS no front

- `Access-Control-Allow-Origin: *`
- `Access-Control-Allow-Methods: GET,POST,PUT,PATCH,DELETE,OPTIONS`
- `Access-Control-Allow-Headers: Content-Type, Authorization`

---

## 4) Contratos de payload enviados pelo front

## 4.1 Payload de criação de candidato (`POST /candidates`)

Campos enviados (payload principal):

- `nome: string`
- `documento: string` (CPF ou RG sem máscara)
- `localResidencia: string` (CEP com 8 dígitos)
- `endereco: string`
- `contatoCel: string` (telefone sem máscara)
- `contato: string` (email)
- `lgpdAccepted: boolean` (esperado `true`)
- `experiencia: string`
- `industria: string`
- `salario: string`
- `cargoInteresse: string`
- `industriaInteresse: string`
- `cargoInteresseDetalhado: string`
- `tipoTrabalho: string`
- `tipoContratacao: string`
- `compartilhamentoAccepted: boolean` (esperado `true`)

Campos complementares adicionados pelo front:
- `guid_id: string` (UUID gerado no client)
- `cd_cnpj: string` (placeholder aleatório de 14 dígitos, temporário)

### Observações para backend

- O front bloqueia submit se dados obrigatórios estiverem faltando.
- Se backend exigir campos extras, ideal manter como opcionais inicialmente para evitar quebra.
- Backend deve tolerar strings simples e não depender de enums estritos neste momento.

---

## 4.2 Payload de criação de vaga (`POST /jobs`)

Estrutura enviada:

- `titulo: string`
- `descricao: string` (HTML/texto rico do editor)
- `cargo: string` (`estagiario|analista|coordenador|gerente|diretor`)
- `nivel: string` (`jr|pl|sr|esp`) — pode vir vazio dependendo do cargo
- `localizacao: string` (CEP)
- `modelo_trabalho: string`
- `publicada_em: string` (`YYYY-MM-DD`)
- `formato_contratacao: string` (`pj|integral|temporario|meio_periodo`)
- `exibir_salario: boolean`
- `guid_id: string`
- `status: string` (fixo atual: `"Aberto"`)
- `cidade: string`
- `estado: string`
- `skills: string[]`
- `beneficios: string[]`
- `orcamento: { valor_inicial: number; valor_final: number }`

### Observações para backend

- `skills` e `beneficios` são montados por split de texto (vírgula/quebra de linha).
- `descricao` pode conter HTML.
- Salário pode ser `0` se usuário não preencher adequadamente (front tenta validar, mas backend deve revalidar).

---

## 5) Formatos de resposta tolerados pela listagem de vagas

A listagem de vagas do front é **resiliente** e tenta normalizar diferentes formatos de API.

## 5.1 Coleções aceitas

O front tenta encontrar array de vagas em:

- payload direto `[]`
- `items`
- `results`
- `data`
- `vagas`
- `jobs`
- `content`

Além disso, tenta procurar recursivamente em objetos aninhados.

## 5.2 Campos aceitos por vaga (sinônimos)

Para reduzir fricção, o front aceita múltiplos nomes para o mesmo dado.

### ID
- `id`, `slug`, `codigo`, `uuid`, `guid_id`, `pk`

### Título
- `titulo`, `title`, `nome`

### Empresa
- `company`, `empresa`, `nome_empresa`, `companyId`

### Localização
- `cidade/city` + `estado/uf/state`
- fallback: `localizacao/location`

### Tipo de trabalho/contratação
- `workType`, `tipoTrabalho`, `modalidade`, `tipoContratacao`, `tipo_contratacao`, `modelo_trabalho`, `regime`, `jornada`, `nivel`

### Descrição
- `descricao`, `description`, `resumo`, `summary`

### Link de candidatura
- `applyUrl`, `apply_url`, `link`, `linkCandidatura`, `candidatura_url`, `candidatura_link`

### Dados extras da empresa (modal)
- segmento: `segmento|segment|setor|sector`
- ramo/indústria: `ramo_atuacao|ramoAtuacao|industry|area_atuacao`
- site: `site|website`
- site empresa: `site_empresa|siteEmpresa|companyWebsite`
- e-mail contato: `email|contactEmail|email_contato|contato_email`


## 6) Comportamento da integração de CEP (`/zips/:zip`)

O front espera consultar CEP com 8 dígitos e aceita respostas flexíveis:

Campos entendidos:
- `logradouro|street|address`
- `bairro|neighborhood`
- `localidade|cidade|city`
- `uf|estado|state`
- `cep`

Também aceita payload aninhado em `data`.

### Códigos esperados

- `400` para CEP inválido
- `404` para CEP não encontrado
- `5xx` para falha externa/interna

---

## 7) Validações de front importantes para o backend conhecer

## 7.1 Candidato

- Nome: espera nome completo (>= 2 palavras).
- Documento:
  - aceita CPF (11 dígitos + validação de dígito verificador)
  - ou RG (7 a 10 dígitos)
- Email: regex simples.
- Telefone celular: 10 a 11 dígitos.
- CEP: 8 dígitos + tentativa de preencher cidade/estado.
- Consentimentos (`lgpdAccepted` e `compartilhamentoAccepted`) devem ser `true`.

## 7.2 Vaga

- Título mínimo: 5 chars.
- Descrição mínima: 30 chars (texto limpo sem tags).
- CEP obrigatório e validado com lookup.
- Faixa salarial com validação numérica e relação entre inicial/final.

> Mesmo com validações de front, o backend deve manter validações próprias (fonte de verdade).

---

## 8) Estado atual de maturidade (o que já está em produção de código)

- Integração real ativa:
  - listagem de vagas
  - criação de vaga
  - criação de candidato
  - consulta de CEP
- Funcionalidades ainda mockadas/parciais:
  - board completo de candidaturas da empresa
  - parte de gestão de usuários/empresas
  - vínculo real candidato↔vaga↔empresa em algumas telas

---

## 9) Recomendações práticas para o backend (prioridade alta)

1. **Manter compatibilidade com os campos já enviados pelo front** em `/jobs` e `/candidates`.
2. **Retornar mensagens de erro claras** em JSON (`message`, `error` ou `detail`) — o front já tenta ler esses campos.
3. **Garantir CORS** para ambientes sem proxy (quando front consumir direto).
4. **Padronizar paginação** em listagens (`limit`, `lastKey`) sem quebrar `GET /jobs` simples.
5. **Documentar contrato canônico** e, se possível, manter aliases temporários para transição.
6. **Evitar exigir campos não presentes na UI atual** até existir campo no front.

---

## 10) Variáveis de ambiente relevantes para integração

---

## 11) Resumo executivo para agentes no backend

Se você (Codex) estiver trabalhando no backend para atender este front:

- Priorize funcionamento de:
  - `GET /api/jobs`
  - `POST /api/jobs`
  - `POST /api/candidates`
  - `GET /api/zips/:zip`
- Aceite payloads com nomenclatura atual do front (snake_case PT-BR em boa parte).
- Retorne erros com JSON simples e mensagem legível.
- Em `GET /jobs`, pode retornar coleção em `data` ou array direto (front suporta ambos).
- Sempre que possível inclua `cidade` e `estado` para melhorar exibição de localização.


## Harness local (atual)

Esta seção complementa o guia histórico de contratos acima. O pipeline do front atual já integra os endpoints de candidaturas, status, anotações e CV.

- Antes de executar o harness local, inclusive `dev:local`, `test:e2e:local`, `local:doctor`, `local:reset` ou o launcher diretamente, peça autorização humana explícita e aguarde a resposta. Um pedido genérico de implementação ou validação não autoriza seu início. Sem autorização, registre a validação local como pendente.
- Leia `docs/LOCAL_HARNESS.md`. O launcher completo está no repositório irmão `../front-nex-ats`: `npm --prefix ../front-nex-ats run dev:local`.
- `npm run dev:local` aqui sobe apenas a API com armazenamento local e requer o simulador de autenticação rodando no front.
- O modo local troca DynamoDB por JSON e S3 por arquivos; nunca remova guards para resolver problemas de navegação. Os perfis são `company`/`COMPANY` e `candidate`/`CANDIDATE`.
- Preserve o bloqueio de modo local no Lambda handler e em produção. Dados locais ficam em `.harness/`, ignorado pelo Git.
- Execute `npm test` antes de concluir mudanças. Após autorização humana explícita, valide a integração dos dois projetos com `npm --prefix ../front-nex-ats run test:e2e:local` (serviços Next parados antes).

## Autenticação AWS para desenvolvimento local

- O harness (`npm run dev:local`) usa JSON local e não consulta a AWS. Para acessar recursos AWS, suba a API normal com `npm.cmd start` ou `node src/local.js`.
- Use AWS CLI v2. O fluxo `aws login` requer a versão 2.32.0 ou superior. No Windows, instale para o usuário atual pelo instalador oficial: <https://awscli.amazonaws.com/AWSCLIV2-User.msi>; confirme com `aws --version`.
- Se `aws login` informar que o perfil `default` já contém credenciais, não apague nem sobrescreva essa configuração. Crie uma sessão em perfil nomeado: `aws login --profile codex-job-list`. Neste ambiente, a região usada foi `us-east-1`.
- Antes de consultar ou alterar dados, confirme a identidade ativa com `aws sts get-caller-identity --profile codex-job-list` e valide a conta/ARN esperados para a tarefa.
- Para a API Node.js usar esse perfil, defina `AWS_PROFILE` no mesmo processo que inicia a API:

  ```powershell
  $env:AWS_PROFILE = 'codex-job-list'
  node src/local.js
  ```

- Se aparecer `Could not load credentials from any providers`, confirme que `AWS_PROFILE` foi herdado pelo processo e que ele consegue ler a configuração AWS do usuário. Não copie chaves ou tokens para `.env`, arquivos do repositório ou logs.
- Nunca imprima nem registre valores de access keys, tokens de sessão ou credenciais; confirme o acesso apenas pela identidade retornada por STS.
