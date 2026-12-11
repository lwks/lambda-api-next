# Preparação offline da migração de responsáveis

Este material mantém o preparo offline e documenta um executor separado para um rollout futuro revisável, incluindo recuperação pré-apply por `abort`. A implementação e os testes locais não alteram produção. O planejador `plan-responsible-migration.cjs` continua sem executor nem modo `--apply`; o novo `execute-responsible-migration.cjs` somente acessa AWS com subcomando remoto explícito, operação, conta, região, hash e confirmação. A execução operacional depende da janela e autorização específica do coordenador; nenhuma execução remota foi realizada pelo Dev.

## Fotografia histórica e limites

A fotografia local foi observada em **10/12/2026 às 21:45:20 BRT** (11/12/2026 às 00:45:20 UTC). Quatro membros ativos têm perfil COMPANY e papel GESTOR. As listas empresariais de elegibilidade já configuradas distinguem um Hiring Manager e três Recruiters pretendidos; isso não modifica o papel atual dos membros.

Na fotografia há quatro vagas: três pertencem a um dos gestores com proposta de Recruiter (duas abertas e uma encerrada); uma vaga aberta pertence ao Hiring Manager pretendido. Nenhuma tinha Recruiter atribuído. Na decisão humana posterior, todas as quatro terão o Hiring Manager aprovado e o mesmo Recruiter aprovado; os outros dois Recruiters não receberão essas vagas. A vaga encerrada continuará encerrada, com status/ciclo preservados. Essas decisões foram registradas somente no manifesto privado, não aplicadas.

A fotografia não contém `owner_sub`, `updatedAt`, `ciclo` ou `versao_responsaveis` das vagas. O relatório registra essas ausências; não inventa valores. São necessários novo inventário e rechecagem autorizados antes de qualquer plano executável. A simulação IAM não comprova operações reais da função de execução.

Identificadores e nomes reais ficam somente nos arquivos locais privados; os exemplos abaixo são fictícios. Não commitar a fotografia, manifesto real ou relatório real.

## Interface do preparador

Use Node.js 22 ou superior, sem configurar AWS ou harness:

```powershell
node scripts/plan-responsible-migration.cjs --snapshot C:\inventario-local\snapshot-ficticio.json --manifest C:\inventario-local\manifesto-ficticio.json
```

O comando lê dois arquivos JSON locais e imprime o relatório em stdout. Não grava arquivos; qualquer armazenamento do relatório é uma ação local separada do operador. Flags desconhecidas, `--apply`, argumentos ausentes/duplicados e caminhos remotos são rejeitados antes de ler os arquivos. JSON inválido e inconsistências do inventário retornam código de saída 1. Entrada válida porém incompleta gera relatório com pendências e saída 0; isso **não significa aprovação**.

Toda saída mantém `offline: true`, `executavel: false` e `publicationReady: false`, mesmo com todas as propostas preenchidas. O relatório distingue `observado`, `proposto` e `pendencias`. Não possui timestamp gerado, chamadas de rede, AWS SDK, imports de configuração, admin de membros ou harness. A mesma entrada produz a mesma saída.

Manifesto fictício:

```json
{
  "empresa": "empresa-ficticia",
  "dataFotografia": "2026-12-11T00:45:20Z",
  "propostasPapeis": [
    { "sub": "gestor-ficticio", "papelProposto": "GESTOR" },
    { "sub": "recruiter-ficticio", "papelProposto": "RECRUTADOR" }
  ],
  "decisoesVagas": [
    { "vagaId": "vaga-ficticia", "hiringManagerProposto": null, "recruiterProposto": null, "tratamentoEncerrada": null }
  ]
}
```

Snapshot fictício mínimo para esse manifesto:

```json
{
  "company": "empresa-ficticia",
  "observedAtUtc": "2026-12-11T00:45:20Z",
  "members": [
    { "sub": "gestor-ficticio", "name": "Pessoa Gestora", "currentRole": "GESTOR", "active": true, "authConfirmed": true, "authBanned": false, "authAppAccountType": "COMPANY" },
    { "sub": "recruiter-ficticio", "name": "Pessoa Recruiter", "currentRole": "GESTOR", "active": true, "authConfirmed": true, "authBanned": false, "authAppAccountType": "COMPANY" }
  ],
  "existingVacancies": [
    { "id": "vaga-ficticia", "status": "Aberto", "hiringManager": "recruiter-ficticio" }
  ],
  "iamValidation": { "method": "simulação apenas" }
}
```

