#!/usr/bin/env bun

import { SyncEngine } from "./sync-engine";

const args = process.argv.slice(2);

function printUsage() {
    console.log(`Użycie: bun run cli.ts <katalog> [--server ws://host:port]

Przykład:
  bun run cli.ts ./moj-projekt --server ws://localhost:1234
`);
}

if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    printUsage();
    process.exit(0);
}

const rootDir = args[0];
let serverUrl = "ws://localhost:1234";

const serverIdx = args.indexOf("--server");
if (serverIdx !== -1 && args[serverIdx + 1]) {
    serverUrl = args[serverIdx + 1];
}

const engine = new SyncEngine({ rootDir, serverUrl });

for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, async () => {
        console.log(`\n[cli] otrzymano ${sig}, zamykam...`);
        await engine.stop();
        process.exit(0);
    });
}

engine.start().catch((e) => {
    console.error("[cli] błąd startu:", e);
    process.exit(1);
});
