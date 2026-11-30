# node-video-player

A small self-hosted video library. It scans a folder of videos, shows them in a
searchable gallery with hover previews, and lets you watch them in the browser.
Each title has a play counter and tags, which are stored in a JSON file.

- React + React Router client (Vite)
- Express server that scans the folder, streams videos and serves the API
- Thumbnails generated with ffmpeg (optional)

> Anyone who can reach the server can change counts and tags, and can **delete
> title folders from disk**. By default it only accepts connections from the
> machine it runs on; see [Access](#access) before opening it to a network.

## Requirements

- Node.js 22.22+ or 24.15+ (the current LTS releases)
- ffmpeg and ffprobe, only for thumbnails. Without them the server still runs;
  titles just have no poster image.

## Setup

```sh
npm ci
cp .env.example .env   # then edit .env
```

### Configuration

Settings are read from `.env` in the folder you start the server from.
Environment variables set in the shell take precedence over `.env`.

| Variable        | Default     | Description                                                   |
| --------------- | ----------- | ------------------------------------------------------------- |
| `DIRECTORY`     | `videos`    | Folder holding the videos (see below). Relative or absolute.  |
| `DB_FILE`       | `db.json`   | JSON database file. Created on the first save if missing.     |
| `FFMPEG_PATH`   |             | Path to the ffmpeg executable. Needed for thumbnails.         |
| `FFPROBE_PATH`  |             | Path to the ffprobe executable. Needed for thumbnails.        |
| `THUMBNAIL_AT`  | `50%`       | Where thumbnails are taken from: `25%`, `90` (s) or `1:30`.   |
| `PORT`          | `3000`      | Port for `npm start`. `npm run dev` uses Vite's port instead. |
| `HOST`          | `127.0.0.1` | Address `npm start` listens on. `0.0.0.0` for every network.  |
| `PASSWORD`      |             | If set, the browser asks for it before showing anything.      |
| `ALLOWED_HOSTS` |             | Extra host names accepted while `HOST` is loopback (commas).  |

### Folder layout

Videos are stored as `DIRECTORY/<source>/<title>/<video files>`:

```
videos/                  <- DIRECTORY
└── source/
    └── title/
        ├── video1.mp4
        └── video2.mp4
```

For example, with `DIRECTORY=hololive`:

```
hololive/
├── suisei/              <- source
│   ├── tetris/          <- title
│   │   ├── tetris1.mp4
│   │   └── tetris2.mp4
│   └── mario kart/
│       └── mario.mp4
└── pekora/
    └── minecraft/
        └── tnt.mp4
```

- Each title folder becomes one entry in the gallery; its video files are
  listed on the watch page in natural order (`2.mp4` before `10.mp4`).
- Video files are `.mp4`, `.m4v`, `.webm`, `.mkv` and `.mov`, in any case
  (`clip.MP4` too). Other files are ignored. The server streams them as they
  are, without converting, so the browser has to support the codecs inside:
  H.264 or VP9 video plays in current browsers whatever the container, while
  e.g. HEVC in a `.mkv` or ProRes in a `.mov` may not.
- The folder is scanned on startup and watched for changes: new titles and
  videos show up, and removed folders are dropped from the database, about two
  seconds after files stop being added, removed or renamed (a file still being
  copied isn't scanned halfway). It is also scanned every 10 minutes in case a
  change was missed, which can happen on network drives and some Docker
  setups. If the folder can't be watched (e.g. it doesn't exist yet, or Linux's
  `fs.inotify.max_user_watches` limit is reached), it is scanned every minute
  instead and watching is tried again each time.
- If ffmpeg is configured and a title folder has no `tn.png`, a thumbnail is
  made from its first video at `THUMBNAIL_AT` (the middle by default) and
  saved there as `tn.png`. Thumbnails are made one at a time. If one fails,
  that video is tried again after 5 minutes, then 10, 20 and so on, up to once
  a day (the wait resets when the server restarts).
- To make thumbnails again, e.g. from another point, see
  [Thumbnails](#thumbnails). Deleting `tn.png` also makes a new one, at
  `THUMBNAIL_AT`.
- A title's date added is when its folder was created (the folder's
  modification time where the file system doesn't record creation).
- Renaming or moving a title folder keeps its id, count, tags and date added,
  as long as its video file names stay the same. This is recognised by the file names, so
  if several titles that moved or disappeared together have the same names
  (e.g. just `1.mp4`), they can't be told apart and start over. A folder that
  comes back within 10 minutes of being removed also keeps its count and tags.

## Running

| Command                                      | What it does                                                          |
| -------------------------------------------- | --------------------------------------------------------------------- |
| `npm run dev`                                | Dev server with hot reload; the API runs inside Vite (port 5173).     |
| `npm run build`                              | Type-checks and builds the client into `dist/`.                       |
| `npm run build:server`                       | Bundles the server into `dist-server/`.                               |
| `npm start`                                  | Runs the built server, serving `dist/` and the API on `PORT`.         |
| `npm run thumbnails`                         | Makes thumbnails again (after `build:server`). See [Thumbnails](#thumbnails). |
| `npm test`                                   | Runs the tests once (`npm run test:watch` reruns them on changes).    |
| `npm run test:smoke`                         | Starts the built server and checks it serves pages and the API.       |
| `npm run typecheck`                          | Type-checks the client, server, tests and config files.               |
| `npm run lint`                               | Runs ESLint.                                                          |
| `npm run format`                             | Formats the code with Prettier (`format:check` only checks).          |

To run in production:

```sh
npm run build && npm run build:server && npm start
```

Run these from the repository root: the server looks for `dist/` and `.env`
in the current folder.

### Thumbnails

New titles get a thumbnail automatically. To make them again, for example
to try another point in the videos, run this on the machine with the videos
(after `npm run build:server`), whether the server is running or not:

```sh
npm run thumbnails                        # every title, at THUMBNAIL_AT
npm run thumbnails -- --at 25%            # every title, a quarter of the way in
npm run thumbnails -- --at 1:30 suisei    # only the titles in suisei/
npm run thumbnails -- --at 90 "suisei/mario kart"   # only this title
```

- `--at` takes a percentage (`25%`), seconds (`90`) or a timestamp (`1:30`).
  Without it, `THUMBNAIL_AT` is used. Once you've found a point you like, set
  `THUMBNAIL_AT` in `.env` so new titles use it too.
- Thumbnails are made one at a time from each title's first video and replace
  the old ones. If one can't be made (e.g. the point is past the end of the
  video), the old one is kept and the command exits with `1`.
- A running server serves the new thumbnails at once; reload the page to see
  them.
- With Docker: `docker compose exec video-player npm run thumbnails -- --at 25%`.

There is deliberately no button or API for this: anyone who can open the site
could use it.

### Access

There are no user accounts. The defaults keep the server to the machine it
runs on:

- `npm start` listens on `127.0.0.1`, so other machines can't connect. Set
  `HOST=0.0.0.0` to open it to your network (in dev, `npm run dev -- --host`).
- While it listens on `127.0.0.1`, requests for host names other than
  `localhost`, `127.x.x.x` and `[::1]` are refused with `403`. This stops a
  web page from reaching the server through a domain that resolves to
  `127.0.0.1` (DNS rebinding). If a reverse proxy on the same machine serves
  the site under another name, add that name to `ALLOWED_HOSTS`.
- Changes (`POST` and `DELETE`) sent by a page on another site are refused with
  `403`, so a web page you visit can't change counts or delete videos. Behind a
  reverse proxy, pass on the original `Host` header (nginx:
  `proxy_set_header Host $host;`) or set `X-Forwarded-Host`.
- With `PASSWORD` set, every page and API request needs it, through HTTP Basic
  authentication: the browser asks once, with any user name. For the API, send
  `Authorization: Basic <base64 of "user:password">` (curl: `-u user:password`).
  Basic authentication sends the password unencrypted over plain HTTP, so put
  the server behind HTTPS if it is reachable from outside your network.

### Docker

The image builds the app and includes ffmpeg, so thumbnails work without
setting any paths. With [docker-compose.yml](docker-compose.yml):

```sh
mkdir -p videos data   # an existing db.json goes in data/
docker compose up -d   # then open http://localhost:3000
```

- `videos/` is mounted as `DIRECTORY` and `data/` holds `db.json`. `db.json`
  is not mounted as a single file because saving replaces it with a rename,
  which a single-file mount doesn't allow.
- The server runs as uid 1000, which needs write access to both folders
  (thumbnails are saved next to the videos, and deleting a title deletes its
  folder). On Linux, `sudo chown -R 1000:1000 videos data` if needed.
- The image sets `HOST=0.0.0.0` so Docker can forward the port, and
  docker-compose.yml publishes it on `127.0.0.1` only. To open it to your
  network, edit `ports` and set `PASSWORD` (see [Access](#access)).

## Tests

Tests use Vitest and sit next to the code as `*.test.ts(x)`. Server tests use
Supertest against a temporary `DIRECTORY` and `DB_FILE` (your `.env` and
`videos/` are not touched) and don't need ffmpeg. Client tests use Testing
Library in jsdom with the API calls mocked.

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs lint, the format
check, the type-check, the tests, both builds and the smoke test on Node 22 and
24 for every push and pull request. A second job builds the Docker image and
checks the running container.

## Pages

| Path                                          | Page                                                        |
| --------------------------------------------- | ----------------------------------------------------------- |
| `/`                                           | Gallery of every title, newest first                        |
| `/?search=<term>&filter=<source>&sort=<sort>` | Gallery filtered by a search term and/or sources, sorted    |
| `/watch/<id>?index=<n>`                       | Watch page for a title, playing its `n`th video (default 0) |

The search matches title names and tags, ignoring case. `sort` is `newest`
(default), `oldest`, `name`, `name-desc`, `most` or `least` (watched). The
gallery shows 24 titles at first and adds more as you scroll.

## API

A title is returned as:

```ts
{
    id: string;      // generated when the title is first found
    title: string;   // title folder name
    source: string;  // source folder name
    counter: number;
    tags: string[];
    vids: string[];  // video file names in the title folder
    added: number;   // when the title folder was created, in ms since 1970
}
```

Request bodies are JSON. Invalid bodies return `400`, and unknown ids and
unknown `/api` paths return `404`. Without the password (if `PASSWORD` is set)
requests return `401`, and changes sent from another site `403`. Errors are sent as JSON:
`{ "error": "<message>" }`.

| Method   | Path                    | Description                                                                                                   |
| -------- | ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/videos`           | List titles. Optional `search=<term>` and `filter=<source>` (repeat it or separate sources with commas). `sort=added\|name\|count` (default `added`) and `order=asc\|desc` (default newest, A to Z and most watched first). |
| `GET`    | `/api/videos/id/<id>`   | Get one title.                                                                                                |
| `DELETE` | `/api/videos/id/<id>`   | Delete the title's folder **from disk** and remove it from the database.                                      |
| `GET`    | `/api/sources`          | List source names. With `search=<term>`, only sources that have matching titles.                              |
| `GET`    | `/api/stream/<id>`      | Stream a video. `index=<n>` picks the file (default 0). Supports single `Range` requests (`206`, `416`).      |
| `GET`    | `/api/thumbnail/<id>`   | The title's `tn.png`.                                                                                         |
| `POST`   | `/api/count`            | `{ "id", "num" }`: add the integer `num` (may be negative) to the counter. Returns the new counter.           |
| `GET`    | `/api/tags`             | List every tag in use, the most used first.                                                                   |
| `POST`   | `/api/tags`             | `{ "id", "tags" }`: replace the tags. Tags are trimmed; empty and duplicate ones are dropped.                 |
| `POST`   | `/api/tag`              | `{ "id", "tag" }`: add a tag (a non-empty string, trimmed).                                                   |
| `DELETE` | `/api/tag`              | `{ "id", "tag" }`: remove a tag.                                                                              |

## Database

`DB_FILE` holds `{ "<id>": <title>, ... }`. The server keeps it in memory and
writes it after every change and after each scan, through a temporary file and
a rename, so a crash can't leave a half-written file. Back it up if you care
about your counts and tags.

## License

MIT. See [LICENSE](LICENSE).
