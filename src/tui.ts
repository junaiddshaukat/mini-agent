/** The full-screen chat: draws a Chat and turns keys into actions. */
import {
  type AppOptions,
  createMarkdown,
  createTransition,
  defaultTheme,
  drawBox,
  drawLines,
  easeOut,
  type Frame,
  type Key,
  type Line,
  matchesShortcut,
  type Rect,
  runApp,
  split,
  text,
  Textarea,
  truncate,
  widthOf,
  wrap,
} from "tui";
import type { Approval, Chat, Step, Turn } from "./chat.ts";

type Hex = `#${string}`;
const VIOLET: Hex = "#8b7cf6";
const CYAN: Hex = "#22b8cf";
const GREEN: Hex = "#2fb986";
const AMBER: Hex = "#e0a030";
const RED: Hex = "#e5636a";
const GREY: Hex = "#808080";
const WHITE: Hex = "#ffffff";

const WORDMARK = ["█▀▄▀█ █ █▄ █ █ ▄▄ ▄▀█ █▀▀ █▀▀ █▄ █ ▀█▀", "█ ▀ █ █ █ ▀█ █    █▀█ █▄█ ██▄ █ ▀█  █"];
const SPINNER = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
const EXAMPLES = [
  "new to this project what should i do",
  "what's the weather?",
  "write a 3P update: shipped SSO, next is audit logs",
];

const SIDEBAR_COLUMNS = 32;
const MIN_COLUMNS_WITH_SIDEBAR = 90;
/** Keys pressed as the approval box appears were meant for something else. */
const APPROVAL_DELAY_MS = 400;

export async function runChat(chat: Chat, model: string): Promise<void> {
  const app = runApp(createChatApp(chat, model, () => app.stop()));
  chat.onChange = app.redraw;
  await app.done();
  // The chat used the terminal's alternate screen, so leave a copy in the normal one.
  if (chat.turns.length > 0) console.log(chat.turns.map(plainText).join("\n\n"));
}

