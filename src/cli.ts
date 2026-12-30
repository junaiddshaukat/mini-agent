#!/usr/bin/env node
/**
 * The command line. With a prompt it answers once: the answer goes to stdout, progress to stderr.
 * Without one it opens the chat in tui.ts.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { text } from "node:stream/consumers";
import { parseArgs, styleText } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { Agent, type AgentOptions, MODEL } from "./agent.ts";
import { Chat } from "./chat.ts";
import { discoverSkills } from "./skills.ts";
import { runChat } from "./tui.ts";

const HELP = `Usage:
  npm start                     start a chat
  npm start -- "your prompt"    ask once and exit

Options:
  -y, --yes     run shell commands without asking
  -h, --help    show this help

In a chat:
  /<skill> [text]   use a skill directly
  /new              start again with no skill in context
  /exit             quit`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { yes: { type: "boolean", short: "y" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) return console.log(HELP);

  const root = process.cwd();
  if (existsSync(join(root, ".env"))) process.loadEnvFile(join(root, ".env"));

  const registry = discoverSkills(join(root, ".skills"));
  for (const warning of registry.warnings) log("yellow", `! ${warning}`);

  // A prompt can also be piped in: echo "your prompt" | npm start
  const prompt = (positionals.join(" ") || (process.stdin.isTTY ? "" : await text(process.stdin))).trim();
  const createAgent = (hooks: Pick<AgentOptions, "approve" | "onProgress">) =>
    new Agent({ client: new Anthropic(), root, skills: registry.skills, ...hooks });

  if (prompt) return answerOnce(createAgent, prompt, values.yes);
  if (!process.stdin.isTTY || !process.stdout.isTTY) return console.log(HELP);

  await runChat(new Chat({ root, skills: registry.skills, createAgent, describeError, autoApprove: values.yes }), MODEL);
  process.exit(); // don't wait for a request that is still running
}

async function answerOnce(createAgent: (hooks: Pick<AgentOptions, "approve" | "onProgress">) => Agent, prompt: string, autoApprove = false) {
  const agent = createAgent({
    approve: (command) => approveInTerminal(command, autoApprove),
    onProgress: (progress) => {
      if (progress.type === "skill") log("cyan", `● skill activated: ${progress.name}`);
      if (progress.type === "read") log("cyan", `● read ${progress.path}`);
    },
  });
  try {
    console.log(await agent.send(prompt));
    log("dim", `\nskills in context: ${[...agent.activeSkills].join(", ") || "none"}`);
  } catch (error) {
    log("red", describeError(error));
    process.exitCode = 1;
  }
}

async function approveInTerminal(command: string, autoApprove: boolean): Promise<boolean> {
  log("cyan", `● run ${command}`);
  if (autoApprove) return true;
  if (!process.stdin.isTTY) {
    log("yellow", "  not run: there is no terminal to approve it in (use --yes)");
    return false;
  }
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  terminal.on("SIGINT", () => process.exit(130));
  const reply = await terminal.question("  Allow? [y/N] ");
  terminal.close();
  return /^y(es)?$/i.test(reply.trim());
}

function describeError(error: unknown): string {
  if (error instanceof Anthropic.AuthenticationError) return "The API key was rejected. Check ANTHROPIC_API_KEY.";
  if (error instanceof Anthropic.RateLimitError) return "Rate limited. Wait a moment and try again.";
  if (error instanceof Anthropic.APIConnectionError) return "Could not reach the Claude API. Check your connection.";
  if (error instanceof Anthropic.APIError) return `Claude API error: ${error.message}`;
  if (error instanceof Anthropic.AnthropicError) return "No API key found. Copy .env.example to .env and add your key.";
  return error instanceof Error ? error.message : String(error);
}

function log(style: Parameters<typeof styleText>[0], message: string) {
  console.error(styleText(style, message, { stream: process.stderr }));
}

await main();
