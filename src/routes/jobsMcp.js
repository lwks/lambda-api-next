const express = require('express');
const {
  McpServer,
  WebStandardStreamableHTTPServerTransport,
  createMcpHandler,
  isLegacyRequest,
} = require('@modelcontextprotocol/server');
const { z } = require('zod');
const { createPublicJobSearch } = require('../services/publicJobSearch');
const { ValidationError } = require('../utils/errors');
const { logger } = require('../utils/logger');
const { jobsMcpOAuth } = require('../auth/mcpOAuth');

const ALLOWED_ORIGINS = new Set(['https://clusterjobs.com.br', 'https://claude.ai', 'https://chatgpt.com']);
const REQUEST_LIMIT = 16 * 1024;
const SEARCH_TITLE = 'Buscar vagas do ClusterJobs';
const searchInput = z.strictObject({
  palavra_chave: z.string().trim().min(1).max(200).optional().describe('Cargo ou palavra-chave.'),
  cidade: z.string().trim().min(1).max(160).optional().describe('Cidade cadastrada na vaga.'),
  uf: z.string().trim().regex(/^[a-z]{2}$/i).optional().describe('Sigla da UF cadastrada, por exemplo SP.'),
  modalidade: z.string().trim().min(1).max(30).optional().describe('Remoto, híbrido ou presencial.'),
  cursor: z.string().max(2000).optional().describe('Cursor da resposta anterior com os mesmos filtros.'),
});
const searchOutput = z.object({
  vagas: z.array(z.object({
    titulo: z.string(),
    empresa: z.string().optional(),
    cidade: z.string().optional(),
    uf: z.string().optional(),
    modalidade: z.enum(['remoto', 'híbrido', 'presencial']).optional(),
    url: z.url(),
  })),
  proximo_cursor: z.string().optional(),
});

function createJobsMcpHandler(listPage, oauth = jobsMcpOAuth) {
  const search = createPublicJobSearch(listPage);
  const buildServer = () => {
    const server = new McpServer({ name: 'clusterjobs', title: 'ClusterJobs Vagas', version: '1.0.0' }, {
      capabilities: { tools: { listChanged: false } },
      instructions: 'Use buscar_vagas para consultar vagas públicas abertas. Cidade e UF indicam o local cadastrado, inclusive em vagas remotas. Se houver proximo_cursor, ainda pode haver resultados mesmo quando a lista inicial está vazia. Retome com os mesmos filtros.',
    });

    server.registerTool('buscar_vagas', {
      title: SEARCH_TITLE,
      description: 'Consulta vagas públicas abertas com filtros combináveis por palavra-chave, cidade, UF e modalidade. Retorna links oficiais do ClusterJobs.',
      inputSchema: searchInput,
      outputSchema: searchOutput,
      annotations: { title: SEARCH_TITLE, readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    }, async input => {
      try {
        const result = await search(input);
        return {
          structuredContent: result,
          content: [{ type: 'text', text: JSON.stringify(result) }],
        };
      } catch (err) {
        const invalid = err instanceof ValidationError;
        if (!invalid) logger.error('MCP job search failed', { errorName: err.name });
        return {
          isError: true,
          content: [{ type: 'text', text: invalid ? err.message : 'Busca indisponível. Tente novamente.' }],
        };
      }
    });

    return server;
  };
  const modern = createMcpHandler(buildServer, {
    legacy: 'reject',
    maxRequestBodySize: REQUEST_LIMIT,
    // The tool list is static. Reject listen requests before opening an SSE stream.
    maxSubscriptions: 0,
  });

  return {
    async fetch(request) {
      const challenge = await oauth.challenge(request);
      if (challenge) return challenge;
      if (!(await isLegacyRequest(request, undefined, { maxRequestBodySize: REQUEST_LIMIT }))) {
        return modern.fetch(request);
      }
      // The SDK's default legacy fallback streams SSE. JSON works for this tool
      // and keeps the Lambda adapter and intermediate proxies in buffered mode.
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
        maxRequestBodySize: REQUEST_LIMIT,
      });
      const server = buildServer();
      try {
        await server.connect(transport);
        return await transport.handleRequest(request);
      } finally {
        await server.close();
      }
    },
  };
}

function createJobsMcpRouter(listPage, oauth = jobsMcpOAuth) {
  const router = express.Router();
  const handler = createJobsMcpHandler(listPage, oauth);

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.vary('Origin');
    const origin = req.get('origin');
    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return res.status(403).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Origin not allowed' } });
    }
    if (origin) res.set({
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Expose-Headers': 'WWW-Authenticate, MCP-Protocol-Version',
    });
    return next();
  });

  router.options('/', (req, res) => res.set({
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, MCP-Protocol-Version, MCP-Method, MCP-Name',
  }).sendStatus(204));

  router.post('/', express.raw({ type: () => true, limit: REQUEST_LIMIT }), async (req, res, next) => {
    try {
      const response = await handler.fetch(new Request('http://localhost/mcp', {
        method: 'POST',
        headers: req.headers,
        body: req.body?.length ? req.body : undefined,
      }));
      res.status(response.status);
      response.headers.forEach((value, key) => res.set(key, value));
      return res.end(Buffer.from(await response.arrayBuffer()));
    } catch (err) {
      return next(err);
    }
  });

  router.all('/', async (req, res, next) => {
    try {
      const challenge = await oauth.challenge({ headers: new Headers(req.headers) });
      if (!challenge) return res.set('Allow', 'POST, OPTIONS').sendStatus(405);
      challenge.headers.forEach((value, key) => res.set(key, value));
      return res.status(challenge.status).end(Buffer.from(await challenge.arrayBuffer()));
    } catch (err) {
      return next(err);
    }
  });
  return router;
}

module.exports = { createJobsMcpHandler, createJobsMcpRouter };