Propostas aceitam GESTOR/RECRUTADOR. Destinos precisam existir na fotografia, estar ativos, ter Auth confirmado e não bloqueado, perfil COMPANY e papel proposto elegível. Identificadores desconhecidos/duplicados, empresa ou data divergentes e destino inelegível são erros. Em vaga encerrada, uma proposta de transferência exige `tratamentoEncerrada: "avaliar_transferencia"`; isso somente sinaliza revisão futura e não libera a alteração nem reabre a vaga. `"manter"` não permite propor transferência diferente do gestor observado.

## Roteiro para uma futura autorização operacional

1. Confirmar explicitamente os papéis desejados e quando poderão mudar. Decidir individualmente o destino das três vagas atualmente sob o futuro Recruiter. A vaga encerrada exige decisão específica; não reabrir para contornar regras. Para Recruiter legado, preservar ausência ou decidir atribuição humana, nunca preencher por padrão.
2. Definir janela de publicação e ordem API/front compatível com os papéis vigentes. Separar aprovação da migração da aprovação de deploy; este relatório não autoriza nenhuma delas.
3. Obter novo inventário consistente dos membros, empresa, allowlists e vagas, incluindo proprietário, status, ciclo, responsáveis, versão e timestamp. Comparar com a fotografia histórica. Alteração concorrente invalida a decisão correspondente e exige revisão, sem sobrescrita.
4. Planejar backup restrito e verificável dos registros e configurações afetados, com retenção e controle de acesso definidos. Registrar identificador da operação, operador e decisões aprovadas. Não salvar credenciais no inventário.
5. Revisar IAM real e condições das transações em ambiente/autorização apropriados. O script administrativo existente de membros não é executor desta proposta: pode consultar AWS mesmo em dry run e alterar responsáveis sem a auditoria exigida. Não importar nem reutilizar esse caminho como aplicação automática.
6. Projetar e revisar separadamente um executor futuro, com comparação de estado/versão, revalidação de vínculo e elegibilidade, alteração e evento de auditoria atômicos, sem efeitos parciais ou reenvios cegos. Preservar histórico, proprietário e ciclo. Somente depois de autorização específica ele poderá existir e operar.
7. Planejar rollback por operação e estado observado: restaurar apenas campos alterados que ainda correspondam ao resultado da operação; mudanças posteriores exigem revisão humana. Reversões devem manter auditoria, não apagar eventos e não sobrescrever trabalho concorrente. Não há comando de rollback pronto neste preparo.
8. Validar a execução futura com evidências por registro e leitura consistente. Confirmar ausência de alterações fora do escopo. Testes locais deste preparador comprovam somente validação/determinismo e ausência de chamadas no caminho testado, não produção, IAM ou compatibilidade de deploy.

O roteiro acima registra as dependências do preparo inicial. As decisões de papéis, atribuições das quatro vagas e preservação da encerrada foram posteriormente respondidas pelo usuário. Permanecem pendentes a janela, o recheck do estado real, a aplicação autorizada, a verificação de IAM efetivo e as evidências do rollout. Nenhum preenchimento do manifesto converte o planejador offline em executor.

## Executor separado: pacote revisável e autorização futura

O executor específico atende quatro membros e quatro vagas. Mantém o Hiring Manager aprovado como GESTOR, altera os outros três para RECRUTADOR e atribui as quatro vagas ao mesmo Hiring Manager/Recruiter definidos por identificador no manifesto. A mudança de responsáveis em vaga encerrada é uma **migração administrativa auditada**, restrita a este caminho; os endpoints normais continuam bloqueando a edição/troca em vaga encerrada. O executor não reabre vagas, não muda ciclos/proprietário e não toca candidaturas, notas, currículos ou eventos anteriores.

