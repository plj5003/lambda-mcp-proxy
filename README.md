# lambda-mcp-proxy

A zero-dependency stdio MCP server that proxies calls to AWS Lambda functions using signed `aws lambda invoke` requests. Handy when your AWS Organization blocks public Lambda Function URLs but your local machine has valid AWS credentials.

---

## Why?

Serverless MCP endpoints deployed as Lambda Function URLs are clean and cheap, but some orgs enforce SCPs that deny anonymous `lambda:InvokeFunctionUrl`. This proxy sidesteps that by running as a local MCP server that signs every invocation through the AWS CLI.

```
┌─────────────┐   stdio JSON-RPC   ┌──────────────────┐   aws lambda invoke   ┌──────────────┐
│ opencode    │ ◀──────────────▶ │ mcp-lambda-proxy │ ──────signed───────▶ │ mcp-* Lambdas│
│ Claude      │                    │  (Node, no deps) │                       └──────────────┘
│ etc.        │                    │                  │
└─────────────┘                    └──────────────────┘
```

---

## Requirements

- Node.js 18+
- AWS CLI v2 installed and on PATH
- AWS credentials configured (`~/.aws/credentials`, env vars, or SSO)
- `lambda:InvokeFunction` permission on every target Lambda

---

## Install

### Option A: clone + global install (recommended for sharing across machines)

```bash
git clone https://github.com/plj5003/lambda-mcp-proxy.git
cd lambda-mcp-proxy
npm install -g .
cp servers.example.json servers.json
# Edit servers.json to match your Lambda function names and regions
```

This puts `mcp-lambda-proxy` on PATH. Then the opencode config only needs a path to a `*.json` proxy config file.

### Option B: run from clone without installing

```bash
git clone https://github.com/plj5003/lambda-mcp-proxy.git
cd lambda-mcp-proxy
cp servers.example.json servers.json
node mcp-lambda-proxy.js servers.json --list-servers
```

---

## Quick start

1. Pick or create a proxy config file (see below).
2. Add one or more `local` MCP servers to `~/.config/opencode/opencode.jsonc`.
3. Restart OpenCode.

Tool names from each configured Lambda are namespaced as `<server_name>__<tool>`, e.g. `jina__web_search`.

---

## Configuration modes

### Mode 1: one MCP server with many Lambdas (monolithic)

Use this when you want every tool available and don’t care about token usage.

Create `servers.json`:

```json
[
  { "name": "jina",  "functionName": "mcp-jina",  "region": "us-east-1" },
  { "name": "github", "functionName": "mcp-github", "region": "us-east-1" }
]
```

`opencode.jsonc`:

```jsonc
{
  "mcp": {
    "cloud-mcps": {
      "type": "local",
      "command": ["mcp-lambda-proxy", "/home/username/lambda-mcp-proxy/servers.json"],
      "enabled": true
    }
  }
}
```

All tools appear as `cloud-mcps_jina__web_search`, etc.

### Mode 2: one MCP server per Lambda (recommended)

This is better for keeping token usage low because you can toggle individual servers on and off in OpenCode.

Create a per-Lambda config file for each function:

```bash
mkdir -p /home/username/lambda-mcp-proxy/servers
```

`servers/jina.json`:

```json
[
  { "name": "jina", "functionName": "mcp-jina", "region": "us-east-1" }
]
```

`servers/github.json`:

```json
[
  { "name": "github", "functionName": "mcp-github", "region": "us-east-1" }
]
```

Then declare each as a separate MCP server. Keep most of them disabled by default:

```jsonc
{
  "mcp": {
    "jina": {
      "type": "local",
      "command": ["mcp-lambda-proxy", "/home/username/lambda-mcp-proxy/servers/jina.json"],
      "enabled": true
    },
    "github": {
      "type": "local",
      "command": ["mcp-lambda-proxy", "/home/username/lambda-mcp-proxy/servers/github.json"],
      "enabled": false
    }
  }
}
```

Now tools show up as:

- `jina__web_search`
- `jina__read_url`
- `github__github_search_code`
- `github__github_search_repositories`

To enable `github`, set `"enabled": true` and restart OpenCode.

---

## Current ecosystem (example deployment)

| MCP server | Lambda function | Tools | Default |
|---|---|---|---|
| `jina` | `mcp-jina` | `jina_web_search`, `jina_read_url` | ✅ on |
| `github` | `mcp-github` | `github_search_code`, `github_search_repositories` | ❌ off |
| `gws` | `mcp-gws` | `gws_drive_search`, `gws_gmail_read` | ❌ off |
| `sequential-thinking` | `mcp-sequential-thinking` | `sequential_thinking` | ❌ off |
| `fourget` | `mcp-fourget` | `fourget_search` | ❌ off |
| `ebay` | `mcp-ebay` | `ebay_search_items`, `ebay_account_status` | ❌ off |
| `context7` | `mcp-context7` | `context7_resolve_library_id`, `context7_query_docs` | ❌ off |

> This minimal default keeps OpenCode’s tool context small. Enable servers per project/session as needed.

---

## CLI flags

```bash
node mcp-lambda-proxy.js servers.json --region us-east-1 --verbose
```