/** Separate from runChat so tests can run it without a terminal. */
export function createChatApp(chat: Chat, model: string, quit: () => void): AppOptions {
  let draft = "";
  let example = 0;
  /** Rows scrolled up (or, if negative, down) from where the chat rests by itself. */
  let scroll = 0;
  let markdown: ReturnType<typeof createMarkdown> | undefined;
  const tokens = createTransition(0, { duration: 600 });
  const age = createAges();

  const commands = [
    { name: "/new", description: "start a new chat with no skill in context" },
    { name: "/exit", description: "quit" },
    ...[...chat.options.skills.values()].map(({ name, description }) => ({ name: `/${name}`, description })),
  ];
  const matchingCommands = () => (/^\/\S*$/.test(draft) ? commands.filter(({ name }) => name.startsWith(draft)) : []);

  function submit(value: string) {
    const input = value.trim();
    draft = "";
    scroll = 0;
    if (input === "/exit") quit();
    else if (input === "/new") chat.reset();
    else if (input) void chat.send(input);
  }

  /** Tab completes a command, or fills in the next example prompt. */
  function complete() {
    const [command] = matchingCommands();
    if (command) draft = command.name;
    else if (draft === "" || EXAMPLES.includes(draft)) draft = EXAMPLES[example++ % EXAMPLES.length]!;
  }

  function onKey(key: Key, frame: Frame): boolean {
    const { approval } = chat;
    if (approval && key.alone && age(approval, frame) >= APPROVAL_DELAY_MS) {
      if (key.text.toLowerCase() === "y") approval.answer(true);
      else if (key.text.toLowerCase() === "n" || matchesShortcut(key, "escape")) approval.answer(false);
    }
    if (matchesShortcut(key, "up")) scroll += 1;
    else if (matchesShortcut(key, "down")) scroll -= 1;
    else if (matchesShortcut(key, "pageup")) scroll += 10;
    else if (matchesShortcut(key, "pagedown")) scroll -= 10;
    else if (matchesShortcut(key, "tab") && !chat.busy) complete();
    else return false;
    frame.animate();
    return true;
  }

  function view(frame: Frame) {
    const { columns, rows } = frame.rect;
    const wide = columns >= MIN_COLUMNS_WITH_SIDEBAR;
    const screen: Rect = { x: 2, y: 1, columns: columns - 4, rows: rows - 1 };
    const [main, sidebar] = split(screen, "columns", wide ? [-1, SIDEBAR_COLUMNS] : [-1, 0], wide ? 3 : 0) as [Rect, Rect];
    const inputRows = chat.approval ? Math.min(wrap(chat.approval.command, main.columns - 4).length + 3, rows - 8) : 3;
    const [header, body, input, footer] = split(main, "rows", [2, -1, inputRows, 1]) as [Rect, Rect, Rect, Rect];

    text(frame, header.x, header.y, "mini-agent", { fg: VIOLET, bold: true });
    text(frame, header.x + 12, header.y, model, { fg: GREY });
    tokens.to(chat.contextTokens);

    if (chat.turns.length === 0) drawStartScreen(frame, body);
    else drawTranscript(frame, body);

    if (chat.approval) drawApproval(frame, input, chat.approval);
    else drawInput(frame, input);

    if (wide) drawSkills(frame, sidebar);
    drawFooter(frame, footer, wide);
  }

  function drawStartScreen(frame: Frame, area: Rect) {
    frame.animate();
    const top = area.y + Math.max(0, Math.floor((area.rows - 10) / 2));
    drawWordmark(frame, area.x, top);
    text(frame, area.x, top + 3, "Knows every skill by name. Opens only the one you need.", undefined, area);
    text(frame, area.x, top + 5, "Try asking", { fg: GREY });
    EXAMPLES.forEach((prompt, index) => {
      text(frame, area.x, top + 6 + index, "›", { fg: VIOLET });
      text(frame, area.x + 2, top + 6 + index, prompt, undefined, area);
    });
  }

  function drawTranscript(frame: Frame, area: Rect) {
    const turns = chat.turns.map((turn) => layOutTurn(frame, turn, area.columns));
    const lines = turns.flat();
    const end = Math.max(0, lines.length - area.rows + 1);
    // Follow the work while it runs, then rest at the top of the answer, so a long one is read from its start.
    const rest = chat.busy ? end : Math.min(end, lines.length - turns.at(-1)!.length);
    const top = Math.max(0, Math.min(rest - scroll, end));
    scroll = rest - top;
    drawLines(frame, { ...area, rows: area.rows - 1 }, lines, top);
    if (top < end) text(frame, area.x, area.y + area.rows - 1, `↓ ${end - top} more lines`, { fg: GREY });
  }

  function layOutTurn(frame: Frame, turn: Turn, columns: number): Line[] {
    const running = chat.busy && turn === chat.turns.at(-1);
    const lines = paragraph(frame, turn.prompt, columns, { fg: VIOLET, bold: true }, { bold: true }, "› ");
    lines.push([]);
    for (const step of turn.steps) lines.push(...layOutStep(frame, step, columns));
    if (running) lines.push(thinkingLine(frame, turn));
    if (turn.error) lines.push(...paragraph(frame, turn.error, columns, { fg: RED }, { fg: RED }, "✗ "));
    if (turn.reply !== undefined) {
      if (turn.steps.length > 0) lines.push([]);
      lines.push(...revealed(frame, turn, layOutReply(frame, turn.reply, columns)));
    }
    lines.push([]);
    return lines;
  }

  function layOutStep(frame: Frame, step: Step, columns: number): Line[] {
    if (step.type === "skill") {
      // Flashes as the skill loads, then settles.
      const color = mix(WHITE, GREEN, fade(frame, age(step, frame), 900));
      return [line(frame, ["◆ ", { fg: color }], ["skill loaded ", { fg: color }], [step.label, { fg: color, bold: true }])];
    }
    if (step.type === "read") return [line(frame, ["✓ ", { fg: GREEN }], ["read ", { fg: GREY }], [step.label])];
    // `denied` is unset until the user has answered.
    const [mark, color] = step.denied === undefined ? (["? ", AMBER] as const) : step.denied ? (["✗ ", RED] as const) : (["✓ ", GREEN] as const);
    return paragraph(frame, `${step.denied ? "not run: " : ""}$ ${step.label}`, columns, { fg: color }, { fg: GREY }, mark);
  }

  function thinkingLine(frame: Frame, turn: Turn): Line {
    if (chat.approval) return line(frame, ["Waiting for you", { fg: AMBER }]);
    frame.animate();
    const seconds = Math.floor(age(turn, frame) / 1000);
    const spinner = SPINNER[Math.floor(frame.time / 80) % SPINNER.length]!;
    // A light that crosses the word.
    const light = ((frame.time / 1200) % 1) * 16 - 4;
    const letters = [..."Thinking"].map((letter, index): Piece => {
      const near = Math.max(0, 1 - Math.abs(index - light) / 4);
      return [letter, { fg: mix(GREY, VIOLET, near) }];
    });
    return line(frame, [`${spinner} `, { fg: VIOLET }], ...letters, [seconds > 0 ? `  ${seconds}s` : "", { fg: GREY }]);
  }

  function layOutReply(frame: Frame, reply: string, columns: number): Line[] {
    markdown ??= createMarkdown(frame.styles, { ...defaultTheme, border: { fg: GREY } });
    const quoteStyle = frame.styles.style(defaultTheme.muted);
    const accent = frame.styles.style({ fg: VIOLET, bold: true });
    return markdown.lines(reply, columns).map((row) => {
      // tui draws a quote as "│ text". Skills ask for exact lines such as "> Welcome…", so keep the ">".
      const [bar, ...rest] = row;
      if (bar?.text !== "│ " || bar.style !== quoteStyle) return row;
      return [{ text: "> ", style: accent }, ...rest.map((span) => ({ ...span, style: accent }))];
    });
  }

  /** A new reply appears from the top down. */
  function revealed(frame: Frame, turn: Turn, reply: Line[]): Line[] {
    const footer = line(frame, [`skills in context: ${turn.skills?.join(", ") || "none"}`, { fg: GREY }]);
    const lines = [...reply, [], footer];
    const progress = fade(frame, age(turn.skills!, frame), Math.min(900, lines.length * 50));
    return lines.slice(0, Math.max(1, Math.ceil(progress * lines.length)));
  }

  function drawInput(frame: Frame, area: Rect) {
    const inside = drawBox(frame.cells, area, { style: frame.styles.style({ fg: chat.busy ? GREY : VIOLET }) });
    text(frame, inside.x + 1, inside.y, "›", { fg: chat.busy ? GREY : VIOLET, bold: true });
    if (chat.busy) return;

    const field = { ...inside, x: inside.x + 3, columns: inside.columns - 4 };
    Textarea.Root(
      frame,
      {
        id: "prompt",
        label: "Prompt",
        value: draft,
        placeholder: "Ask something, or / for commands",
        onValueChange: (value) => (draft = value),
        onSubmit: submit,
        onKey: (key) => onKey(key, frame),
      },
      (root) => Textarea.Field(root, field),
    );
    // Tab normally moves the focus. Let the prompt take it first, for completion. This is internal to
    // tui, which is one reason package.json pins its exact version.
    frame.focusables.at(-1)!.acceptsTab = true;
    drawCommandMenu(frame, area);
  }

  function drawCommandMenu(frame: Frame, input: Rect) {
    const matches = matchingCommands();
    if (matches.length === 0) return;
    const area = { x: input.x, y: input.y - matches.length - 2, columns: input.columns, rows: matches.length + 2 };
    const inside = drawBox(frame.cells, area, { style: frame.styles.style({ fg: GREY }) });
    matches.forEach(({ name, description }, index) => {
      const row = { ...inside, y: inside.y + index, rows: 1 };
      text(frame, row.x, row.y, " ".repeat(row.columns));
      text(frame, row.x + 1, row.y, name, { fg: VIOLET, bold: index === 0 });
      text(frame, row.x + 23, row.y, truncate(description, row.columns - 24), { fg: GREY }, row);
    });
  }

  function drawApproval(frame: Frame, area: Rect, approval: Approval) {
    // Fades in, and takes keys once it has.
    const color = mix(GREY, AMBER, fade(frame, age(approval, frame), APPROVAL_DELAY_MS));
    const inside = drawBox(frame.cells, area, { title: "Run this command?", style: frame.styles.style({ fg: color }) });
    const commandRows = wrap(approval.command, inside.columns - 2);
    // If it doesn't fit, say so. The transcript above has all of it.
    const fits = commandRows.length < inside.rows;
    commandRows.slice(0, inside.rows - 1).forEach((row, index) => {
      text(frame, inside.x + 1, inside.y + index, row, { bold: true }, inside);
    });
    const keys = `y run   n don't run${fits ? "" : "   ↑ scroll up to see the whole command"}`;
    text(frame, inside.x + 1, inside.y + inside.rows - 1, keys, { fg: color }, inside);
  }

  /** What Claude has of each skill, following the three stages in skills.ts. */
  function drawSkills(frame: Frame, area: Rect) {
    const inContext = chat.skillsInContext();
    let y = area.y;
    const row = (indent: number, value: string, style: { fg?: Hex; bold?: boolean }) => {
      if (y < area.y + area.rows - 1) text(frame, area.x + indent, y, truncate(value, area.columns - indent), style);
      y++;
    };

    row(0, "CONTEXT", { fg: GREY, bold: true });
    row(0, `${Math.round(tokens.update(frame)).toLocaleString("en-US")} tokens`, { bold: true });
    y++;
    row(0, "SKILLS", { fg: GREY, bold: true });
    for (const skill of chat.options.skills.values()) {
      const active = inContext.has(skill.name);
      row(0, `${active ? "●" : "○"} ${skill.name}`, active ? { fg: GREEN, bold: true } : {});
      row(2, active ? "instructions in context" : "name and description only", { fg: active ? GREEN : GREY });
      for (const file of chat.resourcesRead(skill)) row(2, `└ ${file}`, { fg: CYAN });
      y++;
    }
  }

  function drawFooter(frame: Frame, area: Rect, wide: boolean) {
    const active = [...chat.skillsInContext()].join(", ") || "none";
    const keys = chat.busy ? "↑↓ scroll   ctrl+c quit" : "tab example   / commands   ↑↓ scroll   ctrl+c quit";
    // Without the sidebar, the skills matter more than the keys.
    text(frame, area.x, area.y, truncate(wide ? keys : `skills: ${active}   ${keys}`, area.columns), { fg: GREY });
  }

  return { view, keys: onKey };
}

