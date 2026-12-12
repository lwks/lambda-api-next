# API no harness local

## Equipe Codex e autorização

Abra a pasta pai no Codex. O [guia compartilhado](../../front-nex-ats/docs/AGENTS.parent.md) e o [guia da equipe](../../front-nex-ats/docs/codex/README.md) são a fonte única para instruções, cinco TOMLs, instalação em outra máquina e verificações em nova sessão. Antes de planejar ou implementar, confira branch/status dos projetos; em `develop` ou `main`, avise o usuário e aguarde resposta humana.

O coordenador delega tarefas simples a Dev → QA e complexas a PM → Tech Lead → Dev → QA → revisão final do Tech Lead. Durante a validação, o QA é o único responsável pelos processos do harness, após autorização humana explícita para cada comando e alcance necessários. Isso inclui `dev:local`, `test:e2e:local`, `local:doctor`, `local:reset` e os launchers diretamente, no front e no back. Reset exige autorização própria. Um pedido genérico para implementar ou testar não autoriza o harness. Sem autorização, continue verificações permitidas e registre a validação local como pendente.

## Encerramento e reabertura por ciclo

- `POST /api/jobs/:id/close` recebe `{ ciclo, motivo_encerramento? }`; `POST /api/jobs/:id/reopen` recebe `{ ciclo }`. Ambos exigem a empresa proprietária. O número identifica o ciclo exibido ao usuário, protegendo ações feitas em abas desatualizadas. Encerramentos legados sem `ciclo` referem-se somente ao ciclo 1.
- Vagas legadas e candidaturas sem ciclo pertencem ao ciclo 1. Reabrir incrementa `ciclo_atual`, preserva GUID/link e não altera `publicada_em`. Candidatar-se envia `ciclo` e é único por candidato/vaga/ciclo. A ausência de `ciclo` só é compatível com o ciclo 1.
- Pendentes (Novos, RH, Técnica e Proposta) deixam a pipeline ao encerrar. Contratados e Rejeitados permanecem somente para consulta. O histórico usa a etapa preservada e o evento imutável de encerramento para registrar a remoção sem apagar snapshots, CV ou anotações internas.
- `GET /api/candidates/by-job-guids` aceita `scope=pipeline` (padrão), `scope=history` (processos encerrados) ou `scope=cycle&ciclo=N` (destinatários daquele ciclo), com a mesma verificação de propriedade. Os registros retornam `ciclo`, `somenteLeitura`, `cicloAnterior`, `removidaDaSelecao` e `historico`.
- `GET /api/candidates/me/applications` mantém o processo anterior encerrado após a reabertura e nunca inclui anotações internas. A consulta por `guid_vaga` verifica somente a inscrição do ciclo atual.
- No DynamoDB, eventos de encerramento são itens `entityType=job-cycle` na tabela de vagas, gravados atomicamente com o status. Não são listados como vagas. No harness, ficam em `jobCycle` no mesmo JSON e são salvos na mesma operação que a vaga. O histórico público não inclui o motivo privado da empresa.

Requer Node.js 22+ e npm, com os repositórios irmãos `front-nex-ats` e `lambda-api-next`, ambos com as mudanças de `feature/config-harness`.

A partir da pasta pai:

```bash
npm --prefix lambda-api-next ci
npm --prefix front-nex-ats ci
```

Somente após autorização humana explícita, o QA inicia o harness:

```bash
npm --prefix front-nex-ats run dev:local
```

Esse é o ponto de entrada recomendado: sobe auth simulada, API e Next; configura URLs locais nos processos; não depende de AWS, Docker, Supabase real ou arquivos `.env`. Abra http://localhost:3000 e use a barra amarela para selecionar empresa/candidato. A API fica em http://localhost:3001/api e Swagger em http://localhost:3001/docs.

Se o simulador já estiver rodando, `npm run dev:local` neste repositório sobe apenas a API. `HARNESS_BACK_PORT` (padrão 3001) e `E2E_SUPABASE_PORT` (54329) precisam corresponder aos serviços do front.

## Dados e arquivos

O modo local mantém os controllers e guards existentes, trocando apenas persistência, arquivos e CEP por adaptadores locais. O banco JSON e os uploads ficam em `.harness/` e persistem após reiniciar. O comando `npm run local:reset`, somente com autorização humana explícita própria e com a API parada, restaura o banco fictício e os uploads de exemplo. A trava `server.lock` evita dois processos escrevendo no mesmo diretório. Após encerramento abrupto, o launcher recupera uma trava cujo processo já morreu.

- Vaga: `11111111-1111-4111-8111-111111111111`, dono `company`.
- Candidatura: `22222222-2222-4222-8222-222222222222`, nome `Mariana Local`, com PDF de exemplo.
- Contas: `company`/`COMPANY` e `candidate`/`CANDIDATE`.
- CEPs offline: `01001000`, `01310100`, `20040002`; outros CEPs válidos retornam 404.

O adaptador de CV retorna URLs locais assinadas com duração de cinco minutos, valida tipo/tamanho e preserva o controle de propriedade da vaga no download. Não é uma implementação de S3; não valida IAM ou assinatura S3 real.

`HARNESS_DATA_DIR` permite um diretório descartável alternativo (relativo ao backend ou absoluto). `local:reset` remove os uploads desse diretório. Não aponte para pastas pessoais.

## Validação e isolamento

`npm test` inclui testes de CRUD/paginação local, permissões, upload/download de CV, CEP offline e bloqueio do harness em produção/Lambda. O teste S3 real existente exige configuração própria e continua opcional.

Somente após autorização humana explícita, o QA executa `npm --prefix ../front-nex-ats run test:e2e:local` para testar os dois projetos juntos, com outros processos Next parados. Servidores, build e E2E do front são sequenciais porque compartilham `.next`. O cenário `profile-reuse.spec.ts` usa Chromium para validar perfil salvo, revisão, reutilização e bloqueio de duplicidade. O E2E usa `.harness/e2e`, separado dos dados de desenvolvimento, e portas 3100/3101/54330.

O relatório do QA relaciona critérios aprovados/reprovados/pendentes, comandos, resultados e limitações; diferencia testes unitários, integração HTTP, confirmação visual e E2E completo. Sem acesso ao navegador, registre a limitação sem declarar validação visual. Não use serviços publicados como substituto do harness.

O armazenamento JSON agora inclui `profile`, equivalente local da tabela `candidato_perfil` com chave `candidato_sub`. Novas candidaturas preservam snapshot e versão do CV; a ação `REMOVE` omite o arquivo apenas da candidatura. O aceite LGPD deve ser renovado após 21 dias, e o compartilhamento é confirmado a cada envio. O harness simula as condições de versão e unicidade em um único processo.

O modo só é permitido em development/test, recusa URL de autenticação remota e runtimes Lambda/Netlify/Vercel. O handler Lambda recusa `HARNESS_MODE=local` antes de carregar o app. `npm run dev` e o handler normal mantêm os serviços reais e suas configurações existentes.

Instale o guia da pasta pai e os cinco TOMLs conforme `../front-nex-ats/docs/codex/README.md`, a partir das fontes versionadas no front. Compare/mescle arquivos existentes antes da instalação e abra uma nova sessão na pasta pai. Não copie estado, logs ou configurações pessoais da pasta `.codex` de outra máquina.