| Flag | Description |
|---|---|
| `--region <r>` | Default region if a server entry omits `region` |
| `--refresh` | Re-fetch tool lists on every `tools/list` request |
| `--verbose` | Log to stderr |
| `--list-servers` | Print configured servers and exit |
| `--help` | Show usage |

Environment variables:

- `MCP_LAMBDA_PROXY_CONFIG` — default config path
- `AWS_REGION` — default region
- `AWS_PROFILE` — AWS CLI profile

---

## Adding a new Lambda-backed MCP server

1. Write the Lambda in `cloud-mcps/<name>/index.js` (or your own repo).
2. Deploy it to AWS.
3. Create a proxy config file, e.g. `servers/newthing.json`:

```json
[
  { "name": "newthing", "functionName": "mcp-newthing", "region": "us-east-1" }
]
```

4. Add to `opencode.jsonc`:

```jsonc
"newthing": {
  "type": "local",
  "command": ["mcp-lambda-proxy", "/home/username/lambda-mcp-proxy/servers/newthing.json"],
  "enabled": true
}
```

5. Restart OpenCode.

---

## Secrets in Lambdas

Avoid hardcoding tokens in Lambda environment variables. A simple pattern is to store secrets in AWS SSM Parameter Store as `SecureString` and fetch them at runtime.

Example (`cloud-mcps/github/index.js`):

```js
import { SSMClient, GetParameterCommand } from "@aws-sdk/client-ssm";

let cachedToken = process.env.GITHUB_TOKEN || "";

async function getToken() {
  if (!cachedToken) {
    const client = new SSMClient({ region: process.env.AWS_REGION || "us-east-1" });
    const res = await client.send(new GetParameterCommand({
      Name: "/mcp/GITHUB_TOKEN",
      WithDecryption: true
    }));
    cachedToken = (res.Parameter?.Value || "").trim();
  }
  return cachedToken;
}
```

Required IAM permissions on the Lambda execution role (`mcp-lambda-execution-role`):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["ssm:GetParameter", "kms:Decrypt"],
      "Resource": ["arn:aws:ssm:*:*:parameter/mcp/*", "arn:aws:kms:*:*:key/<key-id>"]
    }
  ]
}
```

> Tip: always `.trim()` values from SSM. A trailing newline in a token/header will cause 401s that look like bad credentials.

---

## AWS permissions for the caller

The machine running `mcp-lambda-proxy` must be able to call `aws lambda invoke` for every configured function. Minimal policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "lambda:InvokeFunction",
      "Resource": [
        "arn:aws:lambda:us-east-1:*:function:mcp-jina",
        "arn:aws:lambda:us-east-1:*:function:mcp-github",
        "arn:aws:lambda:us-east-1:*:function:mcp-gws"
      ]
    }
  ]
}
```

---

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Tool list is empty | Run with `--verbose`; Lambdas must return valid MCP `tools/list` JSON-RPC responses. |
| `403` / `AccessDenied` | Your AWS identity needs `lambda:InvokeFunction` on the target functions or the Function URL is blocked by an SCP. The proxy uses `aws lambda invoke`, so `lambda:InvokeFunctionUrl` is not required. |
| `HTTP 401` from GitHub | SSM token has a trailing newline or the token itself is invalid. `.trim()` the SSM value and re-deploy the Lambda. |
| SSM fetch fails inside Lambda | Lambda execution role lacks `ssm:GetParameter` or `kms:Decrypt`. Check the inline policy. |
| AWS CLI not found | Ensure `aws` is on PATH. The proxy spawns `aws lambda invoke` for every call. |
| High token usage | Separate servers are only useful if you disable the ones you don’t need. Set `"enabled": false` and restart OpenCode. |

---

## HTTP bridge (network access for LiteLLM / remote MCP clients)

The stdio proxy can't serve remote MCP clients. To expose it over the LAN
(used by the LiteLLM gateway on Unraid Tower as its unified MCP point), wrap it
with [`mcp-proxy`](https://github.com/sparfenyuk/mcp-proxy) (streamable-HTTP +
SSE):

```bash
npm i -g mcp-proxy
./mcp-bridge.sh gws        # -> 0.0.0.0:9602/mcp (+ /sse), X-API-Key auth
```

`mcp-bridge.sh` maps `jina -> 9601, gws -> 9602, linear -> 9603, slack -> 9604,
telegram -> 9605, ebay -> 9606, fourget -> 9607` and picks the shared
`X-API-Key` from `MCP_BRIDGE_KEY` (falls back to SSM `/spark/mcp-bridge/api-key`
via `ssme`).

Spark runs it as systemd **user** template services (enabled per server):

```bash
# install (unit in deployment/mcp-bridge@.service)
install -D -m 644 deployment/mcp-bridge@.service ~/.config/systemd/user/
systemctl --user enable --now mcp-bridge@gws.service   # repeat per server
systemctl --user status 'mcp-bridge@*'
```

Verified end-to-end from Tower (2026-08-20): full MCP handshake +
`tools/list`/`tools/call` through `http://192.168.86.48:96xx/mcp`.

---

## License

MIT