Requisitos locais: Node 22 e `npm ci`, com `@aws-sdk/client-sts` 3.1013.0 e DynamoDB SDK já resolvido. A dependência STS foi adicionada sem atualizar outras versões. SDKs e providers são carregados somente no caminho remoto. Stage/review não procuram credenciais e não fazem rede.

Envelope RAW aceito (todos os identificadores do exemplo são fictícios):

```json
{
  "schemaVersion": 1,
  "capturedAtUtc": "2026-12-11T01:31:37.346381Z",
  "identity": { "accountId": "111122223333", "region": "us-east-1", "callerArn": "arn:aws:iam::111122223333:user/operador-ficticio" },
  "tables": { "operational": "EmpresasOperacionais", "jobs": "Vagas" },
  "records": [
    { "table": "operational", "key": { "pk": { "S": "EMPRESA#empresa-ficticia" } }, "item": { "pk": { "S": "EMPRESA#empresa-ficticia" } } }
  ],
  "inventory": { "companyId": "empresa-ficticia", "jobIds": ["vaga-1", "vaga-2", "vaga-3", "vaga-4"], "complete": false, "method": "TransactGetItems-known-records" }
}
```

O trecho de `records` ilustra a codificação RAW, não um snapshot suficiente: são exigidos os nove registros completos (empresa + quatro membros + quatro vagas), com chaves únicas e campos observados de propriedade, status, timestamps e atribuições. Campos ausentes de versão/ciclo permanecem ausentes; a versão antiga é tratada como zero somente na regra de incremento com guarda `attribute_not_exists`. Nove registros conhecidos **não comprovam que inexista uma quinta vaga**.

Manifesto do executor usa `empresa`, quatro `propostasPapeis` e quatro `decisoesVagas`, com `hiringManagerProposto`, `recruiterProposto` e `preservarStatus: true` explícitos em todas elas. Rejeita mais de um Hiring Manager, Recruiter de papel errado, destinos diferentes dos aprovados nas allowlists, chaves/IDs duplicados, inventário divergente, conta/região/hash/operação errados e fotografia incompleta. Todos os IDs reais e decisões específicas ficam somente em `.private`.

### Stage e review locais

```powershell
node scripts/execute-responsible-migration.cjs stage --snapshot <snapshot-local.json> --manifest <manifesto-local.json> --operation <id-unico> --account <conta-revisada> --region <regiao-revisada> --out <pasta-privada/pacote.json>
node scripts/execute-responsible-migration.cjs review --package <pasta-privada/pacote.json> --hash <sha256-revisado> --operation <id-unico> --account <conta-revisada> --region <regiao-revisada>
```

Stage gera pacote canônico, `<pacote>.backup.json` com a fotografia RAW e `<pacote>.journal.json` local na fase `STAGED_OFFLINE`; não sobrescreve arquivos existentes. O SHA-256 inclui fotografia, manifesto e decisões derivadas e protege também contra alteração das cópias derivadas dentro do pacote. Review reconstrói e confere esse hash. Ambos retornam `offline: true`, `executavel: false`, inventário total incompleto. A fotografia real capturada às 01:31:37 UTC de 11/12/2026 é histórica: antes da janela é necessário novo inventário/re-stage se o estado tiver mudado. Não promover um arquivo histórico para estado atual por edição manual de timestamp.

### Subcomandos remotos: somente na janela confirmada

Cada `lock`, `apply`, `verify`, `release`, `rollback` ou `abort` exige `--package`, `--hash`, `--operation`, `--account`, `--region` e `--acknowledge <mesmo-id-da-operacao>`. A identidade atual é consultada via STS e comparada com a conta revisada; região é explícita em ambos os clientes. `--evidence <arquivo-local.json>` fornece atestações revisadas quando necessárias. Não existe ação remota padrão nem `--apply` implícito. AWS SDK usa `maxAttempts: 1`.

