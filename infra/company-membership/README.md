# Infraestrutura de empresas e funcionarios

A implementacao do backend e do frontend comeca somente depois de confirmar a tabela `EmpresasOperacionais`, o indice `MembrosPorEmpresa` e o indice `VagasPorEmpresa` em estado `ACTIVE`, com o schema abaixo. Registre conta, regiao, ARNs, schemas e horario da verificacao. O sucesso da stack sozinho e insuficiente para liberar essa etapa.

| Recurso | Chave primaria | Indice | Projecao |
| --- | --- | --- | --- |
| EmpresasOperacionais | `pk` String HASH | `MembrosPorEmpresa` com `empresa_id` String HASH e `sub` String RANGE | `KEYS_ONLY` |
| Vagas existente | `guid_id` String HASH | `VagasPorEmpresa` com `empresa_id` String HASH e `guid_id` String RANGE | `KEYS_ONLY` |

O template cria uma tabela sob demanda, com recuperacao pontual, protecao de exclusao e retencao na remocao ou substituicao da stack. A criptografia padrao do DynamoDB protege os dados em repouso. Os registros futuros usam `EMPRESA#<id>` e `MEMBRO#<sub>` em `pk`. Somente membros possuem os dois atributos do indice. A API deve reler o vinculo na tabela principal para decidir permissoes.

## Preparacao

Execute em PowerShell, na raiz do repositorio, com AWS CLI v2. Configure o perfil e a regiao correspondentes ao ambiente confirmado. A regiao usada no deploy atual da Lambda e `us-east-1`.

```powershell
$infraProfile = 'codex-job-list'
$infraRegion = 'us-east-1'
$infraStack = 'clusterjobs-company-membership'
$infraTable = 'EmpresasOperacionais'
$jobsTable = 'Vagas'
aws sts get-caller-identity --profile $infraProfile --region $infraRegion
aws dynamodb describe-table --table-name $jobsTable --profile $infraProfile --region $infraRegion
aws cloudformation describe-stack-resources --physical-resource-id $jobsTable --profile $infraProfile --region $infraRegion
```

Confirme a conta, a chave `guid_id` String, o estado da tabela, seu modo de capacidade e os indices existentes. Uma falha de permissao na consulta CloudFormation exige resolver a consulta antes de concluir a propriedade. Se `Vagas` pertencer a uma stack, acrescente o indice ao template da stack proprietaria. Para tabela gerenciada diretamente, use a operacao abaixo. Se o indice ja existir, compare seu schema e projecao e apenas acompanhe a estabilizacao quando forem iguais. Divergencias exigem revisao antes de executar uma alteracao.

Confira tambem se `EmpresasOperacionais` existe. Quando pertencer a outra stack ou estiver fora do CloudFormation, resolva sua propriedade antes de criar esta stack com o mesmo nome. A importacao de recurso existente requer um procedimento especifico.

Antes de criar `VagasPorEmpresa`, conte os registros que ja possuem `empresa_id`. O comando percorre as paginas automaticamente e imprime somente contagens.

```powershell
aws dynamodb scan --table-name $jobsTable --select COUNT --filter-expression 'attribute_exists(empresa_id)' --consistent-read --query '{Count:Count,ScannedCount:ScannedCount}' --output json --profile $infraProfile --region $infraRegion
```

Se `Count` for maior que zero, examine de forma restrita a compatibilidade do atributo com o tipo String e com o significado de Empresa aprovado. Registre apenas contagens de compatibilidade e anomalias. Resolva a origem e o tratamento desses registros antes de criar o indice. Preserve os valores dos registros fora de logs, relatorios e chat.

## Validacao e criacao da tabela

Use `cfn-lint` instalado para validar o template localmente. Execute a verificacao de seguranca com `cfn-guard` e as regras adotadas pelo projeto quando disponiveis. Registre qualquer camada de validacao indisponivel. A instalacao dessas ferramentas deve ser tratada com o coordenador.

```powershell
cfn-lint infra/company-membership/template.json
aws cloudformation validate-template --template-body file://infra/company-membership/template.json --profile $infraProfile --region $infraRegion
aws cloudformation deploy --template-file infra/company-membership/template.json --stack-name $infraStack --parameter-overrides TableName=$infraTable --no-fail-on-empty-changeset --profile $infraProfile --region $infraRegion
```

