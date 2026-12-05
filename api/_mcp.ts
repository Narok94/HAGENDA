import express from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { installMcpOAuth, hasMcpAccess, mcpScope, oauthConfig } from './_mcp-oauth.js';
import { AgendaInputError, consultation, consultAgenda, registration, registerAppointment } from './_mcp-agenda.js';

export function createMcpRouter(getDb: () => Promise<any>) {
  const router = express.Router();
  installMcpOAuth(router, getDb);

  router.all('/api/mcp', async (req, res, next) => {
    const config = oauthConfig();
    res.set('Cache-Control', 'no-store');
    if (!config) return res.sendStatus(404);
    if (req.get('host') !== config.host) return res.sendStatus(421);
    const origin = req.get('origin');
    if (origin && ![config.origin, 'https://chatgpt.com'].includes(origin)) return res.sendStatus(403);
    const bearer = req.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1];
    const challenge = `Bearer resource_metadata="${config.metadataUri}", scope="${mcpScope}"`;
    try {
      if (!bearer || !await hasMcpAccess(await getDb(), config, bearer)) {
        return res.set('WWW-Authenticate', bearer ? challenge + ', error="invalid_token"' : challenge).sendStatus(401);
      }
      next();
    } catch {
      res.sendStatus(503);
    }
  });

  router.post('/api/mcp', express.json({ limit: '32kb' }), async (req, res) => {
    const server = new McpServer({ name: 'HAGENDA', version: '1.0.0' });
    const annotations = { destructiveHint: false, idempotentHint: true, openWorldHint: false };
    const securitySchemes = [{ type: 'oauth2', scopes: [mcpScope] }];
    const run = async (operation: () => Promise<Record<string, unknown>>) => {
      try {
        const structuredContent = await operation();
        return { structuredContent, content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }] };
      } catch (error) {
        const text = error instanceof AgendaInputError ? error.message : 'Não foi possível acessar a agenda. Tente novamente.';
        return { isError: true, content: [{ type: 'text' as const, text }] };
      }
    };
    server.registerTool('consultar_compromissos', {
      title: 'Consultar compromissos do HAGENDA',
      description: 'Consulta compromissos e ocorrências recorrentes em um intervalo de datas no fuso de Brasília.',
      inputSchema: consultation,
      annotations: { ...annotations, readOnlyHint: true },
      _meta: { securitySchemes },
    }, input => run(() => consultAgenda(getDb, input)));
    server.registerTool('cadastrar_compromisso', {
      title: 'Cadastrar compromisso no HAGENDA',
      description: 'Cadastra um compromisso, avulso ou recorrente, no fuso de Brasília. Informe os dados confirmados pelo proprietário.',
      inputSchema: registration,
      annotations: { ...annotations, readOnlyHint: false },
      _meta: { securitySchemes },
    }, input => run(() => registerAppointment(getDb, input)));

    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.once('close', () => { void server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch {
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Erro interno' }, id: null });
      else res.end();
    }
  });

  // The stateless transport returns completed JSON responses and has no SSE stream or session to close.
  router.all('/api/mcp', (_req, res) => res.set('Allow', 'POST').sendStatus(405));
  return router;
}
