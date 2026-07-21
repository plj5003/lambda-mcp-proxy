#!/usr/bin/env node
'use strict';
// mcp-lambda-proxy
// A zero-dependency stdio MCP server that forwards calls to AWS Lambda
// functions using aws-cli signed invocation.  Useful when public Lambda
// Function URLs are blocked by an organization SCP but the local machine has
// valid AWS credentials.

const { spawnSync } = require('child_process');
const fs = require('fs');
const readline = require('readline');

const VERSION = '0.1.0';
const SERVER_INFO = { name: 'lambda-mcp-proxy', version: VERSION };

function printHelp() {
  process.stderr.write(
`Usage: mcp-lambda-proxy <config.json> [--region <region>] [--refresh] [--verbose] [--list-servers]

Environment variables:
  MCP_LAMBDA_PROXY_CONFIG   Default config file path
  AWS_REGION                Default AWS region (fallback: us-east-1)
  AWS_PROFILE               Profile to pass to aws cli
`);
}

// ---------- argv / env parsing ----------
const args = process.argv.slice(2);
let configPath = null;
let defaultRegion = process.env.AWS_REGION || 'us-east-1';
let refreshTools = false;
let verbose = false;
let listServers = false;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  switch (a) {
    case '--region':
      defaultRegion = args[++i] || defaultRegion;
      break;
    case '--refresh':
      refreshTools = true;
      break;
    case '--verbose':
      verbose = true;
      break;
    case '--list-servers':
      listServers = true;
      break;
    case '-h':
    case '--help':
      printHelp();
      process.exit(0);
      break;
    default:
      if (!a.startsWith('-') && !configPath) {
        configPath = a;
      }
      break;
  }
}

configPath = configPath || process.env.MCP_LAMBDA_PROXY_CONFIG;
if (!configPath) {
  printHelp();
  die('Error: config path required as first argument or via MCP_LAMBDA_PROXY_CONFIG');
}

let config;
try {
  config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
} catch (err) {
  die(`Failed to read config ${configPath}: ${err.message}`);
}
if (!Array.isArray(config) || config.length === 0) {
  die('Config must be a non-empty array of server entries');
}
for (const s of config) {
  if (!s.name || typeof s.name !== 'string') die('Each server entry needs a string "name"');
  if (!s.functionName || typeof s.functionName !== 'string') die(`Server ${s.name} needs a string "functionName"`);
  s.region = s.region || defaultRegion;
}

if (listServers) {
  for (const s of config) {
    console.log(`${s.name}\t${s.functionName}\t${s.region}`);
  }
  process.exit(0);
}

// ---------- helpers ----------
function log(...items) {
  if (!verbose) return;
  process.stderr.write('[mcp-lambda-proxy] ' + items.map(i => (typeof i === 'string' ? i : JSON.stringify(i))).join(' ') + '\n');
}
function die(msg) {
  process.stderr.write(msg + '\n');
  process.exit(1);
}
function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}
function jsonRpcError(id, code, message, hasId) {
  if (hasId) {
    send({ jsonrpc: '2.0', id, error: { code, message } });
  }
}