1. **Lock:** confirmar guard do backend já publicado, conferir o backup da API e combinar a janela. Evidência requer `lockGuardVerified: true`, `windowConfirmed: true` e `backendGuardArtifactSha256` em hexadecimal (64 caracteres). A transação condiciona a empresa ao estado fotografado, marca `MIGRANDO` e grava operação/hash/fase/operador/data. Membros e vagas permanecem intactos. Falha não provoca unlock ou ampliação de IAM automática.
2. **Publicar a nova API**, ainda com empresa em `MIGRANDO`; conferir compatibilidade do artefato. A guarda publicada deve continuar impedindo escritas empresariais enquanto a migração estiver em andamento.
3. **Apply:** reler os nove registros por `TransactGetItems`, conferir igualdade exata de membros/vagas e executar `Scan` consistente paginado da tabela de vagas. O conjunto total de vagas da empresa ou dos membros afetados deve coincidir com as quatro revisadas. Quinta vaga ou alteração concorrente interrompe mantendo o lock. Aplicar **uma única transação de 14 itens**: quatro updates de membros + quatro updates de vagas + quatro eventos `ATRIBUICAO#vaga#versao` + journal remoto + fase da empresa. Cada update tem condição no próprio item, sem duplicação de chave. Alterar somente campos planejados; incremento da versão não reabre a vaga encerrada.
4. **Publicar o novo front**, mantendo o lock; confirmar que o artefato usa a nova autorização/envio e que os caminhos estão compatíveis com os novos papéis.
5. **Verify:** comparar registros completos com o resultado esperado, consultar os quatro eventos e revalidar inventário. Somente então marcar journal/empresa como `VERIFIED`; a empresa segue `MIGRANDO`.
6. **Release:** requer verify, `apiCompatible: true`, `frontCompatible: true`, `apiArtifactSha256` e `frontArtifactSha256` hexadecimais. Reconfere registros/inventário e inclui condições dos oito registros na transação que ativa a empresa. Nenhum verify ou evidência incompatível autoriza liberar.
7. **Smoke autorizado:** após release, validar as quatro vagas e a matriz de permissões, incluindo consulta da encerrada. Esse smoke, qualquer envio real e quaisquer dados sintéticos dependem de autorização própria; não são executados pelo executor.

Os eventos e o journal preservam operação, operador, datas das ações, antes/depois das atribuições e dos papéis. Timeout de apply/rollback/abort consulta o journal remoto: resultado confirmado é relatado; ausência ou estado inconclusivo retorna `UNKNOWN` e exige revisão. Não há retransmissão automática. Um timeout de lock/verify/release também exige releitura/revisão antes de qualquer nova decisão. Não repetir cegamente apply após resultado incerto; mudanças no payload/timestamp podem conflitar com o token de idempotência, que deve falhar fechado.

### Recuperação pré-apply: abort explícito

`abort` é uma operação administrativa separada, com os mesmos guards de conta, região, operação, hash, identidade e acknowledge. Seu uso requer autorização operacional do coordenador. Não usa `release` como atalho e não permite cancelar uma migração aplicada.

Aceita somente a empresa em `MIGRANDO`/`LOCKED`, com baseline empresarial ainda igual à fotografia revisada (exceto os marcadores próprios do lock), os oito registros de membros/vagas exatamente inalterados e ausência de journal de aplicação. **Não executa Scan**, pois precisa funcionar quando o inventário pré-apply falha por IAM/Scan. Vagas extras não são lidas para autorização de cancelamento nem alteradas: a migração ainda não modificou os membros ou vagas revisados.

O cancelamento é uma transação de **10 chaves únicas**: oito ConditionChecks dos membros/vagas + Put condicional do journal `ABORTED` com `attribute_not_exists(pk)` + Update da empresa para `ATIVA`/`migration_phase: ABORTED`. Registra operação, hash do pacote, operador, data, marcadores do lock, SHA-256 do snapshot canônico e SHA-256 dos bytes do backup local canônico (incluindo sua quebra de linha final). Não altera papel, responsável, versão, status, ciclo, proprietário, candidatura ou nota.