O deploy reutiliza a stack e tolera uma repeticao sem mudancas. A configuracao do papel da Lambda e a administracao dos vinculos fazem parte das proximas etapas. Os ARNs dos outputs delimitam esses acessos.

## Indice na tabela Vagas gerenciada diretamente

O arquivo `vagas-index.json` corresponde a uma tabela `PAY_PER_REQUEST`. Apos a checagem de propriedade e schema, execute somente se o indice ainda estiver ausente.

```powershell
aws dynamodb update-table --table-name $jobsTable --attribute-definitions AttributeName=empresa_id,AttributeType=S AttributeName=guid_id,AttributeType=S --global-secondary-index-updates file://infra/company-membership/vagas-index.json --profile $infraProfile --region $infraRegion
```

Se a tabela usar `PROVISIONED`, prepare uma copia do JSON com `ProvisionedThroughput` dentro de `Create`, contendo `ReadCapacityUnits` e `WriteCapacityUnits` dimensionados para o ambiente. Confirme os valores antes de aplicar. Preserve o modo e a capacidade da tabela e os demais indices. A AWS aceita a criacao de um indice por atualizacao.

## Confirmacao obrigatoria

```powershell
aws cloudformation describe-stacks --stack-name $infraStack --query 'Stacks[0].{Status:StackStatus,Outputs:Outputs}' --profile $infraProfile --region $infraRegion
aws dynamodb describe-table --table-name $infraTable --query 'Table.{Arn:TableArn,Status:TableStatus,Keys:KeySchema,Types:AttributeDefinitions,Indexes:GlobalSecondaryIndexes}' --profile $infraProfile --region $infraRegion
aws dynamodb describe-table --table-name $jobsTable --query 'Table.{Arn:TableArn,Status:TableStatus,Keys:KeySchema,Types:AttributeDefinitions,Indexes:GlobalSecondaryIndexes}' --profile $infraProfile --region $infraRegion
```

Repita as consultas a cada 30 segundos enquanto a criacao estiver em andamento. Exija as duas tabelas `ACTIVE`, os dois indices esperados `ACTIVE`, os schemas da tabela acima e a stack em `CREATE_COMPLETE` ou `UPDATE_COMPLETE`. Registre a evidencia e encaminhe ao coordenador para liberar a implementacao de aplicacao. Em timeout, registre o estado pendente e retome a observacao. O comando `table-exists` pode terminar antes de um indice concluir a criacao.

## Falha e retomada

- Se a stack falhar, examine eventos e o estado real da tabela antes de repetir. Registros retidos podem exigir importacao na retomada. Preserve os recursos existentes durante o diagnostico.
- Se o indice estiver `CREATING`, acompanhe `DescribeTable`. A repeticao de `UpdateTable` com o mesmo `Create` gera conflito.
- Uma reversao CloudFormation pode deixar um indice em criacao. Confira seu estado antes de qualquer nova operacao. Exclusao de tabela ou indice requer uma decisao explicita de recuperacao.
- A implementacao da aplicacao fica aguardando enquanto qualquer recurso exigido estiver pendente ou divergente. Dados de empresas, membros, vagas e candidaturas serao tratados na etapa posterior de migracao.

Referencias oficiais [tabela CloudFormation](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-dynamodb-table.html) e [operacoes de indices DynamoDB](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/GSI.OnlineOps.html).

## Evidencia da execucao em andamento

O coordenador confirmou a conta `239806577449`, regiao `us-east-1` e stack `clusterjobs-company-membership` nesta execucao.

- `Vagas` estava `ACTIVE`, com capacidade `PAY_PER_REQUEST`, chave `guid_id` String e sem indices globais. A consulta CloudFormation confirmou ausencia de stack proprietaria.
- O scan previo examinou cinco registros e encontrou zero registros com `empresa_id`.
- `validate-template` passou. O change set ficou `CREATE_COMPLETE`, propondo adicionar uma tabela. A consulta `describe-events` retornou `FailedEvents` vazio.
- `execute-change-set` e `UpdateTable` foram aceitos. O coordenador confirmou posteriormente a stack `CREATE_COMPLETE`, a tabela `EmpresasOperacionais` e ambos os indices em `ACTIVE`.

A confirmacao final por `DescribeTable` liberou a implementacao do backend e do frontend.
