# Deploying Spindle

Spindle ships as a single Docker image: the root `Dockerfile` builds the Vue SPA and runs the Fastify API, which serves both `/api` and the static SPA. Put it behind a reverse proxy with TLS, next to your Navidrome container.

## Image

There's a prebuilt image on GHCR for amd64 and arm64 — just pull it:

```bash
docker pull ghcr.io/xmorose/spindle:latest
```

Or build it yourself; it's multi-stage (web build, then the backend with the built SPA copied in), and the backend serves the SPA from `WEB_DIR`:

```bash
docker build -t spindle-backend:latest .
```

## Compose

A ready-to-edit version of the file below ships as [`docker-compose.example.yml`](../docker-compose.example.yml) — copy it to `docker-compose.yml` and change the two marked lines. Run it on the same Docker network as Navidrome so the plugin can reach it by service name, and bind-mount Navidrome's data directory for `navidrome.db` (Spindle opens it read-only at the connection level).

```yaml
services:
  spindle-backend:
    image: ghcr.io/xmorose/spindle:latest   # or `build: .` to build from source
    container_name: spindle-backend         # so the plugin can reach http://spindle-backend:3590
    env_file: ./spindle.env
    environment:
      WEB_DIR: /app/web
      STATS_DB_PATH: /app/data/stats.db
      NAVIDROME_DB_PATH: /nddata/navidrome.db
      COVER_CACHE_DIR: /app/data/covers
    volumes:
      - spindle-data:/app/data                       # stats.db + cover cache
      - /path/to/navidrome/data:/nddata               # navidrome.db (opened read-only at the connection level)
    ports:
      - "127.0.0.1:3590:3590"            # publish to localhost; the proxy terminates TLS
    networks: [navidrome_default]
    restart: unless-stopped

networks:
  navidrome_default:
    external: true
volumes:
  spindle-data:
```

## Environment (`spindle.env`, mode 600, never committed)

```
INGEST_SECRET=<shared with the Navidrome plugin>
SESSION_SECRET=<random 32+ bytes>
SPINDLE_PASSWORD_HASH=<generate — see notes>
DEFAULT_USER=<your Navidrome username>
TRUST_PROXY=true
AUTH_COOKIE_SECURE=true
# optional: read-only bearer token for external dashboards
SPINDLE_READ_TOKEN=<random 32+ bytes>
# cover art + audio streaming
NAVIDROME_URL=http://navidrome:4533
NAVIDROME_USER=<your Navidrome username>
NAVIDROME_PASSWORD=<password>
```

Notes:

- **Hash format is colon-separated** (`scrypt:salt:hash`, not `$`-separated) on purpose. docker-compose interpolates `env_file` values and would mangle a `$`. Keep it `$`-free.
- **Generating the hash needs no checkout:** `docker run --rm ghcr.io/xmorose/spindle:latest node dist/auth/hash-cli.js "your passphrase"` prints the `scrypt:...` hash — paste the whole line in. (Or `npm run hash-password -- "..."` from a clone.) `SESSION_SECRET` must be set too, or it won't boot.
- **`TRUST_PROXY=true`** makes `req.ip` the real client (the login rate limiter keys on it). Only set it when actually behind a proxy; on a direct bind it would let clients spoof `X-Forwarded-For`.
- **`AUTH_COOKIE_SECURE=true`** requires HTTPS (the proxy provides it).
- Omit `SPINDLE_PASSWORD_HASH` to run without the login gate (local only, never on a public bind).
- **`SPINDLE_READ_TOKEN`** (optional, min 24 chars) lets an external dashboard read the stats endpoints with `Authorization: Bearer <token>` instead of a session cookie. GET only, and only the read paths listed in the README; writes and the media stream still require a login. It is not scoped to one user, so treat it like a password and leave it unset if nothing needs it.
- **`DEFAULT_USER` must match your Navidrome login name.** The dashboard only queries this user, so a wrong or unset value shows an empty dashboard with no error.
- **`EXCLUDE_BASELINE_WHEN_IMPORTED=true`** (optional, default off) drops a track's baseline plays whenever an importer has supplied timestamped history for it. Set it only if Navidrome scrobbles to the service you imported from — then the baseline counts and the imported scrobbles are the same listening, and leaving it off double counts. If they are separate (Last.fm history from a phone, Navidrome plays from a client with no scrobbler), leave it off or you will lose real plays. Duplicate plays that share a timestamp across live and imported history are always collapsed, regardless of this setting.
- **`ARTIST_IMAGES=false`** (optional, default on) keeps album covers for artists. By default, artist pages and artist lists show Navidrome's own artist image (an `artist.jpg`, or one fetched by an agent such as Deezer or Last.fm; Navidrome 0.64+), and artists without one fall back to the cover of their most-played track. Flow and the backdrops outside Wrapped always use album covers.
- **`TIME_FORMAT=12h`** (optional, default `24h`) shows times of day as `8:05 PM` instead of `20:05`.
- **Mount Navidrome's data dir read-write.** Spindle opens the database read-only at the connection level, but SQLite needs to manage the WAL sidecar files, so a `:ro` filesystem mount can fail to open or return stale data.

## Reverse proxy + TLS

Point a host reverse proxy at `127.0.0.1:3590` and terminate TLS there. With nginx + certbot:

```nginx
server {
  server_name spindle.example.com;
  location / { proxy_pass http://127.0.0.1:3590; proxy_set_header Host $host; proxy_set_header X-Forwarded-For $remote_addr; proxy_set_header X-Forwarded-Proto $scheme; }
}
```

Then `certbot --nginx -d spindle.example.com` for the certificate and auto-renewal.

## Redeploy

If the source on the server is not a git clone, ship a snapshot of the committed tree, extract it over the existing directory (so it does not delete the env file), and rebuild:

```bash
# locally
git archive --format=tar.gz -o spindle.tar.gz HEAD
scp spindle.tar.gz user@host:/srv/spindle/

# on the host
cd /srv/spindle
tar -xzf spindle.tar.gz        # do NOT rm -rf first: spindle.env lives here and is not in git
docker compose up -d --build
```

## First run

On boot the backend imports baseline play counts from Navidrome's `annotation` table (historical totals with no timestamps). Live scrobbles flow in from the plugin afterward. To backfill real, timestamped history, run the Spotify importer (see the main README).