Mudanças em empresa/membros/vagas bloqueiam o abort e exigem revisão; não são sobrescritas. Após APPLIED, VERIFIED, RELEASED ou rollback, o comando recusa cancelar. Repetição de ABORTED só é idempotente com empresa ativa, marcadores correspondentes e os oito registros ainda idênticos ao snapshot. Timeout consulta o journal; se não houver confirmação, retorna UNKNOWN, sem retry cego. Uma operação abortada não pode depois ser aplicada com o mesmo pacote/operação: exige novo stage/review autorizado.

Antes de abortar, se algum artefato novo já tiver sido publicado durante o lock, o coordenador deve restaurar/conferir API e front compatíveis com os papéis originais, usando os backups revisados, enquanto a empresa continua bloqueada. A ordem de recuperação é **restaurar/conferir os artefatos originais compatíveis → abort**. Se nenhum deploy ocorreu, os artefatos anteriores ainda publicados podem satisfazer a conferência.

O comando exige `--evidence` com gates distintos do release: `originalStateApiCompatible: true`, `originalStateFrontCompatible: true`, `originalStateApiArtifactSha256` e `originalStateFrontArtifactSha256` em SHA-256 hexadecimal de 64 caracteres. Os hashes precisam ser conferidos pelo coordenador contra os artefatos efetivamente publicados; os booleanos são atestações humanas revisadas, não resultado de uma consulta automática do script. Sem esse atestado, ou com hashes/gates inválidos, nenhum abort é escrito e a empresa continua bloqueada. A evidência é guardada no journal ABORTED. Repetição já ABORTED, que não reativa nada, não exige novo atestado, mas ainda verifica estado/marcadores/registros. O executor não faz rollback de deploy nem comprova a compatibilidade sozinho. Não liberar a empresa com código incompatível apenas porque os dados permanecem intactos.

### Rollback compensatório

Rollback é outro subcomando remoto e exige autorização específica. Disponível durante o lock após apply/verify, não é uma ação automática nem um rollback de deploy. Confere o resultado exato dos oito registros e bloqueia se houver qualquer mudança posterior. Restaura somente campos alterados, remove os que antes não existiam, incrementa novamente a versão das vagas e cria quatro eventos compensatórios, sem excluir histórico/backup/journal. Proprietário, status e ciclo continuam preservados. A empresa segue `MIGRANDO`; exige `verify` de rollback e evidências de artefatos compatíveis antes de `release`. Rollback após release precisa de plano/autorização operacional separados; um lock sem apply deve usar o protocolo restrito de abort acima, sem atalhos de release.

Em `VERIFIED_ROLLBACK`, release exige os mesmos quatro gates `originalState*` do abort (helper compartilhado), comprovando API/front compatíveis com os papéis originais. **Não aceita** `apiCompatible`/`frontCompatible` e hashes do rollout novo como substitutos. Restaurar/conferir os artefatos originais compatíveis antes de liberar. Release normal em `VERIFIED` mantém os gates do estado migrado. A fase da empresa precisa ser exatamente igual à fase do journal; duas fases diferentes da lista de fases aceitas não autorizam release. O journal registra `evidenceState: ORIGINAL` ou `MIGRATED` e a evidência efetivamente usada. Repetição já `RELEASED_ROLLBACK` não escreve nem exige novo atestado, mas valida estado ATIVA, operação, hash e igualdade da fase com o journal.

### Backups e armadilha de deploy

Antes da janela, revisar backups privados dos artefatos API/front e dos registros, com SHA-256 e autorização de acesso. O executor prepara o backup RAW local; não baixa código nem publica artefatos. O backup da API já capturado e a foto RAW devem ser conferidos independentemente pelo coordenador.

**Não fazer push/merge em `develop` como preparação:** o workflow de backend chamado “development” publica na função `lambda_api` em `us-east-1`. O ajuste local de Node 20 para Node 22 no CI não altera essa vinculação nem autoriza deploy. A ordem revisada é lock → API nova → apply → front novo → verify → release → smoke, sempre com janela e responsáveis confirmados pelo coordenador ao final.

Os testes do executor usam somente fixtures fictícias e um adaptador em memória que simula atomicidade/condições. Eles não comprovam IAM real, ausência de quinta vaga em produção, êxito de transação AWS nem prontidão do time/janela. Stage/review com uma fotografia real continuam sendo operações locais sem publicação.
