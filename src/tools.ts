/** The tools Claude can call. Skills only add instructions; these do the work. */
import { exec, type ExecException } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { basename, isAbsolute, relative, resolve } from "node:path";
import { promisify } from "node:util";
import type Anthropic from "@anthropic-ai/sdk";

const run = promisify(exec);
const MAX_OUTPUT_CHARS = 30_000;
const COMMAND_TIMEOUT_MS = 120_000;

export type Approve = (command: string) => Promise<boolean>;

export const readFileTool: Anthropic.Tool = {
  name: "read_file",
  description:
    "Read a text file in the project. Relative paths start at the project root.",
  input_schema: {
    type: "object",
    properties: { path: { type: "string", description: "Path of the file to read" } },
    required: ["path"],
  },
};

export const runCommandTool: Anthropic.Tool = {
  name: "run_command",
  description:
    "Run a shell command in the project root and return its output. Use it for git, running scripts, and listing or editing files. The user approves each command first.",
  input_schema: {
    type: "object",
    properties: { command: { type: "string", description: "Shell command to run" } },
    required: ["command"],
  },
};

/** `name` is an enum of installed skills, so Claude can't ask for one that doesn't exist. */
export function activateSkillTool(skillNames: string[]): Anthropic.Tool {
  return {
    name: "activate_skill",
    description: "Load the full instructions of an available skill.",
    input_schema: {
      type: "object",
      properties: { name: { type: "string", enum: skillNames, description: "Skill to load" } },
      required: ["name"],
    },
  };
}

export function readProjectFile(root: string, path: string): string {
  // Resolve symlinks first, so a link can't lead out of the project.
  const realRoot = realpathSync(root);
  const file = realpathSync(resolve(realRoot, path));
  const fromRoot = relative(realRoot, file);
  if (fromRoot.startsWith("..") || isAbsolute(fromRoot)) {
    throw new Error(`${path} is outside the project`);
  }
  if (basename(file) === ".env") throw new Error(".env holds secrets and can't be read");
  return truncate(readFileSync(file, "utf8"));
}

export async function runCommand(root: string, command: string, approve: Approve): Promise<string> {
  if (!(await approve(command))) throw new Error("The user did not approve this command.");
  try {
    const { stdout, stderr } = await run(command, {
      cwd: root,
      timeout: COMMAND_TIMEOUT_MS,
      maxBuffer: 10 * 1024 * 1024,
    });
    return truncate(stdout + stderr) || "(no output)";
  } catch (error) {
    // A failing command often explains itself on stdout (test runners do), so return both streams.
    const { code, killed, stdout = "", stderr = "" } = error as ExecException;
    const reason = killed ? "was stopped (time or output limit)" : `failed with exit code ${code}`;
    throw new Error(`Command ${reason}\n${truncate(stdout + stderr)}`.trim());
  }
}

function truncate(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n[truncated: ${text.length - MAX_OUTPUT_CHARS} more characters]`;
}
