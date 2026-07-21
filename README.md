# Svetovit

Narzędzie do synchronizacji plików między maszynami w czasie rzeczywistym, oparte na CRDT (Yjs).

## Instalacja

```bash
git clone https://github.com/Kierownik123/Svetovit.git
cd Svetovit
bun install
```

## Użycie

### 1. Uruchom serwer relay

```bash
PASSWORD=password bun run src/server.ts
```

Domyślny port: `1234`. Zmiana portu:

```bash
PORT=8080 bun run src/server.ts
```

### 2. Uruchom klientów

Na każdej maszynie (lub w osobnym terminalu) uruchom klienta wskazującego na ten sam serwer:

```bash
bun run src/cli.ts ./twoj_katalog --password password --server ws://localhost:1234
```

## Licencja

MIT
