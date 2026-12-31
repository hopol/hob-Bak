# 用一份 `api.json` 接 HTTP 接口

对方有 JSON 接口、每个工具正好是一次请求时，插件不用写程序：`mcp.json` 指到一份 `api.json`，由 Hob 按它发请求。要连着调几次、要解析网页或 XML、要先登录换令牌的，写程序。

```json
{ "mcpServers": { "books": { "api": "api.json", "headers": { "Authorization": "Bearer ${user_config.API_KEY}" } } } }
```

密钥放在 `mcp.json` 这一项里，按对方文档选一种：`headers`、`query`（写在网址参数里）、`basic: { "username", "password" }`，或者下面的 `oauth`。`api.json` 里只有 `baseUrl` 能用 `${user_config.X}`。

## `api.json`

```json
{
  "baseUrl": "https://api.example.com/v1",
  "tools": [{
    "name": "search_books",
    "description": "Search the user's books by title or author.",
    "readOnly": true,
    "input": { "properties": { "q": { "type": "string", "description": "Title or author" }, "page": { "type": "integer" } }, "required": ["q"] },
    "request": { "method": "GET", "path": "/books", "query": { "q": "{q}", "page": "{page}", "limit": 20 } },
    "result": { "list": "data.items", "fields": { "id": "id", "title": "title", "authors": "authors.*.name" }, "keep": { "next_page": "paging.next" } }
  }]
}
```

- `baseUrl`：`https://` 开头；用户自己部署的服务写成 `${user_config.URL}`，这时可以是 `http://`。
- `input`：JSON Schema，参数在发出去之前按它检查。
- `request`：`method`、`path`，可以加 `query`、`headers`，以及 `body`（JSON）或 `form`（表单）中的一个。`{参数}` 换成参数的值；整个值就是一个 `{参数}` 时保留原来的类型。没给的参数，用到它的那一项不发。`path` 里用到的参数要写进 `required`。数组要拆成多个同名参数时写 `{ "repeat": "{ids}" }`。
- `result`：不写就原样给出整个 JSON。`list` 是列表在哪里，`fields` 是每一条留哪些字段（左边是给助手看的名字，右边是路径，`*` 取数组的每一项），`keep` 是列表以外要留的，例如下一页的标记。只留用得上的字段，助手读得更准。
- `readOnly`：只查看的工具写 `true`；会删除或盖掉内容的写 `"destructive": true`。

一次请求最多 30 秒，回复最多 2 MB，给助手的文字最多 60 KB。对方返回的错误会连同状态码交给助手。

## 用账号登录授权

```json
{ "mcpServers": { "books": { "api": "api.json", "oauth": {
  "clientId": "${user_config.CLIENT_ID}", "clientSecret": "${user_config.CLIENT_SECRET}",
  "authorizationUrl": "https://example.com/oauth/authorize", "tokenUrl": "https://example.com/oauth/token",
  "scope": "books.read" } } } }
```

令牌由 Hob 保存和续期，工具里不用写。用户要先在对方的开发者页面登记一个应用，回调地址填 `https://<Hob 的地址>/api/plugins/oauth/callback`；去哪里登记、回调地址填什么，写在 `userConfig` 这两项的 `description` 里。

对方和标准不一样时再加：`pkce: false`（不支持 PKCE）、`tokenAuth`（换令牌时密钥放哪里：`basic`、`post`、`none`）、`tokenType`（请求头里不用 `Bearer` 时）、`revokeUrl`（断开连接时去作废令牌，对方支持 RFC 7009 才写）。

装插件时会检查整份文件，写错会说明是哪个工具的哪一项。
