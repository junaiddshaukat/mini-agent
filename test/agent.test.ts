/** Runs the real agent loop against a scripted Claude, so no API key is needed. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { Agent, MODEL, type AgentOptions } from "../src/agent.ts";
import { discoverSkills } from "../src/skills.ts";

const root = join(import.meta.dirname, "..");
const { skills } = discoverSkills(join(root, ".skills"));
const WELCOME_BODY = "HARD REQUIREMENTS";

type Reply = { stop_reason: string; content: unknown[] };
const says = (text: string): Reply => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });
const calls = (...tools: [name: string, input: unknown][]): Reply => ({
  stop_reason: "tool_use",
  content: tools.map(([name, input], i) => ({ type: "tool_use", id: `call_${i}`, name, input })),
});

/** An agent whose Claude plays back `replies`. `requests` records what was sent. */
function scriptedAgent(replies: Reply[], options: Partial<AgentOptions> = {}) {
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const create = async (params: Anthropic.MessageCreateParamsNonStreaming) => {
    requests.push(structuredClone(params));
    const reply = replies.shift();
    if (!reply) throw new Error("network down");
    return { ...reply, usage: { input_tokens: 100 } };
  };
  const client = { messages: { create } } as unknown as AgentOptions["client"];
  return { requests, agent: new Agent({ client, root, skills, approve: async () => true, ...options }) };
}

const toolResults = (request?: Anthropic.MessageCreateParams) =>
  request!.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[];

test("an unrelated prompt never puts welcome-me instructions in context", async () => {
  const { agent, requests } = scriptedAgent([says("I can't check the weather.")]);
  await agent.send("what's the weather?");

  const sent = JSON.stringify(requests);
  assert.match(sent, /<name>welcome-me<\/name>/); // the catalog is there
  assert.ok(!sent.includes(WELCOME_BODY)); // the instructions are not
  assert.equal(agent.activeSkills.size, 0);
});

test("welcome-me instructions are loaded only once Claude activates the skill", async () => {
  const { agent, requests } = scriptedAgent([calls(["activate_skill", { name: "welcome-me" }]), says("> Welcome!")]);
  assert.equal(await agent.send("new to this project what should i do"), "> Welcome!");

  assert.ok(!JSON.stringify(requests[0]).includes(WELCOME_BODY));
  assert.match(String(toolResults(requests[1])[0]!.content), /Welcome to our Command Code assignment agent!/);
  assert.deepEqual([...agent.activeSkills], ["welcome-me"]);
});

test("uses Claude Sonnet and limits activate_skill to installed skills", async () => {
  const { agent, requests } = scriptedAgent([says("hi")]);
  await agent.send("hi");
  assert.equal(requests[0]!.model, MODEL);
  assert.match(MODEL, /sonnet/);
  assert.match(JSON.stringify(requests[0]!.tools), /"enum":\["changelog-generator","internal-comms","welcome-me"\]/);
});

test("with no skills installed, Claude isn't told about skills", async () => {
  const { agent, requests } = scriptedAgent([says("hi")], { skills: new Map() });
  await agent.send("hi");
  assert.doesNotMatch(JSON.stringify(requests), /skill/i);
});

test("a skill is loaded once per conversation, and /name activates it directly", async () => {
  const { agent, requests } = scriptedAgent([says("a"), calls(["activate_skill", { name: "welcome-me" }]), says("b")]);
  await agent.send("/welcome-me I'm new");
  await agent.send("welcome me again");
  assert.equal(JSON.stringify(requests.at(-1)).split(WELCOME_BODY).length - 1, 1);
  assert.match(String(toolResults(requests.at(-1))[0]!.content), /already loaded/);
});

test("Claude can read a skill's bundled file, but nothing outside the project", async () => {
  const { agent, requests } = scriptedAgent([
    calls(
      ["read_file", { path: join(root, ".skills/internal-comms/examples/3p-updates.md") }],
      ["read_file", { path: "../../../../../../../etc/hosts" }],
      ["read_file", {}],
    ),
    says("done"),
  ]);
  await agent.send("write a 3P update");
  const results = toolResults(requests[1]);
  assert.deepEqual(results.map((result) => result.is_error ?? false), [false, true, true]);
  assert.match(String(results[0]!.content), /Progress/);
  assert.match(String(results[1]!.content), /outside the project/);
});

test("commands run only when approved, and failures return their output", async () => {
  const asked: string[] = [];
  const approve = async (command: string) => (asked.push(command), !command.includes("denied"));
  const { agent, requests } = scriptedAgent(
    [
      calls(
        ["run_command", { command: "echo ok" }],
        ["run_command", { command: "echo denied" }],
        ["run_command", { command: "echo why && exit 3" }],
      ),
      says("done"),
    ],
    { approve },
  );
  await agent.send("go");
  const [ok, denied, failed] = toolResults(requests[1]);
  assert.equal(asked.length, 3);
  assert.equal(ok!.content, "ok\n");
  assert.match(String(denied!.content), /did not approve/);
  assert.equal(failed!.content, "Command failed with exit code 3\nwhy");
  assert.equal(failed!.is_error, true);
});

test("a failed turn leaves the conversation as it was", async () => {
  const replies = [calls(["activate_skill", { name: "welcome-me" }])];
  const { agent, requests } = scriptedAgent(replies);
  await assert.rejects(agent.send("I'm new"), /network down/);
  assert.equal(agent.activeSkills.size, 0);

  replies.push({ stop_reason: "max_tokens", content: [] });
  await assert.rejects(agent.send("again"), /stopped early \(max_tokens\)/);

  replies.push(says("fine"));
  await agent.send("hello");
  assert.equal(requests.at(-1)!.messages.length, 1);
});