type Style = { fg?: Hex; bold?: boolean };
type Piece = [text: string, style?: Style];

function line(frame: Frame, ...pieces: Piece[]): Line {
  return pieces.map(([value, style]) => ({ text: value, style: frame.styles.style(style ?? {}) }));
}

/** Wrapped text with a mark before its first row and the same indent after it. */
function paragraph(frame: Frame, value: string, columns: number, markStyle: Style, style: Style, mark: string): Line[] {
  const indent = widthOf(mark);
  return wrap(value, columns - indent).map((row, index) =>
    line(frame, [index === 0 ? mark : " ".repeat(indent), markStyle], [row, style]),
  );
}

/** Two rows of block letters in a gradient, with a light that crosses them every few seconds. */
function drawWordmark(frame: Frame, x: number, y: number) {
  const width = WORDMARK[0]!.length;
  const light = ((frame.time / 2600) % 1) * (width * 2) - 6;
  WORDMARK.forEach((row, index) => {
    [...row].forEach((block, column) => {
      const near = Math.max(0, 1 - Math.abs(column - index - light) / 6);
      const color = mix(mix(VIOLET, CYAN, column / width), WHITE, near * 0.8);
      if (block !== " ") text(frame, x + column, y + index, block, { fg: color });
    });
  });
}

