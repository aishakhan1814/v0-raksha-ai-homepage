# Set up this RakshAI Codex handoff kit

## What is included
- `AGENTS.md` — instructions Codex should follow in this repository.
- `CURRENT_STATE.md` — known project state and the immediate next task. It explicitly says Phase 2 still needs review; it does not invent results.
- `CODEX_PROMPTS.md` — prompts to retrieve the Phase 2 handoff, fix verified blockers, audit prototype readiness, and verify a release candidate.

## Install into your existing RakshAI folder (Windows)
1. Download and extract `rakshai_codex_handoff_kit.zip`.
2. Open your existing RakshAI project folder — the one containing `package.json` and/or the application source.
3. Copy the three Markdown files (`AGENTS.md`, `CURRENT_STATE.md`, `CODEX_PROMPTS.md`) into the root of that project folder.
4. If `AGENTS.md` or `CURRENT_STATE.md` already exists, do not blindly overwrite it. Compare and merge the useful instructions/context first, preserving any more recent project-specific information.
5. Open that exact folder in Codex.
6. Start a new Codex task/chat and paste **Prompt 1** from `CODEX_PROMPTS.md`.
7. Review its findings before authorizing any code changes.

## Important
- The kit does not contain your application code or Antigravity's actual Phase 2 execution logs.
- Prompt 1 asks Codex to inspect the local repository and evidence. If Antigravity logs are only in its chat and not saved locally, export/copy them into the project (for example, `docs/antigravity/phase-2-execution-log.md`) before running Prompt 1. If you cannot retrieve them, Codex must say that and assess the current code/tests without pretending to know the original execution history.
- Keep the files in the same repository and commit them when appropriate, so another account can read the same project context.
- Never commit `.env`, credentials, API keys, tokens, donor/patient data, or other secrets.
