import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createMcpRouter } from '../api/_mcp.js';
import { mcpOAuthMigration } from '../api/_mcp-oauth.js';
import { installAccess } from '../api/_access.js';
import { installTaskPersistence, migrateTaskPersistence } from '../api/_persistence.js';
import { migrateReminders } from '../api/_reminders.js';

test('OAuth e ferramentas MCP com compromissos fictícios em PostgreSQL em memória', async t => {
  const db = new PGlite();
  const sql = (parts: TemplateStringsArray, ...values: unknown[]) => {
    const query = parts.reduce((text, part, i) => text + (i ? '$' + i : '') + part, '');
    return { query, values, then: (resolve: any, reject: any) =>
      db.query(query, values).then(result => result.rows).then(resolve, reject) };
  };
  sql.query = (query: string, values: unknown[]) => db.query(query, values).then(result => result.rows);
  sql.transaction = (queries: ReturnType<typeof sql>[]) => db.transaction(async tx => {
    const results = [];
    for (const { query, values } of queries) results.push((await tx.query(query, values)).rows);
    return results;
  });
  t.after(() => db.close());
  await migrateTaskPersistence(sql);
  await migrateReminders(sql);
  await sql.transaction(mcpOAuthMigration(sql));

  const owner = 'S'.repeat(43);
  const appToken = 'T'.repeat(43);
  const app = express();
  app.use(createMcpRouter(async () => sql));
  const existing = express.Router();
  existing.use(express.json());
  installAccess(existing);
  installTaskPersistence(existing, () => sql);
  app.use('/api', existing);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  const resource = origin + '/api/mcp';
  const vars = { NODE_ENV: 'test', MCP_PUBLIC_ORIGIN: origin, MCP_OWNER_SECRET: owner, APP_ACCESS_TOKEN: appToken };
  const previous = Object.fromEntries(Object.keys(vars).map(key => [key, process.env[key]]));
  Object.assign(process.env, vars);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const anonymous = await fetch(resource);
  assert.equal(anonymous.status, 401);
  const metadataUrl = origin + '/.well-known/oauth-protected-resource/api/mcp';
  assert.ok(anonymous.headers.get('www-authenticate')?.includes(metadataUrl));
  assert.equal((await (await fetch(metadataUrl)).json()).resource, resource);
  const discovery = await (await fetch(origin + '/.well-known/oauth-authorization-server')).json();
  assert.deepEqual(discovery.code_challenge_methods_supported, ['S256']);
  assert.equal(discovery.issuer, origin);
  assert.equal((await fetch(resource, { headers: { Authorization: 'Bearer ' + appToken } })).status, 401);
  assert.equal((await fetch(resource, { headers: { Origin: 'https://nao-autorizado.invalid' } })).status, 403);

  const verifier = 'V'.repeat(43);
  const callback = 'https://chatgpt.com/connector_platform_oauth_redirect';
  const params = {
    client_id: 'https://chatgpt.com/oauth/client.json', redirect_uri: callback,
    response_type: 'code', resource, scope: 'agenda:access', state: 'estado-ficticio',
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  };
  const authorize = (extra: Record<string, string>, requestOrigin: string | null = origin) => fetch(discovery.authorization_endpoint, {
    method: 'POST', redirect: 'manual', headers: requestOrigin === null ? {} : { Origin: requestOrigin },
    body: new URLSearchParams({ ...params, decision: 'allow', owner_secret: owner, ...extra }),
  });
  const form = await fetch(discovery.authorization_endpoint + '?' + new URLSearchParams(params));
  assert.equal(form.headers.get('referrer-policy'), 'strict-origin');
  assert.match(await form.text(), /Autorizar ChatGPT no HAGENDA/);
  assert.equal((await authorize({ redirect_uri: 'https://outro.invalid' })).status, 400);
  assert.equal((await authorize({}, 'https://outro.invalid')).status, 403);
  assert.equal((await authorize({}, 'null')).status, 403);
  assert.equal((await authorize({}, null)).status, 403);
  const denied = await authorize({ owner_secret: 'X'.repeat(43) });
  assert.equal(new URL(denied.headers.get('location')!).searchParams.get('error'), 'access_denied');
  const granted = await authorize({});
  const redirect = new URL(granted.headers.get('location')!);
  assert.equal(granted.status, 303);
  assert.equal(granted.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(redirect.origin + redirect.pathname, callback);
  assert.equal(redirect.searchParams.get('iss'), origin);
  assert.equal(redirect.searchParams.get('state'), params.state);
  const code = redirect.searchParams.get('code');
  assert.ok(code);

  const exchange = (body: Record<string, string>) => fetch(discovery.token_endpoint, {
    method: 'POST', body: new URLSearchParams({ client_id: params.client_id, resource, ...body }),
  });
  const codeGrant = { grant_type: 'authorization_code', code, redirect_uri: callback, code_verifier: verifier };
  assert.equal((await exchange({ ...codeGrant, resource: origin })).status, 400);
  assert.equal((await exchange({ ...codeGrant, code_verifier: 'X'.repeat(43) })).status, 400);
  const [first, second] = await Promise.all([exchange(codeGrant), exchange(codeGrant)]);
  assert.deepEqual([first.status, second.status].sort(), [200, 400]);
  const issued = await (first.ok ? first : second).json();
  const refreshGrant = { grant_type: 'refresh_token', refresh_token: issued.refresh_token };
  const refresh = await exchange(refreshGrant);
  assert.equal(refresh.status, 200);
  assert.equal((await exchange(refreshGrant)).status, 400);
  // Muse uses its own client id and fixed callback.
  const museCallback = 'https://agent.meta.ai/api/hatch/oauth/callback';
  const museParams = { ...params, client_id: 'muse-client-ficticio', redirect_uri: museCallback };
  const museForm = await fetch(discovery.authorization_endpoint + '?' + new URLSearchParams(museParams));
  assert.match(await museForm.text(), /Autorizar Muse no HAGENDA/);
  const museGranted = await fetch(discovery.authorization_endpoint, {
    method: 'POST', redirect: 'manual', headers: { Origin: origin },
    body: new URLSearchParams({ ...museParams, decision: 'allow', owner_secret: owner }),
  });
  const museRedirect = new URL(museGranted.headers.get('location')!);
  assert.equal(museRedirect.origin + museRedirect.pathname, museCallback);
  const museCode = museRedirect.searchParams.get('code');
  assert.ok(museCode);
  const museExchange = (body: Record<string, string>) => fetch(discovery.token_endpoint, {
    method: 'POST', body: new URLSearchParams({ client_id: museParams.client_id, resource, ...body }),
  });
  const museIssued = await (await museExchange({
    grant_type: 'authorization_code', code: museCode, redirect_uri: museCallback, code_verifier: verifier,
  })).json();
  assert.ok(museIssued.access_token);
  assert.equal((await museExchange({
    grant_type: 'refresh_token', refresh_token: museIssued.refresh_token,
  })).status, 200);
  const token = (await refresh.json()).access_token;
  const headers = { Authorization: 'Bearer ' + token };
  const rest = await fetch(origin + '/api/tasks', { headers });
  assert.equal(rest.status, 401);
  assert.equal((await fetch(resource, { method: 'DELETE', headers })).status, 405);

  const client = new Client({ name: 'teste-ficticio', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(resource), {
    requestInit: { headers },
  });
  await client.connect(transport);
  const listed = (await client.listTools()).tools;
  assert.deepEqual(listed.map(tool => tool.name), ['consultar_compromissos', 'cadastrar_compromisso']);
  assert.deepEqual(listed.map(tool => tool.annotations?.readOnlyHint), [true, false]);
  assert.equal(listed[1].inputSchema.additionalProperties, false);
  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
  const write = (args: Record<string, unknown>) => call('cadastrar_compromisso', args);
  const nominal = { titulo: 'Sessão fictícia', horario: '09:30', data: '2028-02-29' };
  try {
    assert.equal((await write({ ...nominal, data: '2027-02-29' })).isError, true);
    assert.equal((await write({ ...nominal, horario: '09:30-03:00' })).isError, true);
    assert.equal((await write({ ...nominal, version: '0' })).isError, true);
    assert.equal((await call('excluir_compromisso', {})).isError, true);
    assert.equal((await write({ ...nominal, recorrencia: 'semanal', diasDaSemana: [2, 2] })).isError, true);
    assert.equal((await write({ ...nominal, recorrencia: 'semanal', diasDaSemana: [2] })).isError, true);
    const [created, duplicate] = await Promise.all([write(nominal), write({
      ...nominal, titulo: '  SESSÃO   fictícia  ',
    })]);
    assert.equal(Number(!!created.isError) + Number(!!duplicate.isError), 1);
    const monthly = { titulo: 'Fechamento fictício', horario: '20:00', recorrencia: 'mensal', data: '2028-01-31' };
    assert.ok((await write(monthly)).structuredContent);
    assert.equal((await write({ ...monthly, data: '2028-03-31' })).isError, true);
    const seed = await fetch(origin + '/api/tasks', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + appToken },
      body: JSON.stringify({ id: 'legado-ficticio', title: 'Rotina fictícia', category: 'Geral', icon: 'Circle',
        time: '08:00', date: '', recurrence: 'semanal', recurrenceDay: '2' }),
    });
    assert.equal(seed.status, 200);
    assert.equal((await write({ titulo: 'Rotina fictícia', horario: '08:00', recorrencia: 'semanal', diasDaSemana: [2] })).isError, true);
    const weekly = { titulo: 'Oficina fictícia', horario: '11:00', recorrencia: 'semanal', diasDaSemana: [2, 4] };
    assert.ok((await write(weekly)).structuredContent);
    assert.equal((await write({ ...weekly, diasDaSemana: [4, 2] })).isError, true);
    const result = await call('consultar_compromissos', { inicio: '2028-02-28', fim: '2028-03-02' });
    const data = result.structuredContent as { fusoHorario: string; compromissos: { titulo: string; data: string }[] };
    assert.equal(data.fusoHorario, 'America/Sao_Paulo');
    assert.deepEqual(data.compromissos.map(row =>
      [row.titulo.toLowerCase().replace(/ +/g, ' '), row.data]), [
      ['rotina fictícia', '2028-02-29'], ['sessão fictícia', '2028-02-29'],
      ['oficina fictícia', '2028-02-29'], ['oficina fictícia', '2028-03-02'],
    ]);
    assert.equal((await call('consultar_compromissos', { inicio: '2028-02-28', fim: '2028-05-02' })).isError, true);
    process.env.MCP_OWNER_SECRET = 'R'.repeat(43);
    assert.equal((await fetch(resource, { headers })).status, 401);
  } finally {
    await client.close();
  }
});
