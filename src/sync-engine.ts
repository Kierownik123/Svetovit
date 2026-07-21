import * as Y from "yjs";
import * as fs from "fs";
import * as path from "path";
import type { FSWatcher } from "fs";

export interface SyncConfig {
    rootDir: string;
    serverUrl: string;
    password: string;
    ignore: string[];
    textExtensions: string[];
}

const DEFAULT_CONFIG: SyncConfig = {
    rootDir: ".",
    serverUrl: "ws://localhost:1234",
    password: "",
    ignore: [".git", "node_modules", ".DS_Store", "Thumbs.db"],
    textExtensions: [
        ".ts", ".js", ".json", ".md", ".txt", ".yml", ".yaml",
        ".css", ".html", ".xml", ".sh", ".bash", ".py", ".rs",
        ".go", ".java", ".c", ".cpp", ".h", ".toml", ".ini", ".cfg"
    ],
};

function isTextFile(filePath: string, cfg: SyncConfig): boolean {
    const ext = path.extname(filePath).toLowerCase();
    return cfg.textExtensions.includes(ext);
}

function shouldIgnore(name: string, cfg: SyncConfig): boolean {
    return cfg.ignore.includes(name);
}

function relPath(absPath: string, root: string): string {
    return path.relative(root, absPath);
}

function absPath(rel: string, root: string): string {
    return path.resolve(root, rel);
}

export class SyncEngine {
    doc: Y.Doc;
    rootMap: Y.Map<Y.Text | Y.Map<any>>;
    ws: WebSocket | null = null;
    cfg: SyncConfig;
    watchers: Map<string, FSWatcher> = new Map();
    debounceTimers: Map<string, Timer> = new Map();
    remoteWriteCount = 0;
    applyingRemote = false;
    initialSync = true;
    cache: Map<string, string> = new Map();
    textToPath: Map<Y.Text, string> = new Map();

    constructor(cfg: Partial<SyncConfig> = {}) {
        this.cfg = { ...DEFAULT_CONFIG, ...cfg };
        this.doc = new Y.Doc();
        this.rootMap = this.doc.getMap("fs");
    }

    async start() {
        console.log(`[engine] root: ${path.resolve(this.cfg.rootDir)}`);

        const suppressDuringInitialSync = (update: Uint8Array, origin: any) => {
            if (origin === "remote") return;
            if (this.initialSync) return;
            if (this.ws?.readyState === WebSocket.OPEN) {
                console.log(`[engine] sending update: ${update.byteLength} bytes`);
                this.ws.send(update.slice().buffer);
            }
        };
        this.doc.on("update", suppressDuringInitialSync);

        const wsUrl = this.cfg.password
            ? `${this.cfg.serverUrl}?password=${encodeURIComponent(this.cfg.password)}`
            : this.cfg.serverUrl;
        this.ws = new WebSocket(wsUrl);
        await new Promise<void>((res, rej) => {
            this.ws!.onopen = () => res();
            this.ws!.onerror = (e) => rej(e);
        });
        console.log(`[engine] połączono z ${this.cfg.serverUrl}`);

        this.doc.off("update", suppressDuringInitialSync);
        this.doc.on("update", (update: Uint8Array, origin: any) => {
            if (origin === "remote") return;
            if (this.initialSync) return;
            if (this.ws?.readyState === WebSocket.OPEN) {
                this.ws.send(update.slice().buffer);
            }
        });
        this.ws.onmessage = (ev) => {
            console.log(`[engine] onmessage: type=${typeof ev.data}, constructor=${ev.data?.constructor?.name}, len=${ev.data?.length ?? ev.data?.byteLength}`);
            const buf = ev.data instanceof ArrayBuffer
                ? ev.data
                : ev.data instanceof Uint8Array
                    ? ev.data.buffer
                    : new Uint8Array(ev.data as any).buffer;
            this.applyingRemote = true;
            try {
                Y.applyUpdate(this.doc, new Uint8Array(buf), "remote");
            } finally {
                this.applyingRemote = false;
            }
        };

        this.rootMap.observeDeep((events) => {
            console.log(`[engine] observeDeep: ${events.length} events, remoteWriteCount=${this.remoteWriteCount}`);
            this.handleRemoteEvents(events);
        });

        await this.scanAndLoad();

        this.initialSync = false;

        this.attachWatchersRecursive(this.cfg.rootDir);

        console.log("[engine] gotowy");
    }

