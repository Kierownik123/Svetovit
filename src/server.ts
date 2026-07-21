#!/usr/bin/env bun

import type { ServerWebSocket } from "bun";

const PORT = +process.env.PORT || "1234";
const PASSWORD = process.env.PASSWORD;

if (!PASSWORD) {
    console.error("[server] brak zmiennej PASSWORD — serwer nie może wystartować");
    process.exit(1);
}

const clients = new Set<ServerWebSocket<undefined>>();

Bun.serve({
    port: PORT,
    fetch(req, server) {
        const url = new URL(req.url);
        const password = url.searchParams.get("password");
        if (password !== PASSWORD) {
            return new Response("Unauthorized", { status: 401 });
        }
        if (server.upgrade(req)) return;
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
