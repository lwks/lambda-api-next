# Empresas com varios funcionarios

A API resolve o vinculo por `sub` autenticado em `EmpresasOperacionais`. Gestores ativos de uma Empresa ativa compartilham suas vagas, candidaturas, curriculos e relatorios. O autor original fica em `owner_sub`; `gestor_responsavel_sub` identifica o responsavel atual. Somente o autor ativo pode excluir definitivamente uma vaga, conforme as restricoes de ciclo existentes.

Contas sem registro de vinculo usam as vagas legadas por autoria. Registros de vinculo inativo bloqueiam esse acesso. Recrutadores recebem contexto empresarial com `operarVagas: false`. As escritas verificam o vinculo, a Empresa e o destino de atribuicao na transacao. As consultas de indice usam a tabela principal para validar os registros descobertos.

## Configuracao e publicacao

`OPERATIONAL_COMPANY_TABLE_NAME` usa `EmpresasOperacionais` como padrao. Os indices esperados sao `MembrosPorEmpresa` e `VagasPorEmpresa`, ambos com projecao `KEYS_ONLY`. A infraestrutura deve estar confirmada como ativa antes da implementacao de aplicacao, conforme `infra/company-membership/README.md`.

O papel de execucao da Lambda precisa de `dynamodb:GetItem`, `dynamodb:BatchGetItem` e `dynamodb:ConditionCheckItem` no ARN da tabela operacional, e `dynamodb:Query` no ARN de `MembrosPorEmpresa`. Para `Vagas`, a consulta usa `Query` no ARN de `VagasPorEmpresa`, `GetItem`, `BatchGetItem` e as permissoes de escrita/checagem existentes na tabela. As transacoes usam as permissoes das respectivas operacoes, incluindo `PutItem`, `UpdateItem`, `DeleteItem` e `ConditionCheckItem` nos recursos envolvidos. Preserve as permissoes existentes para candidaturas, perfis e curriculos. A rotina administrativa usa um perfil separado com as permissoes de leitura, varredura, escrita e checagem nas tabelas operacional e de vagas.

Publique primeiro a API com as guardas novas e as permissoes concedidas. Aguarde a conclusao do deploy e das requisicoes da versao anterior antes de iniciar a migracao. Uma criacao legada da nova API verifica na transacao que o vinculo ainda esta ausente. O corte instala os vinculos e o bloqueio da Empresa atomicamente, impedindo novas escritas individuais para esses logins.

## Rotina administrativa

Execute com Node 22 ou superior, `AWS_PROFILE` e `AWS_REGION` do ambiente confirmado. Guarde manifestos e journals em um diretorio privado fora do repositorio. Cada journal pertence a uma unica operacao e deve ser preservado para retomada. Evite duas execucoes simultaneas com o mesmo journal.

Um manifesto de migracao possui `empresa_id`, `nome`, `operador` e `membros`, cada um contendo `sub`, `nome` e `papel` (`GESTOR` ou `RECRUTADOR`). Confirme previamente que os IDs pertencem a contas `COMPANY`. Um autor com vagas deve entrar como Gestor. O piloto permite ate 90 membros por migracao atomica.

```powershell
node scripts/company-membership.cjs migrate C:/privado/empresa.json
node scripts/company-membership.cjs migrate C:/privado/empresa.json --apply --journal=C:/privado/migracao.json
node scripts/company-membership.cjs activate C:/privado/migracao.json --apply
```

A primeira chamada produz somente inventario. Com `--apply`, a rotina cria a Empresa em `MIGRANDO` e os vinculos em uma transacao, registra o inventario definitivo depois do bloqueio e adiciona Empresa/responsavel a cada vaga condicionalmente. O journal preserva a previa e o inventario definitivo, incluindo criacoes concluidas antes do bloqueio. IDs, conteudo, autoria, datas e ciclos sao preservados. Candidaturas e curriculos continuam ligados aos mesmos GUIDs. `activate` confere os conjuntos completos dos indices de vagas e membros antes de tornar a Empresa `ATIVA`. Se algum indice ainda estiver atrasado, repita `activate` depois da estabilizacao.

Para uma falha parcial, repita `migrate` com o mesmo manifesto e journal. Divergencias posteriores ao inventario definitivo mantem a Empresa bloqueada e exigem concluir `rollback` antes de retomar. Antes da ativacao, `rollback` remove os campos introduzidos nas vagas e inativa os vinculos, preservando a suspensao de acesso. Uma retomada pelo mesmo `migrate` restaura apenas os membros da mesma operacao e papel, remigra as vagas e permite executar `activate`. A fase remota e reivindicada condicionalmente para impedir a ativacao simultanea ao rollback. Se a fase remota estiver `ROLLING_BACK`, repita `rollback` ate finalizar antes de `migrate`. Uma Empresa ja ativada exige recuperacao planejada que preserve as novas operacoes.

```powershell
node scripts/company-membership.cjs rollback C:/privado/migracao.json --apply
node scripts/company-membership.cjs migrate C:/privado/empresa.json --apply --journal=C:/privado/migracao.json
node scripts/company-membership.cjs activate C:/privado/migracao.json --apply
```

Para cadastrar ou alterar um membro, prepare um arquivo com `empresa_id`, `sub`, `nome`, `papel`, `situacao` (`ATIVO` ou `INATIVO`) e `operador`. Ao remover ou rebaixar um Gestor, inclua `transferir_para` com outro Gestor ativo da mesma Empresa, inclusive se a previa mostrar zero vagas. Isso permite transferir uma atribuicao concluida antes do bloqueio. O ultimo Gestor ativo e protegido. O comando bloqueia temporariamente a Empresa, transfere todas as responsabilidades incluindo vagas encerradas, altera o vinculo e reativa a Empresa. Uma falha pode ser retomada repetindo o mesmo arquivo e journal.

Ao incluir um login novo, a rotina reserva o vinculo antes de procurar vagas legadas. Se existirem vagas individuais, reverte a reserva, reativa a Empresa e registra a rejeicao. Essas vagas exigem um plano de migracao antes da inclusao. O estado remoto `MEMBER_REJECTED` permite reconhecer a rejeicao mesmo se a gravacao final do journal falhar. Uma nova tentativa de inclusao apos resolver os dados usa um journal novo.

```powershell
node scripts/company-membership.cjs member C:/privado/membro.json
node scripts/company-membership.cjs member C:/privado/membro.json --apply --journal=C:/privado/alteracao-membro.json
```

## Contratos e validacao

Os contratos de contexto, detalhe privado e troca de responsavel estao no Swagger. Anotacoes compartilhadas exigem `versao_anotacao` retornada pela API; a versao inicial e zero e uma escrita concorrente retorna `409`. O consumidor preserva seu rascunho e recarrega a anotacao atual.

O seed local acrescenta os membros ficticios `manager-a`, `manager-b`, `recruiter` e `outside-manager`. A Empresa `company-team` contem os tres primeiros, e `outside-team` contem o quarto. As contas legadas `company` e `candidate` continuam disponiveis. Bases locais persistidas anteriores precisam receber essas fixtures no ambiente de teste autorizado.

`npm test` inclui integracao HTTP com armazenamento ficticio, verificacoes de autorizacao, versao de anotacao, leitura de indice e recuperacao administrativa simulada. A confirmacao visual e o E2E integrado sao executados pelo QA com autorizacao especifica do harness.
