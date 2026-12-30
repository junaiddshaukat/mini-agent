/** Drives the real chat on a screen in memory, with a scripted agent behind it. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createTestApp } from "tui";
import type { Agent, AgentOptions } from "../src/agent.ts";
import { Chat } from "../src/chat.ts";
import { discoverSkills } from "../src/skills.ts";
import { createChatApp } from "../src/tui.ts";

const root = join(import.meta.dirname, "..");
const { skills } = discoverSkills(join(root, ".skills"));
const HEADER = "> Welcome to our Command Code assignment agent!";

type Hooks = Required<Pick<AgentOptions, "approve" | "onProgress">>;
type Script = (hooks: Hooks, activeSkills: Set<string>, prompt: string) => Promise<string>;

function openChat(script: Script, size = { columns: 110, rows: 34 }) {
  const createAgent = (hooks: Hooks) => {
    const activeSkills = new Set<string>();
    return { activeSkills, send: (prompt: string) => script(hooks, activeSkills, prompt) } as unknown as Agent;
  };
  const chat = new Chat({ root, skills, createAgent, describeError: (error) => (error as Error).message });
  const app = createTestApp({ ...size, ...createChatApp(chat, "test-model", () => {}) });
  chat.onChange = () => app.frame.redraw();
  /** Lets the agent finish its work, then moves the clock past every animation. */
  const settle = async () => {
    await nextTurn();
    for (let i = 0; i < 3; i++) app.advance(1000);
  };
  const ask = async (prompt: string) => {
    app.type(prompt);
    app.press("enter");
    await settle();
  };
  return { app, ask, settle, screen: () => app.screen().join("\n") };
}

const welcome: Script = async ({ onProgress }, activeSkills) => {
  onProgress({ type: "context", tokens: 2100 });
  onProgress({ type: "skill", name: "welcome-me" });
  activeSkills.add("welcome-me");
  return `${HEADER}\n\nHere is **what to do** first.`;
};

test("the required header keeps its '>' on screen, and the skill shows as loaded", async () => {
  const { ask, screen } = openChat(welcome);
  assert.doesNotMatch(screen(), /instructions in context/);
  await ask("I'm new here");
  assert.ok(screen().includes(HEADER));
  assert.match(screen(), /Here is what to do first/); // the rest is drawn as Markdown
  assert.match(screen(), /● welcome-me/);
  assert.match(screen(), /skills in context: welcome-me/);
  assert.match(screen(), /2,100 tokens/);
});

test("an unrelated prompt shows no skill in context, on a wide or narrow terminal", async () => {
  for (const columns of [110, 60]) {
    const { ask, screen } = openChat(async () => "I can't check that.", { columns, rows: 30 });
    await ask("what's the weather?");
    assert.match(screen(), /skills in context: none/);
    assert.doesNotMatch(screen(), /●/);
  }
});

test("a long answer rests at its first line, and the arrow keys scroll it", async () => {
  const long = `${HEADER}\n\n${Array.from({ length: 60 }, (_, i) => `- item ${i}`).join("\n")}`;
  const { app, ask, screen } = openChat(async () => long);
  await ask("first");
  await ask("second");
  assert.ok(screen().includes(HEADER));
  assert.match(screen(), /↓ \d+ more lines/);
  for (let i = 0; i < 10; i++) app.press("pagedown");
  assert.match(screen(), /item 59/);
  assert.doesNotMatch(screen(), /more lines/);
  for (let i = 0; i < 20; i++) app.press("pageup");
  assert.match(screen(), /› first/);
});

test("/new starts again with no skill in context", async () => {
  const { ask, screen } = openChat(welcome);
  await ask("I'm new here");
  await ask("/new");
  assert.doesNotMatch(screen(), /● welcome-me|I'm new here/);
  assert.match(screen(), /Try asking/);
});

test("a command runs only after y, and a key pressed as the box appears doesn't count", async () => {
  const answers: boolean[] = [];
  const { app, ask, settle, screen } = openChat(async ({ approve }) => {
    answers.push(await approve("git log --oneline"));
    return "done";
  });
  app.type("go");
  app.press("enter");
  await nextTurn();
  app.advance(16);
  assert.match(screen(), /Run this command\?/);
  app.press("y"); // too early
  await settle();
  assert.deepEqual(answers, []);
  app.input("yes please"); // pasted or typed ahead
  await settle();
  assert.deepEqual(answers, []);
  app.press("y");
  await settle();
  assert.deepEqual(answers, [true]);

  await ask("again");
  app.press("n");
  await settle();
  assert.deepEqual(answers, [true, false]);
  assert.match(screen(), /✗ not run: \$ git log --oneline/);
});

test("Tab fills in an example prompt or completes a command", async () => {
  const { app, screen } = openChat(welcome);
  app.press("tab");
  assert.match(screen(), /│ › new to this project what should i do/);
  const other = openChat(welcome);
  other.app.type("/wel");
  assert.match(other.screen(), /\/welcome-me/);
  other.app.press("tab");
  assert.match(other.screen(), /│ › \/welcome-me/);
});

test("a failed turn shows the error and drops the skill it had loaded", async () => {
  const { ask, screen } = openChat(async ({ onProgress }) => {
    onProgress({ type: "skill", name: "welcome-me" });
    throw new Error("network down");
  });
  await ask("I'm new");
  assert.match(screen(), /✗ network down/);
  assert.doesNotMatch(screen(), /● welcome-me/);
});
