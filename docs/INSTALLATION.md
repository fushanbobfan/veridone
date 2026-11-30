# Installation and configuration

## Prerequisites

- Windows 10/11, current macOS, or a maintained Linux distribution.
- Node.js 22.18 or a later 22.x, 24.11 or a later 24.x, or 26 or later.
- Git 2.32 or newer, on an absolute `PATH` entry or named by `VERIDONE_GIT`.
- pnpm 11.9.0. Corepack can activate it with `corepack prepare pnpm@11.9.0 --activate`. Node.js 26 ships without Corepack. Install it there first, as [Corepack's README](https://github.com/nodejs/corepack#manual-installs) says: remove a global Yarn or pnpm (`npm uninstall --global yarn pnpm`, or the way it was installed, such as `brew uninstall yarn`), then run `npm install --global corepack`.

`better-sqlite3` ships prebuilt binaries for common platforms. A platform without a matching binary also needs the native build toolchain required by Node-API packages.

## Development run

```bash
pnpm install --frozen-lockfile
pnpm dev
```

This one command starts the loopback API on `127.0.0.1:4317` and Vite on `127.0.0.1:4173`.

## Built local run

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

The local client and service are separate processes managed by one root command. Open `http://127.0.0.1:4173`.

## Data location

SQLite data is stored outside the repository by default:

- Windows: `%LOCALAPPDATA%\VeriDone\veridone.db`
- macOS: `~/Library/Application Support/VeriDone/veridone.db`
- Linux: `${XDG_DATA_HOME:-~/.local/share}/veridone/veridone.db`

The database uses versioned migrations, foreign keys, WAL journaling, and normal synchronous mode. Use the in-product verified JSON backup for portability; do not copy a live WAL database as a backup.

## Environment variables

| Variable                   | Default                  | Purpose                                                                      |
| -------------------------- | ------------------------ | ---------------------------------------------------------------------------- |
| `VERIDONE_HOST`            | `127.0.0.1`              | API bind address.                                                            |
| `VERIDONE_PORT`            | `4317`                   | API port.                                                                    |
| `VERIDONE_DATA_DIR`        | OS application-data path | SQLite directory.                                                            |
| `VERIDONE_ALLOWED_ORIGINS` | none beyond defaults     | Comma-separated extra browser origins.                                       |
| `VERIDONE_DEMO`            | unset                    | `1` reports demo service mode; the hosted static demo makes no API requests. |
| `VERIDONE_WEB_PORT`        | `4173`                   | Vite/preview port.                                                           |
| `VERIDONE_API_PORT`        | `4317`                   | Vite proxy target.                                                           |
| `VERIDONE_GIT`             | first `git` on `PATH`    | Absolute path of the Git executable VeriDone starts.                         |

On Windows, without `VERIDONE_GIT`, VeriDone starts the `git.exe` in the directory that the first `git` on `PATH` reports with `git --exec-path`, when that reports the same version, and starts the Git commands that run `sh`, `git submodule` and the fetch that prepares a check's checkout, through that first `git`.

Remote binding, TLS termination, and multi-user authentication are deliberately unsupported in v1. The service refuses non-loopback hosts.

## Troubleshooting

- **Local service unavailable:** confirm both ports are free and `pnpm dev` still runs. A page that has not reached the service falls back to visibly synthetic data, or says on its loading screen that the service has not answered. A page that has reached it keeps the last data it received, marked with the time it arrived, and goes back to normal at the first answer. A service that hangs counts as stopped after about 30 to 45 seconds, longer on a workspace that has answered slowly before.
- **Repository rejected:** add its canonical parent as an approved root first. Symlinks resolving outside that root are rejected.
- **Check cannot run:** commit the work, then rebind the work item; checks run on a clean checkout of the bound commit and refuse a work tree with uncommitted changes. If the message says the pinned tool changed or is missing, review the tool and choose **Pin tool again** under **Checks**. A check starts from the committed files alone, so it must install any dependencies it needs. If the tool cannot be pinned, or the check needs a setup step, a longer timeout, or other arguments, choose **Replace** under **Checks**; choose **Retire** if it no longer applies. Any check that stays approved holds the gate until it passes.
- **A folder is gone:** remove the root or repository under **Roots** or **Repositories** if it will not come back. A root or repository whose folder is missing affects only what is under it, and **Roots** and **Repositories** show which. Put the folder back, or add its new location as a new root, connect the repository there, and choose **Change repository** in the review. You can reject the work item, request changes, or override the lock meanwhile.
- **Backup too large:** a backup holds at most 500 MB, and writing or reading one near that size takes about 5 GB of memory. Past the limit, export says so and names the data directory; stop VeriDone and copy that directory to keep everything.
- **Native SQLite install fails:** install the platform compiler toolchain or use a supported Node 22 build with a prebuilt binary.
