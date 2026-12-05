# HAGENDA no ChatGPT Business

O servidor MCP usa Streamable HTTP em `/api/mcp` e a mesma base Neon da agenda. Ele oferece duas ferramentas.

| Ferramenta | Operação |
| --- | --- |
| `consultar_compromissos` | Lista ocorrências de hoje ou de um intervalo inclusivo de até 31 dias, em páginas de 50. |
| `cadastrar_compromisso` | Cria um compromisso avulso, semanal ou mensal. |

A consulta e o cadastro usam `America/Sao_Paulo`. Informe datas no formato `AAAA-MM-DD` e horários em `HH:mm`, no horário de Brasília. Em um cadastro semanal, informe os dias da semana (0 para domingo e 6 para sábado) e omita a data. Em um cadastro mensal, a data identifica a primeira ocorrência e o dia que se repete. Meses sem esse dia são pulados.

A verificação de duplicidade usa o título com caixa e espaços normalizados, o horário e o padrão de agenda. Para um compromisso avulso, compara a data. Para recorrência semanal, compara o conjunto de dias. Para recorrência mensal, compara o dia do mês. Esse controle vale para criações via MCP, incluindo novas tentativas e solicitações simultâneas. O MCP concede somente consulta e criação.

## Configurar no ambiente do HAGENDA

1. Defina `MCP_PUBLIC_ORIGIN` com a origem HTTPS canônica, por exemplo `https://agenda.exemplo.com`, sem barra final ou caminho.
2. Gere e armazene `MCP_OWNER_SECRET` em um gerenciador de senhas e nas variáveis privadas do servidor. Use uma chave exclusiva para o MCP.
   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```
3. Mantenha a configuração atual de `DATABASE_URL` e `APP_ACCESS_TOKEN`. Na primeira autorização válida, a aplicação prepara a tabela `mcp_oauth_grants` no mesmo Neon. A conexão precisa da permissão de criação que a aplicação já usa nas migrações.
4. Disponibilize manualmente a versão em um endereço HTTPS acessível pelo ChatGPT, encaminhando `/api/mcp`, `/api/mcp-oauth/*` e as rotas OAuth em `/.well-known/` à aplicação. As configurações Vercel do repositório já incluem os encaminhamentos.

## Conectar no ChatGPT

1. Abra **Plugins** no ChatGPT Web, no workspace Business. Como administrador ou proprietário do workspace, selecione **+ → Add custom MCP server**.
2. Nomeie a conexão **HAGENDA** e informe `https://agenda.exemplo.com/api/mcp`, com o domínio configurado. Escolha **OAuth** com descoberta automática e **CIMD** se houver seleção do método de cadastro do cliente. A conexão usa o cliente estável `https://chatgpt.com/oauth/client.json`, com redirecionamento em `https://chatgpt.com/connector_platform_oauth_redirect`.
3. Revise a confirmação do ChatGPT e crie a conexão. Quando abrir a tela **Autorizar ChatGPT no HAGENDA**, confira o domínio do seu HAGENDA e digite `MCP_OWNER_SECRET` nessa tela.
4. Confira se a lista de ferramentas mostra consulta e cadastro. Selecione **HAGENDA** em uma conversa. Para testar também o cadastro com dados fictícios, use uma instância de teste com banco separado da agenda real.

Mantenha a chave com o proprietário da agenda. O fluxo usa PKCE S256, código de uso único, token de acesso de 15 minutos e renovação rotativa com validade de 30 dias. Os tokens ficam vinculados ao endereço do MCP e são armazenados em hash. Para revogar todas as autorizações, substitua `MCP_OWNER_SECRET` por uma chave nova e refaça a conexão. Para desabilitar a integração, remova `MCP_PUBLIC_ORIGIN` ou `MCP_OWNER_SECRET` da configuração.

[Conexões MCP no ChatGPT Business](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) · [OAuth e CIMD no ChatGPT](https://developers.openai.com/plugins/build/auth)

## Verificar localmente com dados fictícios

```sh
node --import tsx --test tests/mcp.test.ts tests/persistence.test.ts
npm run lint
```

O teste MCP sobe um servidor HTTP local e usa PGlite em memória. Ele cobre descoberta OAuth, autorização exclusiva do proprietário, PKCE, repetição de códigos e tokens de renovação, descoberta das duas ferramentas, recorrências, dados inválidos e duplicidades concorrentes.
