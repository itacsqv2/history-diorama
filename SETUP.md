# One-time setup

AGENTS.md and this repo's PR template assume the skills below. Claude Code plugin marketplaces are registered per machine, not committed to the repo, so run the steps below once per machine, not on every checkout.

### Code review: `/review`

Runs the /review verdict referenced in AGENTS.md board conventions and the pull request template.

    /plugin marketplace add anotherbuginthecode/skills
    /plugin install review@skills

### Task to PR: `/task-to-pr`

Takes a task from an issue through a tested, reviewed pull request; referenced by AGENTS.md's Workflow for code changes section.

    /plugin marketplace add anotherbuginthecode/skills
    /plugin install task-to-pr@skills
