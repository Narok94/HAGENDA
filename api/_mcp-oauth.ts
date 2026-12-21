import { createHash, randomBytes } from 'node:crypto';
import express, { type Router } from 'express';
import { secureEqual } from './_reminder-policy.js';

const SCOPE = 'agenda:access';
const CLIENTS = [
  { name: 'ChatGPT', clientId: 'https://chatgpt.com/oauth/client.json',
    redirectUri: 'https://chatgpt.com/connector_platform_oauth_redirect' },
  // Muse registers its own client id; the fixed callback plus the owner
  // secret on the consent form are what gate this client.
  { name: 'Muse', clientId: null,
    redirectUri: 'https://agent.meta.ai/api/hatch/oauth/callback' },
] as const;
type McpClient = typeof CLIENTS[number];
const findClient = (clientId: unknown, redirectUri: unknown): McpClient | undefined =>
  CLIENTS.find(client => client.redirectUri === redirectUri &&
    (client.clientId === clientId ||
      (client.clientId === null && typeof clientId === 'string' && clientId.length > 0 && clientId.length <= 512)));
const OAUTH = '/api/mcp-oauth';
const RESOURCE_METADATA = '/.well-known/oauth-protected-resource';
const ACCESS_SECONDS = 15 * 60;
const randomToken = () => randomBytes(32).toString('base64url');
const hash = (value: string) => createHash('sha256').update(value).digest('base64url');
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;

export function oauthConfig() {
  const origin = process.env.MCP_PUBLIC_ORIGIN;
  const ownerSecret = process.env.MCP_OWNER_SECRET;
  if (!origin || !ownerSecret || !tokenPattern.test(ownerSecret)) return;
  let url: URL;
  try { url = new URL(origin); } catch { return; }
  const local = process.env.NODE_ENV !== 'production' && url.protocol === 'http:' &&
    ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.origin !== origin || (url.protocol !== 'https:' && !local)) return;
  const resource = origin + '/api/mcp';
  return {
    origin, host: url.host, resource, ownerSecret,
    metadataUri: origin + RESOURCE_METADATA + '/api/mcp',
    // A change to the owner credential or deployment identity revokes all existing grants.
    bindings: CLIENTS.map(client => hash(JSON.stringify(
      [origin, resource, client.clientId ?? client.name, client.redirectUri, SCOPE, ownerSecret]))),
  };
}

export function mcpOAuthMigration(sql: any) {
  return [sql`CREATE TABLE IF NOT EXISTS mcp_oauth_grants (
    token_hash TEXT PRIMARY KEY,
    binding TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('code', 'access', 'refresh')),
    challenge TEXT,
    expires_at TIMESTAMPTZ NOT NULL
  )`, sql`CREATE INDEX IF NOT EXISTS mcp_oauth_grants_expiry_idx ON mcp_oauth_grants (expires_at)`];
}

