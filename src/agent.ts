/** The agent loop: send the conversation to Claude, run the tools it asks for, repeat. */
import type Anthropic from "@anthropic-ai/sdk";
import { buildCatalog, loadSkillContent, type Skill } from "./skills.ts";
import { activateSkillTool, readFileTool, readProjectFile, runCommand, runCommandTool, type Approve } from "./tools.ts";

export const MODEL = "claude-sonnet-5-6";
const MAX_TOKENS = 16_000;
const MAX_STEPS = 25;

/** What happens during a turn, for the interface to show. */
export type Progress =
  | { type: "skill"; name: string }
  | { type: "read"; path: string }
  /** How many tokens Claude just read: the size of the context. */
  | { type: "context"; tokens: number };

export interface AgentOptions {
  client: { messages: Pick<Anthropic["messages"], "create"> };
  /** Project root: where files are read and commands run. */
  root: string;
  skills: Map<string, Skill>;
  /** Asked before every shell command. */
  approve: Approve;
  onProgress?: (progress: Progress) => void;
}

export class Agent {
  /** Skills whose instructions are in the conversation. */
  activeSkills = new Set<string>();

  private readonly options: AgentOptions;
  private readonly system: string;
  private readonly tools: Anthropic.Tool[];
  private messages: Anthropic.MessageParam[] = [];

  constructor(options: AgentOptions) {
    this.options = options;
    this.system = buildSystemPrompt(options.root, options.skills);
    this.tools = [readFileTool, runCommandTool];
    // With no skills installed, the model shouldn't hear about skills at all.
    if (options.skills.size > 0) this.tools.unshift(activateSkillTool([...options.skills.keys()]));
  }

  /** Runs one user turn and returns Claude's final answer. */
  async send(prompt: string): Promise<string> {
    // Work on copies and commit at the end, so a failed turn leaves no half-finished history.
    const active = new Set(this.activeSkills);
    const messages = [...this.messages];
    messages.push({ role: "user", content: this.expandSlashCommand(prompt, active) });

    for (let step = 0; step < MAX_STEPS; step++) {
      const response = await this.options.client.messages.create({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        output_config: { effort: "medium" },
        cache_control: { type: "ephemeral" },
        system: this.system,
        tools: this.tools,
        messages,
      });
      messages.push({ role: "assistant", content: response.content });
      this.options.onProgress?.({ type: "context", tokens: contextSize(response.usage) });

      if (response.stop_reason === "tool_use") {
        messages.push({ role: "user", content: await this.runTools(response.content, active) });
        continue;
      }
      if (response.stop_reason !== "end_turn") {
        throw new Error(`Claude stopped early (${response.stop_reason}). Try rephrasing or splitting the request.`);
      }

      this.messages = messages;
      this.activeSkills = active;
      return textOf(response.content);
    }
    throw new Error(`Stopped after ${MAX_STEPS} steps without a final answer.`);
  }

  /** `/skill-name request` activates a skill directly, without waiting for the model to choose it. */
  private expandSlashCommand(prompt: string, active: Set<string>): string {
    const [, name = "", request = ""] = /^\/(\S+)\s*([\s\S]*)$/.exec(prompt) ?? [];
    if (!this.options.skills.has(name)) return prompt;
    return `${this.activateSkill(name, active)}\n\n${request || "Follow this skill now."}`;
  }

  /** Every tool call needs a result, and all results go back in one message. */
  private async runTools(content: Anthropic.ContentBlock[], active: Set<string>) {
    const results: Anthropic.ToolResultBlockParam[] = [];
    // One at a time, so approval prompts never overlap.
    for (const block of content) {
      if (block.type !== "tool_use") continue;
      const result = { type: "tool_result" as const, tool_use_id: block.id };
      try {
        results.push({ ...result, content: await this.runTool(block, active) });
      } catch (error) {
        // Claude sees the error and can correct itself.
        results.push({ ...result, content: (error as Error).message, is_error: true });
      }
    }
    return results;
  }

  private async runTool(call: Anthropic.ToolUseBlock, active: Set<string>): Promise<string> {
    const { root, approve } = this.options;
    switch (call.name) {
      case "activate_skill":
        return this.activateSkill(stringInput(call, "name"), active);
      case "read_file": {
        const path = stringInput(call, "path");
        const content = readProjectFile(root, path);
        this.options.onProgress?.({ type: "read", path });
        return content;
      }
      case "run_command":
        return runCommand(root, stringInput(call, "command"), approve);
      default:
        throw new Error(`Unknown tool: ${call.name}`);
    }
  }

  private activateSkill(name: string, active: Set<string>): string {
    const skill = this.options.skills.get(name);
    if (!skill) throw new Error(`Unknown skill: ${name}`);
    if (active.has(name)) return `The ${name} skill is already loaded. Follow the instructions above.`;

    const content = loadSkillContent(skill);
    active.add(name);
    this.options.onProgress?.({ type: "skill", name });
    return content;
  }
}

export function buildSystemPrompt(root: string, skills: Map<string, Skill>): string {
  const base = `You are mini-agent, a small coding agent that works in the user's terminal.
The project root is ${root}. If a request needs something your tools can't do, say so briefly.`;
  if (skills.size === 0) return base;

  return `${base}

The following skills provide specialized instructions for specific tasks.
When a request matches a skill's description, call activate_skill with its name before you do anything else, then follow its instructions exactly, including any output format it requires.
If no skill matches, answer normally and leave the skills unloaded.

${buildCatalog(skills.values())}`;
}

function stringInput(call: Anthropic.ToolUseBlock, key: string): string {
  const value = (call.input as Record<string, unknown> | null)?.[key];
  if (typeof value !== "string" || value === "") throw new Error(`${call.name} needs a "${key}" string`);
  return value;
}

/** Cached tokens are reported separately, but they are still part of what Claude read. */
function contextSize(usage: Anthropic.Usage): number {
  return usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
}

function textOf(content: Anthropic.ContentBlock[]): string {
  return content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("")
    .trim();
}
