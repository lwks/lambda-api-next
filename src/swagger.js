const swaggerJsdoc = require('swagger-jsdoc');

const swaggerDefinition = {
  openapi: '3.0.1',
  info: {
    title: 'Lambda API Next',
    version: '1.0.0',
    description:
      'Documentação da API para gerenciar candidatos, empresas, usuários e vagas.',
  },
  servers: [
    {
      url: '/',
      description: 'Servidor local',
    },
  ],
  tags: [
    { name: 'Health' },
    { name: 'Candidates' },
    { name: 'Companies' },
    { name: 'Users' },
    { name: 'Jobs' },
    { name: 'Emails' },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http', scheme: 'bearer', bearerFormat: 'JWT',
        description: 'JWT do usuário autenticado; histórico exige perfil CANDIDATE.',
      },
      EmailServiceToken: {
        type: 'http', scheme: 'bearer',
        description: 'Chave EMAIL_SERVICE_TOKEN exclusiva do servidor; nao aceita JWT de usuario.',
      },
    },
    schemas: {
      EmailRequest: {
        type: 'object', additionalProperties: false,
        required: ['to', 'subject'],
        anyOf: [{ required: ['text'] }, { required: ['html'] }],
        description: 'Um destinatario. text ou html deve ter conteudo nao vazio; limite combinado de 51200 bytes UTF-8.',
        properties: {
          to: { type: 'string', format: 'email', maxLength: 254, example: 'destinatario@example.com' },
          subject: { type: 'string', minLength: 1, maxLength: 200, description: 'Nao aceita quebras de linha.' },
          text: { type: 'string' },
          html: { type: 'string' },
        },
      },
      EmailAccepted: {
        type: 'object', required: ['data'],
        properties: {
          data: {
            type: 'object', required: ['status', 'messageId'],
            properties: {
              status: { type: 'string', enum: ['accepted'] },
              messageId: { type: 'string' },
            },
          },
        },
      },
      Candidate: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'candidate-123' },
          guid_id: { type: 'string', example: 'GUID-001' },
          guid_vaga: { type: 'string', example: 'JOB-GUID-001' },
          versao_anotacao: { type: 'integer', minimum: 0, readOnly: true },
          name: { type: 'string', example: 'John Doe' },
          email: { type: 'string', format: 'email', example: 'john@example.com' },
        },
        required: ['guid_id', 'guid_vaga'],
      },
      Company: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'company-123' },
          cd_cnpj: { type: 'string', example: '12.345.678/0001-90' },
          name: { type: 'string', example: 'ACME Corp' },
          email: { type: 'string', format: 'email', example: 'contato@acme.com' },
        },
        required: ['cd_cnpj'],
      },
      User: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'user-123' },
          cd_cpf: { type: 'string', example: '123.456.789-00' },
          name: { type: 'string', example: 'Ana Silva' },
          email: { type: 'string', format: 'email', example: 'ana@example.com' },
        },
        required: ['cd_cpf'],
      },
      Job: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'job-123' },
          guid_id: { type: 'string', example: 'GUID-002' },
          title: { type: 'string', example: 'Desenvolvedor Backend' },
          description: {
            type: 'string',
            example: 'Posição para desenvolvedor Node.js com experiência em AWS.',
          },
          status: { type: 'string', example: 'Aberto', description: 'Vagas legadas sem status são consideradas abertas; encerradas usam Encerrada.' },
          encerrada_em: { type: 'string', format: 'date-time' },
          motivo_encerramento: { type: 'string', maxLength: 1000, description: 'Campo privado, retornado somente na listagem autenticada da empresa.' },
        },
        required: ['guid_id'],
      },
      PrivateJob: {
        allOf: [
          { $ref: '#/components/schemas/Job' },
          { type: 'object', properties: {
            empresa_id: { type: 'string', readOnly: true },
            owner_sub: { type: 'string', readOnly: true, description: 'Autor original da vaga.' },
            gestor_responsavel_sub: { type: 'string', description: 'Gestor ativo da mesma empresa. Na criacao, omitir seleciona o proprio gestor.' },
            gestor_responsavel_nome: { type: 'string', nullable: true, readOnly: true },
            permissoes: { type: 'object', readOnly: true, properties: {
              editar: { type: 'boolean' }, encerrar: { type: 'boolean' }, reabrir: { type: 'boolean' },
              excluir: { type: 'boolean' }, trocarResponsavel: { type: 'boolean' },
              baixarCv: { type: 'boolean' }, operarPipeline: { type: 'boolean' },
            } },
            papeis_responsaveis: {
              type: 'array', minItems: 1, maxItems: 2, uniqueItems: true,
              items: { type: 'string', enum: ['gestor', 'recrutador'] },
              example: ['gestor', 'recrutador'],
              description: 'Participação interna por papel. Gestor obrigatório, recrutador opcional. Ordem gestor, recrutador. Omitido na criação recebe [gestor]; vagas históricas podem não ter o atributo. Edição genérica preserva o valor.',
            },
          } },
        ],
      },
      PaginatedResponse: {
        type: 'object',
        properties: {
          items: { type: 'array', items: { type: 'object' } },
          lastKey: { type: 'string', nullable: true },
        },
      },
      ErrorResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: false },
          message: { type: 'string', example: 'Mensagem de erro' },
          details: { type: 'object', nullable: true },
        },
      },
    },
    responses: {
      NotFound: {
        description: 'Recurso não encontrado',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponse' },
          },
        },
      },
      ValidationError: {
        description: 'Dados inválidos na requisição',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponse' },
          },
        },
      },
      NoContent: {
        description: 'Operação concluída sem conteúdo',
      },
    },
  },
  paths: {
    '/api/emails': {
      post: {
        tags: ['Emails'], summary: 'Envia um email transacional pelo SMTP',
        description: 'Uso interno entre servidores. Remetente configurado no servidor. Sem anexos, CC ou CCO. Aceite SMTP nao confirma entrega. Sem repeticao automatica. Bloqueado no harness local.',
        security: [{ EmailServiceToken: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/EmailRequest' } } },
        },
        responses: {
          202: {
            description: 'Mensagem aceita pelo SMTP; entrega nao confirmada',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/EmailAccepted' } } },
          },
          400: { $ref: '#/components/responses/ValidationError' },
          401: { description: 'Chave de servico ausente ou invalida' },
          413: { description: 'Requisicao excede o limite HTTP do Express (100 KB)' },
          502: { description: 'Falha de autenticacao, conexao ou rejeicao SMTP' },
          503: { description: 'Configuracao ausente/invalida ou envio bloqueado no harness' },
          504: { description: 'Timeout SMTP; aceite desconhecido, nao repetir automaticamente' },
        },
      },
    },
    '/health': {
      get: {
        tags: ['Health'],
        summary: 'Verifica o status da API',
        responses: {
          200: {
            description: 'API funcionando',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', example: 'ok' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/api/candidates': {
      get: {
        tags: ['Candidates'],
        summary: 'Lista candidatos com paginação opcional',
        parameters: [
          {
            in: 'query',
            name: 'limit',
            schema: { type: 'integer', minimum: 1, maximum: 100 },
            description: 'Número máximo de itens retornados (padrão 20)',
          },
          {
            in: 'query',
            name: 'lastKey',
            schema: { type: 'string' },
            description: 'Cursor de paginação retornado em chamadas anteriores',
          },
        ],
        responses: {
          200: {
            description: 'Lista de candidatos',
            content: {
              'application/json': {
                schema: {
                  allOf: [
                    { $ref: '#/components/schemas/PaginatedResponse' },
                    {
                      properties: {
                        items: {
                          type: 'array',
                          items: { $ref: '#/components/schemas/Candidate' },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        },
      },
      post: {
        tags: ['Candidates'],
        summary: 'Cria um novo candidato',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Candidate' },
            },
          },
        },
        responses: {
          201: {
            description: 'Candidato criado',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Candidate' },
              },
            },
          },
          400: { $ref: '#/components/responses/ValidationError' },
        },
      },
    },

    '/api/candidates/by-job-guids': {
      get: {
        tags: ['Candidates'],
        summary: 'Lista candidaturas por guid_vaga (query string)',
        parameters: [
          {
            in: 'query',
            name: 'guid_vaga',
            required: true,
            schema: {
              type: 'array',
              items: { type: 'string' },
            },
            style: 'form',
            explode: true,
            description: 'Pode ser enviado repetido na query ou em formato CSV',
            example: ['JOB-GUID-001', 'JOB-GUID-002'],
          },
        ],
        responses: {
          200: {
            description: 'Lista de candidaturas filtradas por guid_vaga',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    data: {
                      type: 'object',
                      properties: {
                        items: {
                          type: 'array',
                          items: { $ref: '#/components/schemas/Candidate' },
                        },
                        total: { type: 'integer', example: 2 },
                      },
                    },
                  },
                },
              },
            },
          },
          400: { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/candidates/{id}': {
      get: {
        tags: ['Candidates'],
        summary: 'Busca candidato pelo ID',
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: {
            description: 'Candidato encontrado',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Candidate' },
              },
            },
          },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
      put: {
        tags: ['Candidates'],
        summary: 'Atualiza dados de um candidato',
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', additionalProperties: false, properties: {
                status: { type: 'string', enum: ['novo', 'entrevista-rh', 'entrevista-tecnica', 'proposta', 'contratado', 'rejeitado'] },
                status_origem: { type: 'string', enum: ['novo', 'entrevista-rh', 'entrevista-tecnica', 'proposta', 'contratado', 'rejeitado'], description: 'Etapa exibida no modal. Divergência com a etapa atual retorna 409. Metadado não persistido.' },
                anotacoes: { type: 'string', maxLength: 20000 },
                versao_anotacao: { type: 'integer', minimum: 0, description: 'Obrigatoria ao editar anotacoes de vaga compartilhada. A versao inicial e 0; conflito retorna 409.' },
              } },
            },
          },
        },
        responses: {
          200: {
            description: 'Candidato atualizado',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Candidate' },
              },
            },
          },
          400: { $ref: '#/components/responses/ValidationError' },
          409: { description: 'A candidatura ou a vaga mudou; recarregue antes de tentar novamente' },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
      delete: {
        tags: ['Candidates'],
        summary: 'Remove um candidato',
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          204: { $ref: '#/components/responses/NoContent' },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
    },
    '/api/companies': {
      get: {
        tags: ['Companies'],
        summary: 'Lista empresas com paginação opcional',
        parameters: [
          {
            in: 'query',
            name: 'limit',
            schema: { type: 'integer', minimum: 1, maximum: 100 },
            description: 'Número máximo de itens retornados (padrão 20)',
          },
          {
            in: 'query',
            name: 'lastKey',
            schema: { type: 'string' },
            description: 'Cursor de paginação retornado em chamadas anteriores',
          },
        ],
        responses: {
          200: {
            description: 'Lista de empresas',
            content: {
              'application/json': {
                schema: {
                  allOf: [
                    { $ref: '#/components/schemas/PaginatedResponse' },
                    {
                      properties: {
                        items: {
                          type: 'array',
                          items: { $ref: '#/components/schemas/Company' },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        },
      },
      post: {
        tags: ['Companies'],
        summary: 'Cria uma nova empresa',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Company' },
            },
          },
        },
        responses: {
          201: {
            description: 'Empresa criada',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Company' },
              },
            },
          },
          400: { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/companies/{id}': {
      get: {
        tags: ['Companies'],
        summary: 'Busca empresa pelo ID',
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: {
            description: 'Empresa encontrada',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Company' },
              },
            },
          },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
      put: {
        tags: ['Companies'],
        summary: 'Atualiza dados de uma empresa',
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Company' },
            },
          },
        },
        responses: {
          200: {
            description: 'Empresa atualizada',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Company' },
              },
            },
          },
          400: { $ref: '#/components/responses/ValidationError' },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
      delete: {
        tags: ['Companies'],
        summary: 'Remove uma empresa',
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          204: { $ref: '#/components/responses/NoContent' },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
    },
    '/api/users': {
      get: {
        tags: ['Users'],
        summary: 'Lista usuários com paginação opcional',
        parameters: [
          {
            in: 'query',
            name: 'limit',
            schema: { type: 'integer', minimum: 1, maximum: 100 },
            description: 'Número máximo de itens retornados (padrão 20)',
          },
          {
            in: 'query',
            name: 'lastKey',
            schema: { type: 'string' },
            description: 'Cursor de paginação retornado em chamadas anteriores',
          },
        ],
        responses: {
          200: {
            description: 'Lista de usuários',
            content: {
              'application/json': {
                schema: {
                  allOf: [
                    { $ref: '#/components/schemas/PaginatedResponse' },
                    {
                      properties: {
                        items: {
                          type: 'array',
                          items: { $ref: '#/components/schemas/User' },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        },
      },
      post: {
        tags: ['Users'],
        summary: 'Cria um novo usuário',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/User' },
            },
          },
        },
        responses: {
          201: {
            description: 'Usuário criado',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/User' },
              },
            },
          },
          400: { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/users/{id}': {
      get: {
        tags: ['Users'],
        summary: 'Busca usuário pelo ID',
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: {
            description: 'Usuário encontrado',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/User' },
              },
            },
          },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
      put: {
        tags: ['Users'],
        summary: 'Atualiza dados de um usuário',
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/User' },
            },
          },
        },
        responses: {
          200: {
            description: 'Usuário atualizado',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/User' },
              },
            },
          },
          400: { $ref: '#/components/responses/ValidationError' },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
      delete: {
        tags: ['Users'],
        summary: 'Remove um usuário',
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          204: { $ref: '#/components/responses/NoContent' },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
    },
    '/api/candidates/me/applications': {
      get: {
        tags: ['Candidates'],
        summary: 'Consulta o histórico do candidato autenticado ou uma candidatura por vaga',
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: 'query', name: 'guid_vaga', schema: { type: 'string' }, description: 'Quando informado, retorna a candidatura individual (ou null)' },
          { in: 'query', name: 'status', schema: { type: 'string', enum: ['open', 'closed', 'all'], default: 'open' }, description: 'Status atual da vaga; usado somente na consulta do histórico' },
        ],
        responses: {
          200: { description: 'Envelope data com items do histórico, ou uma candidatura individual quando guid_vaga é informado' },
          400: { description: 'Filtro inválido' },
          401: { description: 'Autenticação obrigatória' },
          403: { description: 'Perfil CANDIDATE obrigatório' },
        },
      },
    },
    '/api/jobs': {
      get: {
        tags: ['Jobs'],
        summary: 'Lista vagas abertas por padrão ou consulta o arquivo de encerradas',
        parameters: [
          {
            in: 'query', name: 'status',
            schema: { type: 'string', enum: ['open', 'closed'], default: 'open' },
            description: 'Filtra a listagem e a paginação pelo status da vaga',
          },
          {
            in: 'query',
            name: 'limit',
            schema: { type: 'integer', minimum: 1, maximum: 100 },
            description: 'Número máximo de itens retornados (padrão 20)',
          },
          {
            in: 'query',
            name: 'lastKey',
            schema: { type: 'string' },
            description: 'Cursor de paginação retornado em chamadas anteriores',
          },
        ],
        responses: {
          200: {
            description: 'Lista de vagas',
            content: {
              'application/json': {
                schema: {
                  allOf: [
                    { $ref: '#/components/schemas/PaginatedResponse' },
                    {
                      properties: {
                        items: {
                          type: 'array',
                          items: { $ref: '#/components/schemas/Job' },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        },
      },
      post: {
        tags: ['Jobs'],
        summary: 'Cria uma nova vaga',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/PrivateJob' },
            },
          },
        },
        responses: {
          201: {
            description: 'Vaga criada',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/PrivateJob' },
              },
            },
          },
          400: { $ref: '#/components/responses/ValidationError' },
        },
      },
    },
    '/api/jobs/{id}': {
      get: {
        tags: ['Jobs'],
        summary: 'Busca vaga pelo ID',
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: {
            description: 'Vaga encontrada',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Job' },
              },
            },
          },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
      put: {
        tags: ['Jobs'],
        summary: 'Atualiza dados de uma vaga',
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Job' },
            },
          },
        },
        responses: {
          200: {
            description: 'Vaga atualizada',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Job' },
              },
            },
          },
          400: { $ref: '#/components/responses/ValidationError' },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
      delete: {
        tags: ['Jobs'],
        summary: 'Remove uma vaga',
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          204: { $ref: '#/components/responses/NoContent' },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
    },
    '/api/jobs/mine': {
      get: {
        tags: ['Jobs'],
        summary: 'Lista vagas da empresa autenticada, incluindo encerradas e seus motivos privados',
        responses: {
          200: { description: 'Vagas pertencentes à empresa autenticada, incluindo papeis_responsaveis quando coletado', content: { 'application/json': { schema: { type: 'object', properties: { data: { type: 'object', properties: { items: { type: 'array', items: { $ref: '#/components/schemas/PrivateJob' } } } } } } } } },
          401: { description: 'Autenticação necessária' },
          403: { description: 'Acesso restrito ao perfil de empresa' },
        },
      },
    },
    '/api/jobs/{id}/close': {
      post: {
        tags: ['Jobs'],
        summary: 'Encerra uma vaga da empresa autenticada',
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: false,
          content: { 'application/json': { schema: { type: 'object', properties: { motivo_encerramento: { type: 'string', maxLength: 1000 }, ciclo: { type: 'integer', minimum: 1 } } } } },
        },
        responses: {
          200: { description: 'Vaga encerrada' },
          400: { $ref: '#/components/responses/ValidationError' },
          403: { description: 'Vaga não pertence à empresa autenticada' },
          404: { $ref: '#/components/responses/NotFound' },
          409: { description: 'O ciclo da vaga foi alterado por outra operação' },
        },
      },
    },
    '/api/jobs/{id}/reopen': {
      post: {
        tags: ['Jobs'], summary: 'Reabre uma vaga da empresa e inicia um novo ciclo',
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, content: { 'application/json': { schema: {
          type: 'object', required: ['ciclo'], properties: { ciclo: { type: 'integer', minimum: 1 } },
        } } } },
        responses: { 200: { description: 'Vaga aberta no novo ciclo; repetição do mesmo pedido não cria outro ciclo' },
          400: { $ref: '#/components/responses/ValidationError' },
          403: { description: 'Vaga não pertence à empresa autenticada' },
          404: { $ref: '#/components/responses/NotFound' },
          409: { description: 'O estado ou o ciclo da vaga mudou' } },
      },
    },
  },
};

swaggerDefinition.paths['/api/empresa/contexto'] = {
  get: {
    tags: ['Companies'], security: [{ bearerAuth: [] }], summary: 'Contexto empresarial do login autenticado',
    responses: {
      200: { description: 'Contexto atual; Recrutador recebe operarVagas false e gestores vazio.', content: {
        'application/json': { schema: { type: 'object', properties: { data: { type: 'object', properties: {
          modo: { type: 'string', enum: ['LEGADO', 'EMPRESA'] },
          empresa: { type: 'object', nullable: true, properties: { id: { type: 'string' }, nome: { type: 'string' } } },
          papel: { type: 'string', nullable: true, enum: ['GESTOR', 'RECRUTADOR'] },
          permissoes: { type: 'object', properties: { operarVagas: { type: 'boolean' } } },
          gestores: { type: 'array', items: { type: 'object', properties: { sub: { type: 'string' }, nome: { type: 'string' } } } },
        } } } } },
      } },
      401: { description: 'Autenticacao necessaria' }, 403: { description: 'Perfil ou vinculo sem acesso' },
      503: { description: 'Empresa em migracao ou suspensa' },
    },
  },
};
swaggerDefinition.paths['/api/jobs/mine/{id}'] = {
  get: {
    tags: ['Jobs'], security: [{ bearerAuth: [] }], summary: 'Detalhe privado de uma vaga acessivel ao gestor',
    parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
    responses: {
      200: { description: 'Vaga com autoria, responsavel e permissoes', content: { 'application/json': { schema: {
        type: 'object', properties: { data: { $ref: '#/components/schemas/PrivateJob' } },
      } } } },
      401: { description: 'Autenticacao necessaria' }, 403: { description: 'Vaga fora do escopo do gestor' },
      404: { description: 'Vaga ausente' },
    },
  },
};
swaggerDefinition.paths['/api/jobs/{id}/responsavel'] = {
  patch: {
    tags: ['Jobs'], security: [{ bearerAuth: [] }], summary: 'Troca o responsavel, inclusive em vaga encerrada',
    parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
    requestBody: { required: true, content: { 'application/json': { schema: {
      type: 'object', additionalProperties: false, required: ['gestor_responsavel_sub'],
      properties: { gestor_responsavel_sub: { type: 'string' } },
    } } } },
    responses: {
      200: { description: 'Responsavel alterado', content: { 'application/json': { schema: { type: 'object',
        properties: { data: { $ref: '#/components/schemas/PrivateJob' } } } } } },
      400: { description: 'Gestor destino invalido' }, 403: { description: 'Vaga fora do escopo do gestor' },
      409: { description: 'Vinculo ou dados alterados durante a operacao' },
    },
  },
};

const biFilter = (name, schema = { type: 'string', maxLength: 100 }) => ({ name, in: 'query', schema });
const biReportFilters = [biFilter('vacancy', { type: 'string', maxLength: 160 }), biFilter('status')];
const biCandidateFilters = [
  ...['text', 'city', 'seniority', 'model', 'contract', 'sector', 'area', 'team'].map(name => biFilter(name)),
  biFilter('page', { type: 'integer', minimum: 1, default: 1 }),
  ...['hardSkill', 'softSkill'].map(name => ({
    ...biFilter(name, { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 100 } }),
    style: 'form', explode: true,
  })),
];

const biOperation = (summary, parameters = [], csv = false) => ({
  get: {
    tags: ['BI'], security: [{ bearerAuth: [] }], summary, parameters,
    description: 'Sessão Supabase e UUID correspondente na lista de acesso do BI.',
    responses: {
      200: {
        description: csv ? 'CSV agregado com horários de coleta' : 'Resultado no envelope data',
        content: csv ? { 'text/csv': { schema: { type: 'string' } } } : {
          'application/json': { schema: { type: 'object', required: ['data'], properties: { data: { type: 'object' } } } },
        },
      },
      400: { $ref: '#/components/responses/ValidationError' },
      401: { description: 'Sessão ausente ou inválida' },
      403: { description: 'Acesso ao BI não permitido' },
      404: { description: 'Recurso não encontrado' },
      503: { description: 'Dependência obrigatória indisponível' },
    },
  },
});

Object.assign(swaggerDefinition.paths, {
  '/api/bi/access': biOperation('Confirma acesso ao BI'),
  '/api/bi/report': biOperation('Consulta os indicadores agregados do BI', biReportFilters),
  '/api/bi/export.csv': biOperation('Exporta os indicadores filtrados', biReportFilters, true),
  '/api/bi/filters': biOperation('Lista opções dos filtros de candidatos'),
  '/api/bi/candidates': biOperation('Busca cards de candidatos com filtros e paginação', biCandidateFilters),
  '/api/bi/candidates/{id}': biOperation('Consulta o perfil completo com metadados do currículo', [
    { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
  ]),
});

const swaggerSpec = swaggerJsdoc({ definition: swaggerDefinition, apis: [] });

module.exports = { swaggerSpec };
