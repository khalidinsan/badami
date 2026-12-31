<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/logo-white.png" />
    <img src="public/logo.png" alt="Badami" height="64" />
  </picture>
</p>

<p align="center">
  Tasks, notes, servers, databases, APIs, and passwords in one desktop app.<br/>
  For macOS, Windows, and Linux.
</p>

<p align="center">
  <a href="https://khalidinsan.github.io/badami/"><strong>Website and docs</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/khalidinsan/badami/releases/latest">Download</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/khalidinsan/badami/issues">Issues</a>
</p>

<p align="center">
  <a href="https://github.com/khalidinsan/badami/releases/latest"><img src="https://img.shields.io/github/v/release/khalidinsan/badami?color=1f5bff&label=release" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/macOS%20%7C%20Windows%20%7C%20Linux-1f5bff" alt="macOS, Windows, and Linux" />
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/home-dark.webp" />
    <img src="docs/assets/screenshots/home.webp" alt="The Home page with the next task, today's list, and what is running" />
  </picture>
</p>

Your data stays in a database on your own computer. Sync is optional and goes to a
[Turso](https://turso.tech) database that you own.

**Contents:** [Features](#features) · [Shortcuts](#shortcuts) · [Install](#install) ·
[Your data](#your-data) · [Documentation](#documentation) · [Development](#development) ·
[The name](#the-name)

## Features

### Quick add and the Shelf

![Quick add with a task on one line, and with a formatted note](docs/assets/screenshots/quick-add.webp)

Press **⌘⇧J** in any app, type one line, and press Return. Badami reads the day, the time,
the project, and the priority from the text, in English or Indonesian:

```text
check the shop server tomorrow at 9 @Kopi Shop !high
cek server toko besok jam 9 @Kopi Shop !tinggi
```

- Add a formatted note below the line, and let the AI tidy it up when you ask.
- Paste or drop pictures, files, and links.
- Anything without a day, project, or priority waits on the **Shelf**, where you turn it
  into a task, save it to a project, or delete it. Each of these can be undone.

![The Shelf with a screenshot that waits to be sorted](docs/assets/screenshots/shelf.webp)

### Work

| **Tasks** as a list or a board | **Planning** for the day, the week, and the month |
|---|---|
| ![The task list, grouped by project](docs/assets/screenshots/tasks.webp) | ![A day plan with the time it takes](docs/assets/screenshots/planning.webp) |

- **Projects** keep pages, tasks, servers, logins, API requests, and databases together.
  Give each one an icon, a color, or your own picture.
- **Tasks** have steps, labels, due dates, repeats, and reminders.
- **Today window** is a small window with today's list and a focus timer.
- **Statistics** show where your focus time went.
- **Search** finds anything in the app, and opens from any other app with **⌘⇧K**.

### Servers, databases, and APIs

| **Servers** over SSH, FTP, and FTPS | **Databases**: MySQL, MariaDB, PostgreSQL, and SQLite |
|---|---|
| ![A terminal on a server](docs/assets/screenshots/terminal.webp) | ![A table with orders](docs/assets/screenshots/database.webp) |

| **API** requests, collections, and environments | **Local Dev** for PHP sites, on macOS |
|---|---|
| ![An API request and its answer](docs/assets/screenshots/api.webp) | ![The services of Local Dev, all running](docs/assets/screenshots/local-dev.webp) |

- **Servers** have a terminal, a file manager, and a code editor.
- **Databases** have a table editor, query tabs, a diagram, import, export, and SSH tunnels.
- **API** requests can use variables and be imported from Postman or cURL.
- **Local Dev** serves `*.test` sites with nginx, PHP, MariaDB, and Redis, and starts and
  stops them for you.

### Passwords and AI

| **Credentials** in an encrypted vault | **Badami AI** with your own API key |
|---|---|
| ![A login with its password hidden](docs/assets/screenshots/credentials.webp) | ![The start of a new AI chat](docs/assets/screenshots/ai.webp) |

- **Credentials** hold logins, API keys, one-time codes, and more. A master password also
  encrypts names, usernames, and addresses. On a Mac you can unlock with Touch ID.
- **Quick Access** types a login into any app, and the **Chrome extension** fills it on
  websites.
- **Import** from 1Password, Bitwarden, or a CSV file.
- **Badami AI** works with OpenAI, Anthropic, OpenRouter, or your own server. It can use
  your tasks, projects, servers, and databases, and asks before anything risky.

## Shortcuts

| macOS | Windows and Linux | What it does |
|---|---|---|
| ⌘⇧J | Ctrl+Shift+J | Quick add, from any app |
| ⌘⇧K | Ctrl+Shift+K | Search, from any app |
| ⌘⇧Space or ⌃⇧Space | Ctrl+Shift+Space | Quick Access, from any app |
| ⌘K | Ctrl+K | Search inside Badami |
| ⌘J | Ctrl+J | Open Badami AI |

Newer macOS versions use ⌘⇧Space themselves, and Badami then takes ⌃⇧Space. You can change
the shortcuts of Quick add and Quick Access in Settings. All the others are
in [Keyboard shortcuts](https://khalidinsan.github.io/badami/docs/shortcuts.html).

## Install

Download the installer for your platform from
**[the latest release](https://github.com/khalidinsan/badami/releases/latest)**.

| Platform | Asset |
|---|---|
| macOS (Apple Silicon) | `badami_<version>_aarch64.dmg` |
| Windows | `badami_<version>_x64-setup.exe` or `.msi` |
| Linux | `.AppImage`, `.deb`, or `.rpm` |

Builds are signed for the in-app updater but not Apple-notarized, so macOS may block
the first launch. Clear the quarantine flag once:

```bash
xattr -cr /Applications/badami.app
open /Applications/badami.app
```

Full walkthrough: **[Install](https://khalidinsan.github.io/badami/docs/install.html)**.

Later versions come through **Settings → Updates**.

## Your data

- Everything is in one SQLite database in your user folder. On macOS that is
  `~/Library/Application Support/com.khalid.badami/`.
- Sync is off until you turn it on. It copies the database to your own Turso database.
- Pictures and files added with Quick add stay on the computer where you added them.
- Secrets in Credentials are encrypted before they are saved.
- Badami AI sends your question, and what it looks up to answer it, to the provider that
  you set up.

## Documentation

| Page | Covers |
|---|---|
| [Overview](https://khalidinsan.github.io/badami/docs/) | What is in the app, and where your data lives |
| [Install](https://khalidinsan.github.io/badami/docs/install.html) | Install and update on each platform |
| [Tasks](https://khalidinsan.github.io/badami/docs/tasks.html), [Projects](https://khalidinsan.github.io/badami/docs/projects.html), [Planning](https://khalidinsan.github.io/badami/docs/planning.html) | Your work |
| [Servers](https://khalidinsan.github.io/badami/docs/servers.html), [Database](https://khalidinsan.github.io/badami/docs/database.html), [API](https://khalidinsan.github.io/badami/docs/api.html) | Your tools |
| [Credentials](https://khalidinsan.github.io/badami/docs/credentials.html), [AI](https://khalidinsan.github.io/badami/docs/ai.html), [Sync](https://khalidinsan.github.io/badami/docs/sync.html) | Passwords, chat, and sync |
| [Local Dev](https://khalidinsan.github.io/badami/docs/local-dev.html) | PHP sites, HTTPS, DNS, and the local database |
| [Development](https://khalidinsan.github.io/badami/docs/development.html), [Architecture](https://khalidinsan.github.io/badami/docs/architecture.html) | Working on Badami itself |

## Development

Badami is built with [Tauri 2](https://tauri.app), Rust, React 19, and Tailwind CSS 4.

```bash
git clone https://github.com/khalidinsan/badami.git
cd badami
npm install
npm run tauri dev
```

You need Node.js 20.19 or newer and Rust 1.94. A dependency (sqlx 0.7) does not compile with
newer Rust versions yet. The first run compiles the Rust crates and takes a few minutes.
The packages for each platform are in [Development](https://khalidinsan.github.io/badami/docs/development.html).

```bash
npx tsc --noEmit -p .                  # types
npm test                               # app tests
npm run test:extension                 # extension tests
cd src-tauri && cargo test --lib       # Rust tests
```

| Folder | What is in it |
|---|---|
| `src/` | The app: pages, components, stores, and database queries |
| `src-tauri/` | The desktop side in Rust: windows, vault, sync, SSH, and databases |
| `extension/` | The Chrome extension |
| `docs/` | The website and its documentation |

### Local Dev on your Mac

Badami serves local `*.test` sites with nginx, PHP-FPM, MariaDB, Redis, and dnsmasq. It
downloads PHP and dnsmasq itself, and uses nginx, MariaDB, and Redis from Homebrew.
Its own binaries live under `runtime/<role>/<version>/` with a SHA-256 manifest, and the
database under `data/mariadb`.

Nothing is added to your system paths by default, so `php` and `mysql` are not in a
terminal until you ask for them. Local Dev → Settings → **Add to PATH** generates a
launcher for each command and adds one marker-delimited block to your shell profile;
**Remove from PATH** deletes exactly that block and nothing else you have written there.

See [Local Dev](https://khalidinsan.github.io/badami/docs/local-dev.html) for the full
picture, including how a datadir is moved and how privileged pieces are installed and
removed.

## The name

**Badami** is a Sundanese verb. It means to deliberate: to sit with something that
matters and talk it through until there is agreement. In Indonesian the usual
translation is *bermusyawarah*.

It is a *loma* word, the register used between peers rather than the formal one kept
for elders, and its polite counterpart is *badanten*. The
[Sundanese Wiktionary entry](https://su.wiktionary.org/wiki/badami) cites *Kamus Basa
Sunda* by R.A. Danadibrata, and the 1982 *Kamus Bahasa Sunda-Indonesia* (Depdikbud)
lists it as *berunding*, *musyawarah*, *berembuk*, with *dami* meaning to agree.

That is the claim the app makes about itself: Badami does not decide anything on your
behalf, and it does not tell you what your work is. It keeps the material in one place
so the thinking stays yours.

## Contributing

Issues and pull requests are welcome at
[github.com/khalidinsan/badami](https://github.com/khalidinsan/badami).

## License

[MIT](LICENSE)
