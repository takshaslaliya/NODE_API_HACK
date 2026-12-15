/**
 * Create an Express handler for Streamable HTTP MCP JSON-RPC 2.0 requests.
 * @param {object} options
 * @param {string} options.serverName
 * @param {string} [options.version]
 * @param {Array<object>} options.tools
 * @param {(name: string, args: object) => Promise<{ statusCode: number, body: object }>} options.onCallTool
 */
const createMcpHandler = ({ serverName, version = '1.0.0', tools, onCallTool }) => {
    const toolNames = new Set(tools.map((t) => t.name));

    return async (req, res) => {
        const rpc = req.body;
        const id = rpc && rpc.id !== undefined ? rpc.id : null;
        const method = rpc && rpc.method;
        const params = (rpc && rpc.params) || {};

        if (!rpc || rpc.jsonrpc !== '2.0' || !method) {
            return res.status(400).json({
                jsonrpc: '2.0',
                id,
                error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request.' },
            });
        }

        if (method.startsWith('notifications/') || (rpc.id === undefined && method === 'initialized')) {
            return res.status(202).end();
        }

        if (method === 'initialize') {
            return res.status(200).json({
                jsonrpc: '2.0',
                id,
                result: {
                    protocolVersion: params.protocolVersion || '2025-03-26',
                    capabilities: { tools: { listChanged: false } },
                    serverInfo: { name: serverName, version },
                },
            });
        }

        if (method === 'ping') {
            return res.status(200).json({ jsonrpc: '2.0', id, result: {} });
        }

        if (method === 'tools/list') {
            return res.status(200).json({
                jsonrpc: '2.0',
                id,
                result: { tools },
            });
        }

        if (method === 'tools/call') {
            if (!toolNames.has(params.name)) {
                return res.status(200).json({
                    jsonrpc: '2.0',
                    id,
                    error: { code: -32601, message: `Unknown tool: ${params.name}` },
                });
            }

            const outcome = await onCallTool(params.name, params.arguments || {});
            return res.status(200).json({
                jsonrpc: '2.0',
                id,
                result: {
                    content: [{ type: 'text', text: JSON.stringify(outcome.body, null, 2) }],
                    isError: !outcome.body.success,
                },
            });
        }

        return res.status(200).json({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
        });
    };
};

module.exports = { createMcpHandler };
