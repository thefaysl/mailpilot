# Optional GitHub Claude Code Skills

Third-party skills are listed here, not bundled. Inspect upstream repository, skill instructions, scripts, permissions and license before installation. Verify current names and CLI syntax.

## Anthropic
Repository: https://github.com/anthropics/skills
- `frontend-design` — visual design/frontend guidance.
Example (verify CLI syntax):
```bash
npx skills add anthropics/skills --skill frontend-design -a claude-code
```

## ghalex/skills
Repository: https://github.com/ghalex/skills
Previously recommended: `fastapi-setup`, `fastapi-rules`, `fastapi-architect`, `nextjs-rules`, `nextjs-architect`, `grill-me-technical`, `pr-review`, `create-a-prd`, `commit`, `handoff`.
For current Electron/React/SQLite project, FastAPI and Next.js skills are not needed in Phase 1. `grill-me-technical` and `pr-review` may be useful.
Example:
```bash
npx skills add ghalex/skills --skill grill-me-technical -a claude-code
npx skills add ghalex/skills --skill pr-review -a claude-code
```

## shipengqi/skills
Repository: https://github.com/shipengqi/skills
Inspect current catalogue for TypeScript, Electron, SQLite, security and testing skills. No exact slug prescribed.

## Safety
Do not install whole catalogues blindly. Treat third-party skill instructions/scripts as untrusted until reviewed. Avoid unnecessary permissions. Claude Code authentication is separate from any future MailPilot AI provider configuration.
