# Claude in Codex

This local patch adds Fable 5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5 to the standard Codex CLI `/model` picker. It targets OpenAI Codex **0.177.4** on Linux. The npm installation remains available.

## Use

Run `codex`, open `/model`, select a Claude model and choose an effort. The picker supports Low, Medium, High, Extra high and Max. Press **s** on the effort screen for a session-only change. Enter saves the default using Codex's normal settings. Select a GPT model the same way to switch back.

Selecting a different provider in a conversation sends the retained conversation, instructions and tool results to that provider on the next request. Use a new chat for work that should stay with one provider. Claude models have text input only. Earlier images have an omission marker where present. OpenAI-hosted web search and image generation are unavailable through this adapter.

## Control the initial context

Codex can import all ChatGPT connector tools. On a large account those schemas can dominate the context before the first message. To turn off that import for both the patched and stock CLIs, run `codex features disable apps` and start a new session. This keeps separately configured MCP servers and local skills. It leaves the connections in ChatGPT alone. To restore the import, run `codex features enable apps`. Installation leaves this preference to the user.

The SDK uses the launch directory or the explicit `--cd` directory. The bridge removes the stock GPT identity sentence from the Claude copy of the developer preamble after a model switch. It leaves the underlying Codex history intact.

## Architecture

* `codex.patch` overlays the model list in memory. It routes the listed Claude models on Codex's OpenAI provider to a per-process loopback Responses endpoint. GPT uses its existing transport. The local route uses a separate random bearer and a direct HTTP client. The launcher variables are filtered from tool environments.
* `bridge/codex.mjs` starts the embedded Codex server with `--no-daemon`. The installed shared daemon, remote connections, and the npm updater remain separate. No Codex home override is required.
* `bridge/claude-provider.mjs` uses the Claude Agent SDK for inference. It runs with one turn per request, empty built-in tools and skills, a deny hook, no configured MCP servers, no session files and SDK compaction disabled. Claude emits framed text and function requests. `bridge/tools.mjs` translates those requests into Codex events. Codex validates, approves, dispatches and returns tool results. A malformed or unknown function request fails closed.
* One live SDK query retains signed thinking inside the Claude session while Codex appends new inputs. The adapter checks the thread, model, effort, tool instructions and prior history before continuing. It starts fresh on divergence or compaction. Restarting the CLI, an idle hour, a failed call, or eviction from the eight-session pool can end continuity. The provider decides whether a prefix qualifies for a cache hit. Signed thinking is never returned as answer text.
* Codex requests compaction at **500,000 active context tokens** within a 1,000,000-token window. Input includes uncached, cache-write and cache-read tokens once each. Codex combines the latest usage with its estimates for appended items. Codex requests the summary through the selected model and owns the replacement history. Explicit Codex configuration overrides can change the limit.

## Install

The tested environment uses Node 24 with a global npm installation of `@openai/codex` under that Node prefix, Claude Code at `~/.local/bin/claude` signed into a Claude subscription, the Claude Agent SDK 0.3.334, Rust 1.99.1 via rustup, Git, curl, a C/C++ toolchain, pkg-config, OpenSSL development files and CMake. The SDK dependency is pinned in the npm lockfile. API key overrides are rejected. The versioned model list is in `bridge/model.json` and requires corresponding account access.

With `~/.local/bin` before npm's bin directory on PATH, run

```sh
./install.sh
hash -r
codex --version
codex
```

The installer includes the matching Codex code-mode host and uses bundled ripgrep when available. It builds when `bin/codex` is missing, runs the tests, and places the launcher in `~/.local/bin` and the implementation in `~/.local/share/codex-claude`. It will refuse to overwrite an unrelated `~/.local/bin/codex`. Use `./build.sh` explicitly after modifying the Rust patch. The build verifies the tagged source archive and uses Cargo's development profile with debug symbols stripped. Build products, dependencies, usage metadata, personal settings and credentials are excluded from this repository.

An optional local `quota.mjs` alongside the installed `bridge` directory can export synchronous `check(weeklyReserve, fiveHourReserve)` and `record(rateLimitInfo)` functions. A nonempty refusal string stops inference. The personal quota policy is outside this repository.

## Verification and updates

Run `node --test bridge/*.test.mjs` after building and installing dependencies. The suite includes an actual Codex tool loop with synthetic usage crossing the compaction threshold, plus the real SDK and Claude Code pointed at a loopback Messages fixture with synthetic signed thinking. No paid inference is needed for those tests.

For an unmodified session use `CODEX_STOCK=1 codex -m gpt-6.3-astra` or choose another GPT model available to your account. To remove the override, select a GPT default, remove the launcher symlink and clear the shell command cache.

A normal npm update leaves the patched binary pinned. When updating the integration, apply `codex.patch` to the new upstream tag in a fresh source tree, review conflicts and model routing, update the tag, checksum, toolchain and launcher version check, then rebuild and rerun the tests. The patch derives from [OpenAI Codex](https://github.com/openai/codex/tree/rust-v0.177.4). See LICENSE and NOTICE for upstream notices.