/** Milliseconds since something was first drawn, on the app's own clock. */
function createAges() {
  const firstDrawn = new WeakMap<object, number>();
  return (item: object, frame: Frame) => {
    if (!firstDrawn.has(item)) firstDrawn.set(item, frame.time);
    return frame.time - firstDrawn.get(item)!;
  };
}

/** 0 to 1 over `duration`, drawing new frames until it gets there. */
function fade(frame: Frame, elapsed: number, duration: number): number {
  if (elapsed >= duration) return 1;
  frame.animate();
  return easeOut(elapsed / duration);
}

/** A color between two others, in 16 steps so that an animation makes few styles. */
function mix(from: Hex, to: Hex, amount: number): Hex {
  const share = Math.round(amount * 16) / 16;
  const channels = [1, 3, 5].map((at) => {
    const [start, end] = [from, to].map((color) => Number.parseInt(color.slice(at, at + 2), 16)) as [number, number];
    return Math.round(start + (end - start) * share).toString(16).padStart(2, "0");
  });
  return `#${channels.join("")}`;
}

function plainText({ prompt, steps, reply, error, skills }: Turn): string {
  const actions = steps.map(({ type, label, denied }) => `● ${denied ? "not run" : type} ${label}`);
  return [`› ${prompt}`, ...actions, reply ?? error ?? "(stopped)", `skills in context: ${skills?.join(", ") || "none"}`].join("\n");
}