// ---------- AWS CLI invoker ----------
function invokeLambda(server, bodyObj) {
  const payload = { body: JSON.stringify(bodyObj) };
  const outFile = `/tmp/mcp-lambda-proxy-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`;
  const env = { ...process.env };
  if (process.env.AWS_PROFILE) {
    // pass through automatically
  }

  const cliArgs = [
    'lambda', 'invoke',
    '--function-name', server.functionName,
    '--region', server.region,
    '--payload', JSON.stringify(payload),
    '--cli-binary-format', 'raw-in-base64-out',
    outFile,
  ];

  log(`Invoking ${server.functionName} in ${server.region}`);
  const result = spawnSync('aws', cliArgs, { env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });

  let raw;
  try {
    raw = fs.readFileSync(outFile, 'utf8');
  } catch (err) {
    raw = '';
  } finally {
    try { fs.unlinkSync(outFile); } catch {}
  }

  if (result.status !== 0) {
    throw new Error(`aws lambda invoke failed for ${server.name}: ${result.stderr.trim() || 'unknown error'}`);
  }

  let response;
  try {
    response = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON from ${server.name}: ${raw.slice(0, 200)}`);
  }

  // Standard Lambda Function URL response wrapper
  if (typeof response.body === 'string') {
    try {
      response = JSON.parse(response.body);
    } catch (err) {
      throw new Error(`Invalid JSON body from ${server.name}: ${response.body.slice(0, 200)}`);
    }
  } else if (response.body && typeof response.body === 'object') {
    response = response.body;
  } else if (response.errorMessage || response.Error) {
    throw new Error(`Lambda execution error on ${server.name}: ${response.errorType || response.Error} ${response.errorMessage || response.errorMessage}`);
  }

  return response;
}

// ---------- tool cache ----------
const toolCache = new Map();

async function getServerTools(server) {
  if (refreshTools) toolCache.clear();
  if (toolCache.has(server.name)) return toolCache.get(server.name);

  log(`Fetching tools/list for ${server.name}`);
  const rpc = invokeLambda(server, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  if (rpc.error) {
    throw new Error(`tools/list failed for ${server.name}: ${JSON.stringify(rpc.error)}`);
  }
  const tools = (rpc.result && Array.isArray(rpc.result.tools)) ? rpc.result.tools : [];
  const namespaced = tools.map(t => ({
    ...t,
    name: `${server.name}__${t.name}`,
    description: t.description ? `[${server.name}] ${t.description}` : `[${server.name}]`,
    originalName: t.name,
    server: server.name,
  }));
  toolCache.set(server.name, namespaced);
  return namespaced;
}

async function getAllTools() {
  const all = [];
  for (const s of config) {
    try {
      all.push(...await getServerTools(s));
    } catch (err) {
      log(`WARN: could not load ${s.name}: ${err.message}`);
    }
  }
  return all;
}

// ---------- MCP handlers ----------
async function handleMessage(msg) {
  const { id, method, params } = msg;
  const hasId = id !== undefined;

  switch (method) {
    case 'initialize': {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      });
      return;
    }

    case 'notifications/initialized': {
      // No response for notifications
      return;
    }

    case 'tools/list': {
      const tools = await getAllTools();
      send({ jsonrpc: '2.0', id, result: { tools } });
      return;
    }

    case 'tools/call': {
      const toolName = params && params.name;
      const args = (params && params.arguments) || {};
      if (!toolName || typeof toolName !== 'string') {
        jsonRpcError(id, -32602, 'Missing or invalid tool name', hasId);
        return;
      }
      const sep = toolName.indexOf('__');
      if (sep < 0) {
        jsonRpcError(id, -32602, `Tool name must be '<server>__<tool>', got '${toolName}'`, hasId);
        return;
      }
      const serverName = toolName.slice(0, sep);
      const originalName = toolName.slice(sep + 2);
      const server = config.find(s => s.name === serverName);
      if (!server) {
        jsonRpcError(id, -32602, `Unknown server prefix in '${toolName}'`, hasId);
        return;
      }

      log(`Calling ${serverName}::${originalName}`);
      const rpc = invokeLambda(server, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: originalName, arguments: args },
      });

      if (rpc.error) {
        send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              { type: 'text', text: `Error from ${serverName}: ${rpc.error.message || JSON.stringify(rpc.error)}` },
            ],
            isError: true,
          },
        });
        return;
      }

      send({ jsonrpc: '2.0', id, result: rpc.result });
      return;
    }

    case 'ping': {
      send({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    default: {
      jsonRpcError(id, -32601, `Method not found: ${method}`, hasId);
      return;
    }
  }
}

// ---------- stdio loop ----------
const rl = readline.createInterface({ input: process.stdin, terminal: false, crlfDelay: Infinity });

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch (err) {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  try {
    await handleMessage(msg);
  } catch (err) {
    log('Handler error:', err.stack || err.message);
    jsonRpcError(msg.id, -32603, `Internal error: ${err.message}`, msg.id !== undefined);
  }
});

process.on('uncaughtException', (err) => {
  log('Uncaught exception:', err.stack || err.message);
});
process.on('unhandledRejection', (reason) => {
  log('Unhandled rejection:', reason && reason.stack ? reason.stack : reason);
});

log(`Started ${SERVER_INFO.name} v${SERVER_INFO.version} with ${config.length} server(s)`);
