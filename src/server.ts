#!/usr/bin/env bun

import type { ServerWebSocket } from "bun";

const PORT = +process.env.PORT || "1234";

const clients = new Set<ServerWebSocket<undefined>>();

Bun.serve({
    port: PORT,
    fetch(req, server) {
        if (server.upgrade(req, { data: undefined })) return;
        return new Response("Y-SyncFS relay server", { status: 426 });
    },
    websocket: {
        open(ws) {
            console.log(`[server] klient dołączył (łącznie: ${clients.size + 1})`);
            clients.add(ws);
        },
        message(ws, message) {
            for (const c of clients) {
                if (c !== ws && c.readyState === 1) {
                    c.send(typeof message === "string" ? message : new Uint8Array(message));
                }
            }
        },
        close(ws) {
            clients.delete(ws);
            console.log(`[server] klient rozłączony (łącznie: ${clients.size})`);
        },
    },
});

console.log(`[server] Y-SyncFS relay nasłuchuje na ws://localhost:${PORT}`);
