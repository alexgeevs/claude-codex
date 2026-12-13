# Claude in Codex

Claude in Codex adds Claude to Codex using the official [Claude Agent SDK](https://platform.claude.com/docs/en/agent-sdk/overview) from Anthropic, and can run against your Claude subscription quota.

This is beneficial for model diversification, in part because of how conservative some GPT models can be, but also because of the rather scandalous manoeuvres Claude Code sometimes performs.

I also came across a benchmark suggesting that Claude might actually perform better inside Codex than inside Claude Code, although I cannot recall the exact source at this time, so the information is not wholly reliable.

I recommend trying this, but must stress that there is **ABSOLUTELY NO WARRANTY**. I am also uncertain where this falls under Anthropic's policies. Claude suggested that personal use through the official Agent SDK should be fine, but then again, it is an LLM. I would not risk an account you rely on, and would recommend checking Anthropic's current policies before using this.

![Claude models in the Codex model picker](screenshot.png)

## Features

You can switch between the four Claude models included at the time of writing (Fable 5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5), as well as change the reasoning effort from Low to Max, subject to model availability.

It uses Codex's native tools, including its tool loop and even compaction, and maintains an Agent SDK session in the background to preserve prompt caching where possible. The integration is configured for a 1-million-token context window, with automatic compaction at 500,000 active context tokens.

## Requirements and installation
*Some of the following text is no longer my own*

You need Claude Code signed into a Claude subscription, as well as Codex 0.177.4. This is the version it was made for; I will aim to keep it up to date with new models and new Codex versions.

The current installation is designed for Linux. The tested setup uses:

- Node.js 24 and a global npm installation of `@openai/codex` under the same Node prefix.
- Claude Code installed at `~/.local/bin/claude`.
- Rust 1.99.1 via rustup.
- Git, curl, CMake, pkg-config, OpenSSL development files and a C/C++ toolchain.

The Claude Agent SDK (0.3.334) is installed automatically by the script. API-key authentication is not currently supported, and can most likely be done directly in codex.

If necessary, install the matching stock Codex version and Rust toolchain:

```sh
npm install -g @openai/codex@0.177.4
rustup toolchain install 1.99.1
```

Then clone and install the project:

```sh
git clone https://github.com/alexgeevs/claude-codex.git
cd claude-codex
./install.sh
export PATH="$HOME/.local/bin:$PATH"
hash -r
codex --version
```

The installer verifies the upstream source archive, builds the patched Codex binaries if needed, installs the bridge dependencies and runs the tests. Your original npm installation is preserved. Keep `~/.local/bin` ahead of npm's binary directory in your shell's `PATH` for subsequent sessions.

## Usage

After installing it, start a new Codex chat by running `codex`. You should be able to switch to the Claude models from the `/model` screen, which is also where you change the reasoning effort.

Press Enter on the effort screen to save your selection as the default, or press `s` for a session-only change. Select a GPT model to switch back.

To use the original, unmodified Codex installation instead:

```sh
CODEX_STOCK=1 codex
```

## Architecture


A small Rust patch adds Claude to Codex's model picker and redirects Claude inference requests to a local JavaScript bridge. GPT requests continue to use the original Codex transport.

The bridge uses the Claude Agent SDK for inference, but Codex still manages tool execution, permissions, conversation history and compaction. The SDK's own tools are disabled. Compatible requests reuse an in-memory SDK session to retain signed thinking and facilitate prompt-cache reuse.

The bridge listens only on loopback and uses a randomly generated authentication token. This is not a guarantee of security.

## Limitations and privacy

- Switching between GPT and Claude in an existing conversation can send its retained readable history, instructions and tool results to the other provider. Start a new chat if you want to keep its contents with one provider.
- Claude inference through this bridge is text-only. Historical images are replaced with omission markers; OpenAI-hosted web search and image generation are unavailable on the Claude route.
- Cache hits are not guaranteed, and session continuity may be lost when restarting Codex, switching models or effort, or compacting a conversation.
- The advertised context window and compaction threshold are integration settings, not guarantees of the provider's effective context capacity.
- The integration requires subscription authentication and is tied to a particular Codex release and installation layout.
- Model inputs while something is running may be delayed by a substantial period.

ChatGPT connector tool schemas can also consume a considerable amount of initial context. If you do not need them, run `codex features disable apps` and start a new session. This affects both stock and patched Codex, but leaves separately configured MCP servers and local skills available. Run `codex features enable apps` to restore the import.

## Maintenance and development

The repository consists primarily of `codex.patch`, the JavaScript bridge in `bridge/`, and the build and installation scripts.

To rebuild after changing the Rust patch, and then reinstall:

```sh
./build.sh
./install.sh
```

If the upstream working tree already contains a different patch, a fresh build tree may be required. To run the tests after building and installing dependencies:

```sh
node --test bridge/*.test.mjs
```

The tests use synthetic responses and local test endpoints to exercise tool translation, authentication, caching, session continuity and context compaction without paid inference.

An optional `quota.mjs` file in `~/.local/share/codex-claude/` can provide synchronous `check(weeklyReserve, fiveHourReserve)` and `record(rateLimitInfo)` functions. Returning a nonempty refusal string from `check()` stops inference. No personal quota policy is included.

Normal npm updates do not update the patched binary. Updating the integration requires porting the patch to the new upstream release, updating the pinned versions and source checksum, rebuilding and rerunning the tests.

To uninstall, select a GPT model as the default, remove the integration's launcher symlink at `~/.local/bin/codex` and run `hash -r`. Your original npm installation will remain available.

## Licence and disclaimer

**There is ABSOLUTELY NO WARRANTY.** Use this at your own risk. I will not assist with any matters. The code was almost entirely AI-generated, and I cannot guarantee that there are no issues, including security problems. Furthermore, I cannot confirm whether this use is permitted under the relevant providers' policies.

This project is based on [OpenAI Codex](https://github.com/openai/codex/tree/rust-v0.177.4), credited to OpenAI, and uses Anthropic's Claude Agent SDK as a separate dependency. It is licensed under Apache 2.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE) for the upstream licensing and attribution notices.

I wrote this as an addition to Codex after finding that neither Codex nor Claude Code were particularly impressive as of late. It is an independent, non-commercial experiment intended for personal use and is not affiliated with, endorsed by or maintained by either OpenAI or Anthropic.