    async scanAndLoad() {
        const walk = async (dir: string) => {
            const entries = await fs.promises.readdir(dir, { withFileTypes: true });
            for (const entry of entries) {
                if (shouldIgnore(entry.name, this.cfg)) continue;
                const full = path.join(dir, entry.name);
                const rel = relPath(full, this.cfg.rootDir);

                if (entry.isDirectory()) {
                    await walk(full);
                } else if (entry.isFile()) {
                    await this.loadFileToYjs(rel, full);
                }
            }
        };
        await walk(this.cfg.rootDir);
    }

    async scanDirectory(dir: string) {
        const entries = await fs.promises.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
            if (shouldIgnore(entry.name, this.cfg)) continue;
            const full = path.join(dir, entry.name);
            const rel = relPath(full, this.cfg.rootDir);
            if (entry.isFile()) {
                await this.loadFileToYjs(rel, full);
            }
        }
    }

    async loadFileToYjs(rel: string, abs: string) {
        if (isTextFile(abs, this.cfg)) {
            try {
                const content = await fs.promises.readFile(abs, "utf-8");
                this.cache.set(rel, content);
                let ytext = this.rootMap.get(rel) as Y.Text | undefined;
                if (!ytext) {
                    ytext = new Y.Text();
                    this.rootMap.set(rel, ytext);
                    this.textToPath.set(ytext, rel);
                } else {
                    this.textToPath.set(ytext, rel);
                }
                this.doc.transact(() => {
                    if (ytext!.length > 0) ytext!.delete(0, ytext!.length);
                    if (content.length > 0) ytext!.insert(0, content);
                });
            } catch (e) {
                console.warn(`[engine] nie można odczytać ${rel}:`, (e as Error).message);
            }
        } else {
            console.log(`[engine] pomijam binarny: ${rel}`);
        }
    }

    attachWatchersRecursive(dir: string) {
        try {
            const existing = this.watchers.get(dir);
            if (existing) existing.close();

            const watcher = fs.watch(dir, { persistent: true }, (eventType, filename) => {
                if (!filename) return;
                const full = path.join(dir, filename);
                const rel = relPath(full, this.cfg.rootDir);
                if (shouldIgnore(filename, this.cfg)) return;
                this.scheduleFsEvent(rel, full);
            });
            this.watchers.set(dir, watcher);

            const entries = fs.readdirSync(dir, { withFileTypes: true });
            for (const e of entries) {
                if (e.isDirectory() && !shouldIgnore(e.name, this.cfg)) {
                    this.attachWatchersRecursive(path.join(dir, e.name));
                }
            }
        } catch (e) {
            console.warn(`[engine] watch failed for ${dir}:`, (e as Error).message);
        }
    }

    scheduleFsEvent(rel: string, abs: string) {
        const existing = this.debounceTimers.get(rel);
        if (existing) clearTimeout(existing);

        this.debounceTimers.set(rel, setTimeout(() => {
            this.debounceTimers.delete(rel);
            this.handleFsEvent(rel, abs).catch((e) =>
                console.error(`[engine] fs event error for ${rel}:`, e)
            );
        }, 80));
    }

    async handleFsEvent(rel: string, abs: string) {
        if (this.remoteWriteCount > 0) return;

        let stat: fs.Stats | null = null;
        try {
            stat = await fs.promises.stat(abs);
        } catch {
            // Plik nie istnieje -> usunięty
        }

        const existsInYjs = this.rootMap.has(rel);

        if (!stat) {
            if (existsInYjs) {
                console.log(`[fs->crdt] delete: ${rel}`);
                const val = this.rootMap.get(rel);
                if (val instanceof Y.Text) this.textToPath.delete(val);
                this.rootMap.delete(rel);
                this.cache.delete(rel);
            }
            return;
        }

        if (stat.isDirectory()) {
            this.attachWatchersRecursive(abs);
            await this.scanDirectory(abs);
            return;
        }

        if (!stat.isFile()) return;
        if (!isTextFile(abs, this.cfg)) return;

        try {
            const content = await fs.promises.readFile(abs, "utf-8");
            const prev = this.cache.get(rel) ?? "";
            if (content === prev) return;

            this.cache.set(rel, content);

            let ytext = this.rootMap.get(rel) as Y.Text | undefined;
            if (!ytext) {
                console.log(`[fs->crdt] create: ${rel}`);
                ytext = new Y.Text();
                this.rootMap.set(rel, ytext);
                this.textToPath.set(ytext, rel);
            } else {
                console.log(`[fs->crdt] modify: ${rel}`);
            }

            this.applyTextDiff(ytext, prev, content);
        } catch (e) {
            console.warn(`[engine] read error ${rel}:`, (e as Error).message);
        }
    }

    applyTextDiff(ytext: Y.Text, oldText: string, newText: string) {
        this.doc.transact(() => {
            if (oldText.length > 0) ytext.delete(0, oldText.length);
            if (newText.length > 0) ytext.insert(0, newText);
        });
    }

    handleRemoteEvents(events: Y.YEvent<any>[]) {
        if (!this.applyingRemote) return;
        this.remoteWriteCount++;

        const promises: Promise<void>[] = [];

        for (const ev of events) {
            if (ev.target === this.rootMap) {
                for (const [key, action] of ev.changes.keys) {
                    const abs = absPath(key, this.cfg.rootDir);
                    if (action.action === "add" || action.action === "update") {
                        const ytext = this.rootMap.get(key) as Y.Text;
                        if (ytext instanceof Y.Text) this.textToPath.set(ytext, key);
                        promises.push(this.writeTextToDisk(abs, ytext.toString()));
                    } else if (action.action === "delete") {
                        const val = this.rootMap.get(key);
                        if (val instanceof Y.Text) this.textToPath.delete(val);
                        promises.push(this.deleteFromDisk(abs));
                    }
                }
            }

            if (ev.target instanceof Y.Text) {
                const key = this.textToPath.get(ev.target);
                if (key) {
                    const abs = absPath(key, this.cfg.rootDir);
                    promises.push(this.writeTextToDisk(abs, ev.target.toString()));
                }
            }
        }

        Promise.all(promises).finally(() => {
            this.remoteWriteCount--;
        });
    }

    async writeTextToDisk(abs: string, content: string) {
        try {
            await fs.promises.mkdir(path.dirname(abs), { recursive: true });
            await fs.promises.writeFile(abs, content, "utf-8");
            const rel = relPath(abs, this.cfg.rootDir);
            this.cache.set(rel, content);
            console.log(`[crdt->fs] zapisano: ${rel}`);
        } catch (e) {
            console.error(`[engine] write error ${abs}:`, (e as Error).message);
        }
    }

    async deleteFromDisk(abs: string) {
        try {
            await fs.promises.unlink(abs);
            this.cache.delete(relPath(abs, this.cfg.rootDir));
            console.log(`[crdt->fs] usunięto: ${relPath(abs, this.cfg.rootDir)}`);
        } catch (e: any) {
            if (e.code !== "ENOENT") {
                console.error(`[engine] unlink error ${abs}:`, e.message);
            }
        }
    }

    async stop() {
        for (const w of this.watchers.values()) w.close();
        this.watchers.clear();
        for (const t of this.debounceTimers.values()) clearTimeout(t);
        this.debounceTimers.clear();
        if (this.ws) {
            this.ws.close();
            this.ws = null;
        }
        this.doc.destroy();
        console.log("[engine] zatrzymano");
    }
}
