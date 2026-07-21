# lambda-mcp-proxy

A zero-dependency stdio MCP server that proxies calls to AWS Lambda functions using signed `aws lambda invoke` requests. Handy when your AWS Organization blocks public Lambda Function URLs but your local machine has valid AWS credentials.

## Why?

Serverless MCP endpoints deployed as Lambda Function URLs are clean and cheap, but some orgs enforce SCPs that deny anonymous `lambda:InvokeFunctionUrl`. This proxy sidesteps that by running as a local MCP server that signs every invocation through the AWS CLI.

```
┌─────────────┐   stdio JSON-RPC   ┌──────────────────┐   aws lambda invoke   ┌──────────────┐
│ opencode    │ ◀──────────────▶ │ mcp-lambda-proxy │ ──────signed───────▶ │ mcp-* Lambdas│
│ Claude      │                    │  (Node, no deps) │                       └──────────────┘
│ etc.        │                    │                  │
└─────────────┘                    └──────────────────┘
```

## Requirements

- Node.js 18+
- AWS CLI v2 installed and on PATH
- AWS credentials configured (`~/.aws/credentials`, env vars, or SSO)

## Install

### Option A: clone + global install (recommended for sharing across machines)

```bash
git clone https://github.com/plj5003/lambda-mcp-proxy.git
cd lambda-mcp-proxy
npm install -g .
cp servers.example.json servers.json
# Edit servers.json to match your Lambda function names and regions
```

This puts `mcp-lambda-proxy` on PATH. Then the opencode config only needs a path to `servers.json`, not the repo path.

### Option B: run from clone without installing

```bash
git clone https://github.com/plj5003/lambda-mcp-proxy.git
cd lambda-mcp-proxy
cp servers.example.json servers.json
node mcp-lambda-proxy.js servers.json --list-servers
```

## opencode config

Add a single local MCP server entry:

```jsonc
{
  "mcp": {
    "cloud-mcps": {
      "type": "local",
      // If globally installed:
      "command": ["mcp-lambda-proxy", "/home/username/lambda-mcp-proxy/servers.json"],
      // OR if running from clone:
      // "command": ["node", "/home/username/lambda-mcp-proxy/mcp-lambda-proxy.js", "/home/username/lambda-mcp-proxy/servers.json"],
      "enabled": true
    }
  }
}
```

Tool names from each configured Lambda are namespaced as `<server>__<tool>`, e.g. `gws__drive_search`.

## CLI flags

```bash
node mcp-lambda-proxy.js servers.json --region us-east-1 --verbose
```

| Flag | Description |
|------|-------------|
| `--region <r>` | Default region if a server entry omits `region` |
| `--refresh` | Re-fetch tool lists on every `tools/list` request |
| `--verbose` | Log to stderr |
| `--list-servers` | Print configured servers and exit |
| `--help` | Show usage |

Environment variables:
- `MCP_LAMBDA_PROXY_CONFIG` — default config path
- `AWS_REGION` — default region
- `AWS_PROFILE` — AWS CLI profile

## Troubleshooting

- **Tool list is empty**: Run with `--verbose`; Lambdas must return valid MCP `tools/list` JSON-RPC responses.
- **403 / AccessDenied**: Your AWS creds need `lambda:InvokeFunction` on each configured function. The proxy signs requests locally, so your AWS identity is what matters.
- **AWS CLI not found**: Ensure `aws` is on PATH. The proxy spawns `aws lambda invoke` for every call.

## License

MIT
