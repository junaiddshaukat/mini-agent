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

- **Welcome header:** the brief and the `welcome-me` skill ask for different headers. The brief says to follow the skill, so the agent uses the skill's version.
- **Skill matching:** Claude picks the skill from its description. Keyword rules would miss "just joined, where do I start?"
- **Safety:** commands need your approval, because skills are instructions written by someone else.
- **Left out to keep it small:** streaming, user-level skill folders and context compaction.

## Tests

```sh
npm test
```

The tests run the real loop against a scripted Claude, so they need no API key. One checks the full request for an unrelated prompt and confirms that no `welcome-me` instructions were sent. The chat is tested too, on a screen in memory: typing, approvals, `/new` and the header.
