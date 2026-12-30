# mini-agent

A mini coding agent for the terminal that implements the open [Agent Skills specification](https://agentskills.io/specification). It runs on Claude Sonnet through the Anthropic SDK, and Claude decides which skill fits each request.

![A chat where the welcome-me skill loads for a newcomer and stays unloaded for a weather question](demo.gif)

## Run it

You need Node 24 or newer and a [Claude API key](https://platform.claude.com).

```sh
cp .env.example .env    # then add your key
npm install && npm start
```

`npm start` opens a chat. The panel on the right shows what Claude has of each skill: only its name and description, its full instructions, or a bundled file too. It needs a window at least 90 columns wide; a narrower one lists the loaded skills at the bottom.

To ask once and exit, pass the prompt. The answer goes to stdout and progress goes to stderr:

```sh
npm start -- "new to this project what should i do"
```

### Prompts to try

Press Tab in the chat to fill in the first three. Type `/new` between them, because a skill stays loaded for the rest of a chat.

| Prompt | What should happen |
| --- | --- |
| `new to this project what should i do` | Activates `welcome-me`. The answer starts with the skill's required header. |
| `what's the weather?` | No skill is loaded. The answer ends with `skills in context: none`. |
| `write a 3P update for the platform team: shipped SSO, next is audit logs, blocked on legal review` | Activates `internal-comms`, then reads only the one bundled guide it needs. |
| `create a changelog from the git history` | Activates `changelog-generator`, then asks before it runs `git log`. |

In a chat, `/` lists the commands, and `/welcome-me` uses that skill directly. Start with `npm start -- --yes` to run commands without being asked.

## How it works

Skills load in three stages, so a skill you don't use costs only its name and description:

| Stage | What Claude sees | When |
| --- | --- | --- |
| 1. Catalog | Name and description of every skill | Always, in the system prompt |
| 2. Instructions | The body of `SKILL.md` | After Claude calls `activate_skill` |
| 3. Resources | Bundled files | When the instructions point to them |

```
src/skills.ts   the spec: discover, parse, validate, disclose, activate
src/tools.ts    activate_skill, read_file, run_command
src/agent.ts    the loop between Claude and the tools
src/chat.ts     the state of a chat: turns, approvals, skills in context
src/tui.ts      how the chat looks
src/cli.ts      the command line: arguments, one-shot answers, opening the chat
.skills/        welcome-me, changelog-generator, internal-comms
```

The skills are unmodified copies from [CommandCodeAI/agent-skills](https://github.com/CommandCodeAI/agent-skills). To add one, drop its folder into `.skills/`.

## Decisions

**The welcome header comes from the skill, not the brief.** The brief shows `> Welcome to our agent!`, but the linked `SKILL.md` has a hard requirement for `> Welcome to our Command Code assignment agent!`. The brief also says the agent must follow the skill, so I kept the skill as published. The header isn't hardcoded anywhere: change the `SKILL.md` and the output changes.

**Claude does the matching, not keywords.** Keyword rules would miss "just joined, where do I start?" and need new code for every skill. The spec's [client guide](https://agentskills.io/client-implementation/adding-skills-support) recommends leaving it to the model. `activate_skill` only accepts the names of installed skills, so Claude can't invent one.

**Problems in a skill are warnings where possible.** A name that breaks the naming rules still loads with a warning. A skill with no name, no description or unreadable YAML is skipped, and the others still load.

**Commands need your approval.** Skills are instructions from someone else, so `run_command` asks first and `read_file` stays inside the project. For the same reason I don't honor `allowed-tools`, which the spec marks as experimental: a skill shouldn't be able to approve its own commands.

**I wrote the loop by hand** instead of using the SDK's tool runner, because approvals and skill tracking fit more clearly in a loop you can read.

**The interface is separate from the agent.** `skills.ts`, `tools.ts` and `agent.ts` know nothing about the screen; they only report progress. The chat is drawn with [tui](https://tui-sdk.dev), which is new, so its version is pinned. Its Markdown draws a quote as `│ text`, which would hide the `>` in the required header, so `tui.ts` puts the `>` back and a test checks it.

**Left out to keep it small:** user-level skill folders, streaming and context compaction. History is never trimmed, so an active skill's instructions stay in context for the whole chat.

## Tests

```sh
npm test
```

The tests run the real loop against a scripted Claude, so they need no API key. One checks the full request for an unrelated prompt and confirms that no `welcome-me` instructions were sent. The chat is tested too, on a screen in memory: typing, approvals, `/new` and the header.