export async function hasMcpAccess(sql: any, config: NonNullable<ReturnType<typeof oauthConfig>>, bearer: string) {
  if (!tokenPattern.test(bearer)) return false;
  // Direct owner-key access (API-key style), for clients that cannot complete OAuth redirects.
  if (secureEqual(bearer, config.ownerSecret)) return true;
  const [grant] = await sql`SELECT 1 FROM mcp_oauth_grants
    WHERE token_hash=${hash(bearer)} AND binding = ANY(${config.bindings})
      AND kind='access' AND expires_at > now()`;
  return !!grant;
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

export function installMcpOAuth(router: Router, getDb: () => Promise<any>) {
  const resourcePaths = [RESOURCE_METADATA, RESOURCE_METADATA + '/api/mcp'];
  const authorize = OAUTH + '/authorize';
  const token = OAUTH + '/token';
  const discovery = '/.well-known/oauth-authorization-server';
  const form = express.urlencoded({ extended: false, limit: '8kb', parameterLimit: 20 });

  router.use([...resourcePaths, discovery, authorize, token], (req, res, next) => {
    const config = oauthConfig();
    res.set('Cache-Control', 'no-store');
    if (!config) return res.sendStatus(404);
    if (req.get('host') !== config.host) return res.sendStatus(421);
    res.locals.oauth = config;
    next();
  });

  router.get(resourcePaths, (_req, res) => {
    const { origin, resource } = res.locals.oauth;
    res.json({ resource, authorization_servers: [origin], scopes_supported: [SCOPE], bearer_methods_supported: ['header'] });
  });

  router.get(discovery, (_req, res) => {
    const { origin } = res.locals.oauth;
    res.json({
      issuer: origin,
      authorization_endpoint: origin + authorize,
      token_endpoint: origin + token,
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: [SCOPE],
    });
  });

  router.route(authorize)
    .get(handleAuthorization)
    .post(form, handleAuthorization);

  async function handleAuthorization(req: express.Request, res: express.Response) {
    const config = res.locals.oauth;
    const fields = req.method === 'POST' ? req.body : req.query;
    res.set({
      'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' https://chatgpt.com https://agent.meta.ai",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
    const requestOrigin = req.get('origin');
    // Some browsers send Origin: null for this form; the owner secret below is the gate.
    if (req.method === 'POST' && requestOrigin && requestOrigin !== 'null' && requestOrigin !== config.origin) {
      return res.sendStatus(403);
    }
    const client = fields && findClient(fields.client_id, fields.redirect_uri);
    if (!client) return res.status(400).json({ error: 'invalid_request' });
    const binding = config.bindings[CLIENTS.indexOf(client)];
    const state = fields.state;
    const callback = (name: 'code' | 'error', value: string) => {
      const url = new URL(client.redirectUri);
      url.searchParams.set('iss', config.origin);
      if (typeof state === 'string' && state.length <= 1024) url.searchParams.set('state', state);
      url.searchParams.set(name, value);
      return res.redirect(303, url.href);
    };
    if (typeof state !== 'string' || !state || state.length > 1024 || fields.resource !== config.resource ||
        typeof fields.code_challenge !== 'string' || !tokenPattern.test(fields.code_challenge) ||
        fields.code_challenge_method !== 'S256') return callback('error', 'invalid_request');
    if (fields.response_type !== 'code') return callback('error', 'unsupported_response_type');
    if (fields.scope !== undefined && fields.scope !== SCOPE) return callback('error', 'invalid_scope');

    if (req.method === 'POST' && fields.decision === 'deny') return callback('error', 'access_denied');
    if (req.method === 'GET' || fields.decision !== 'allow' || typeof fields.owner_secret !== 'string' || !secureEqual(fields.owner_secret, config.ownerSecret)) {
      const inputs = {
        client_id: fields.client_id, redirect_uri: client.redirectUri, response_type: 'code', state,
        resource: config.resource, code_challenge: fields.code_challenge, code_challenge_method: 'S256', scope: SCOPE,
      };
      // A native form POST sends Origin: null under no-referrer. Share only the
      // origin on submission, and keep no-referrer on the callback redirect.
      return res.set('Referrer-Policy', 'strict-origin').type('html').send(`<!doctype html><html lang="pt-BR"><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>Autorizar ${client.name} no HAGENDA</title><main><h1>Autorizar ${client.name} no HAGENDA</h1>
        <p>Permita ao ${client.name} consultar e cadastrar compromissos na sua agenda.</p>
        ${req.method === 'POST' ? '<p style="color:#b00020"><strong>Chave incorreta.</strong> Confira a chave cadastrada na Vercel e tente de novo.</p>' : ''}
        <form method="post" action="${authorize}">${Object.entries(inputs).map(([key, value]) =>
          `<input type="hidden" name="${key}" value="${escapeHtml(value)}">`).join('')}
        <label>Chave do proprietário para o MCP <input name="owner_secret" type="password" autocomplete="off"></label>
        <button type="submit" name="decision" value="allow">Autorizar</button>
        <button type="submit" name="decision" value="deny">Cancelar</button></form></main></html>`);
    }

    try {
      const sql = await getDb();
      const code = randomToken();
      await sql`WITH expired AS (DELETE FROM mcp_oauth_grants WHERE expires_at <= now())
        INSERT INTO mcp_oauth_grants (token_hash, binding, kind, challenge, expires_at)
        VALUES (${hash(code)}, ${binding}, 'code', ${fields.code_challenge}, now() + interval '5 minutes')`;
      return callback('code', code);
    } catch {
      return callback('error', 'temporarily_unavailable');
    }
  }

  router.post(token, form, async (req, res) => {
    const config = res.locals.oauth;
    const fields = req.body ?? {};
    if (!req.is('application/x-www-form-urlencoded')) return res.status(400).json({ error: 'invalid_request' });
    const client = findClient(fields.client_id,
      fields.redirect_uri ?? (CLIENTS.find(c => c.clientId === fields.client_id) ?? CLIENTS[1]).redirectUri);
    if (!client || req.get('authorization') || fields.client_secret !== undefined ||
        fields.client_assertion !== undefined) return res.status(400).json({ error: 'invalid_client' });
    const binding = config.bindings[CLIENTS.indexOf(client)];
    if (fields.scope !== undefined && fields.scope !== SCOPE) return res.status(400).json({ error: 'invalid_scope' });
    const isCode = fields.grant_type === 'authorization_code';
    if (!isCode && fields.grant_type !== 'refresh_token') {
      return res.status(400).json({ error: 'unsupported_grant_type' });
    }
    // On refresh an omitted resource keeps the original audience.
    if ((isCode || fields.resource !== undefined) && fields.resource !== config.resource) {
      return res.status(400).json({ error: 'invalid_target' });
    }
    const credential = isCode ? fields.code : fields.refresh_token;
    if (typeof credential !== 'string' || !tokenPattern.test(credential) ||
        (isCode && (fields.redirect_uri !== client.redirectUri || typeof fields.code_verifier !== 'string' ||
          !verifierPattern.test(fields.code_verifier)))) return res.status(400).json({ error: 'invalid_grant' });

    try {
      const sql = await getDb();
      const access = randomToken();
      const refresh = randomToken();
      const kind = isCode ? 'code' : 'refresh';
      const challenge = isCode ? hash(fields.code_verifier) : null;
      // Consuming a grant and storing both new credentials are one database statement.
      const rows = await sql`WITH consumed AS (
        DELETE FROM mcp_oauth_grants WHERE token_hash=${hash(credential)} AND binding=${binding}
          AND kind=${kind} AND expires_at > now() AND challenge IS NOT DISTINCT FROM ${challenge}
        RETURNING binding
      )
      INSERT INTO mcp_oauth_grants (token_hash, binding, kind, expires_at)
      SELECT issued.token_hash, consumed.binding, issued.kind, now() + issued.ttl
      FROM consumed CROSS JOIN (VALUES
        (${hash(access)}::text, 'access', interval '15 minutes'),
        (${hash(refresh)}::text, 'refresh', interval '30 days')
      ) AS issued(token_hash, kind, ttl)
      RETURNING kind`;
      if (!rows.length) return res.status(400).json({ error: 'invalid_grant' });
      res.set('Pragma', 'no-cache').json({
        access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS,
        refresh_token: refresh, scope: SCOPE,
      });
    } catch {
      res.status(503).json({ error: 'temporarily_unavailable' });
    }
  });
}

export const mcpScope = SCOPE;
