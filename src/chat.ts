/** The state of a chat and what can happen to it. How it looks is in tui.ts. */
import { dirname, resolve, sep } from "node:path";
import type { Agent, AgentOptions, Progress } from "./agent.ts";
import type { Skill } from "./skills.ts";

export interface Step {
  type: "skill" | "read" | "run";
  /** The skill's name, the file's path or the command. */
  label: string;
  denied?: boolean;
}

export interface Turn {
  prompt: string;
  steps: Step[];
  reply?: string;
  /** Skills in context when the reply came. */
  skills?: string[];
  error?: string;
}

export interface Approval {
  command: string;
  answer: (allowed: boolean) => void;
}

export interface ChatOptions {
  root: string;
  skills: Map<string, Skill>;
  createAgent: (hooks: Required<Pick<AgentOptions, "approve" | "onProgress">>) => Agent;
  describeError: (error: unknown) => string;
  /** Run commands without asking. */
  autoApprove?: boolean;
}

export class Chat {
  turns: Turn[] = [];
  /** Tokens Claude read in its last request. */
  contextTokens = 0;
  approval: Approval | null = null;
  busy = false;
  /** Called after every change, so the screen can be drawn again. */
  onChange = () => {};

  readonly options: ChatOptions;
  private agent: Agent;

  constructor(options: ChatOptions) {
    this.options = options;
    this.agent = this.createAgent();
  }

  async send(prompt: string): Promise<void> {
    if (this.busy) return;
    const turn: Turn = { prompt, steps: [] };
    const tokensBefore = this.contextTokens;
    this.turns.push(turn);
    this.busy = true;
    this.onChange();
    try {
      turn.reply = await this.agent.send(prompt);
      turn.skills = [...this.agent.activeSkills];
    } catch (error) {
      // The agent drops a failed turn from its history, so its tokens don't count either.
      turn.error = this.options.describeError(error);
      this.contextTokens = tokensBefore;
    }
    this.busy = false;
    this.onChange();
  }

  /** Starts a new conversation, with no skill in context. */
  reset() {
    if (this.busy) return;
    this.turns = [];
    this.contextTokens = 0;
    this.agent = this.createAgent();
    this.onChange();
  }

  /** Skills whose instructions Claude has, including one activated in the turn that is running. */
  skillsInContext(): Set<string> {
    const running = this.busy ? this.turns.at(-1)!.steps : [];
    const activated = running.filter((step) => step.type === "skill").map((step) => step.label);
    return new Set([...this.agent.activeSkills, ...activated]);
  }

  /** The bundled files of a skill that Claude has read, relative to the skill's folder. */
  resourcesRead(skill: Skill): string[] {
    const folder = dirname(skill.location) + sep;
    const files = this.turns
      .filter((turn) => !turn.error)
      .flatMap((turn) => turn.steps)
      .filter((step) => step.type === "read")
      .map((step) => resolve(this.options.root, step.label))
      .filter((file) => file.startsWith(folder) && file !== skill.location);
    return [...new Set(files)].map((file) => file.slice(folder.length));
  }

  private createAgent(): Agent {
    return this.options.createAgent({
      approve: (command) => this.approve(command),
      onProgress: (progress) => this.record(progress),
    });
  }

  private record(progress: Progress) {
    if (progress.type === "context") this.contextTokens = progress.tokens;
    else {
      const label = progress.type === "skill" ? progress.name : progress.path;
      this.turns.at(-1)!.steps.push({ type: progress.type, label });
    }
    this.onChange();
  }

  private async approve(command: string): Promise<boolean> {
    const step: Step = { type: "run", label: command };
    this.turns.at(-1)!.steps.push(step);
    let allowed = true;
    if (!this.options.autoApprove) {
      allowed = await new Promise<boolean>((answer) => {
        this.approval = { command, answer };
        this.onChange();
      });
      this.approval = null;
    }
    step.denied = !allowed;
    this.onChange();
    return allowed;
  }
}
