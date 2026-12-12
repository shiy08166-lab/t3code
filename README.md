<p align="center">
  <a href="https://github.com/shiy08166-lab/binturong">
    <img src="./assets/prod/binturong-web-icon-192x192.png" width="80" height="80" alt="Binturong logo" />
  </a>
</p>

<h1 align="center">Binturong</h1>

<p align="center">The open-source control plane for coding agents — a community fork of <a href="https://t3.codes">T3 Code</a>.</p>

<p align="center">
  <a href="https://github.com/shiy08166-lab/binturong/releases"><strong>Download</strong></a> ·
  <a href="./docs/README.md">Docs</a> ·
  <a href="https://github.com/pingdotgg/t3code">Upstream T3 Code</a>
</p>

<p align="center">
  <a href="https://github.com/shiy08166-lab/binturong">
    <img src="./.github/readme/hero.webp" width="100%" alt="Binturong on desktop with a finished Claude thread, next to the phone app asking to approve a command from Codex" />
  </a>
</p>

Binturong runs the coding agents on your machine and gives them one fast interface. Start a thread at your desk, then approve the next step from your phone.

It works with Claude Code, Codex, Cursor, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, Binturong can control it.

## What you get

- **Your subscriptions.** Binturong does not resell tokens. It drives the agents you are already signed in to.
- **Every agent in one place.** Change models in the middle of a thread. Let Claude hand a task to Codex.
- **Desktop, web, and phone.** One server, and every client shows the same threads. The web UI works on phones too.
- **Remote ready.** Run agents on any machine. Connect over your local network, Tailscale, or [T3 Connect](./docs/user/remote-access.md).
- **Git built in.** Each thread can work in its own worktree. Review the diff, then commit, push, and open a pull request with one button.
- **Fast.** Performance is a feature here. We measure it, and we treat a dropped frame as a bug.
- **Open.** MIT licensed. If you don't like something, fork it.

## Install

Binturong is distributed as source and release artifacts from this repository — it is not on the upstream package managers.

### Desktop app

Download the latest installer for macOS, Windows, or Linux from [Releases](https://github.com/shiy08166-lab/binturong/releases).

### From source

Building from source gives you the `t3` command. Run `t3` to start the server and open the web app — the [development runbook](./docs/operations/development.md#first-checkout) has the exact steps.

### Sign in to an agent

Binturong needs one agent that is installed and signed in. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`.

[Provider setup](./docs/user/install.md#providers) has the steps for each agent. The [install docs](./docs/user/install.md) cover nightly builds, AppImage, WSL, and NixOS.

## "Wait, what are you selling me?"

Nothing. Binturong is a community fork of [T3 Code](https://t3.codes) by [Ping](https://github.com/pingdotgg) — credit for the original design and implementation belongs there. The fork exists to iterate fast on ideas upstream has not shipped, such as the heterogeneous-agent HQ contact layer.

We wanted something performant, remote-ready, and truly open. If we ever go the wrong direction, you have everything you need to fork and build the tool that you want.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Contributing

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Build from source with the [development runbook](./docs/operations/development.md#first-checkout). The [architecture overview](./docs/internals/overview.md) explains how it works.

## License

[MIT](./LICENSE)
