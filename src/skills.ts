/**
 * The Agent Skills specification: discover, parse, validate, disclose, activate.
 * https://agentskills.io/specification
 *
 * Skills load in three stages, so unused skills cost almost no context:
 *   1. Catalog       name + description of every skill, always in the system prompt
 *   2. Instructions  the SKILL.md body, only after a skill is activated
 *   3. Resources     bundled files, only when the instructions ask for them
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { parse as parseYaml } from "yaml";

const MAX_LISTED_RESOURCES = 50;

/** What we keep per skill. The body is left out on purpose: it is read on activation. */
export interface Skill {
  name: string;
  description: string;
  compatibility?: string;
  /** Absolute path to SKILL.md */
  location: string;
}

export interface SkillRegistry {
  skills: Map<string, Skill>;
  warnings: string[];
}

/** Finds every `<skillsDir>/<name>/SKILL.md` and reads its metadata. */
export function discoverSkills(skillsDir: string): SkillRegistry {
  const registry: SkillRegistry = { skills: new Map(), warnings: [] };
  if (!existsSync(skillsDir)) return registry;

  for (const entry of readdirSync(skillsDir).sort()) {
    const location = join(skillsDir, entry, "SKILL.md");
    if (!existsSync(location)) continue;

    try {
      const { metadata } = parseSkillFile(readFileSync(location, "utf8"));
      const { errors, warnings } = validateMetadata(metadata, entry);
      registry.warnings.push(...warnings.map((warning) => `${entry}: ${warning}`));
      if (errors.length > 0) throw new Error(errors.join("; "));

      const skill = toSkill(metadata, location);
      if (registry.skills.has(skill.name)) throw new Error(`duplicate name "${skill.name}"`);
      registry.skills.set(skill.name, skill);
    } catch (error) {
      // One broken skill must not take down the others.
      registry.warnings.push(`${entry}: skipped, ${(error as Error).message}`);
    }
  }
  return registry;
}

/** Splits a SKILL.md into its YAML frontmatter and Markdown body. */
export function parseSkillFile(content: string): { metadata: Record<string, unknown>; body: string } {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(content);
  if (!match) throw new Error("SKILL.md must start with YAML frontmatter between --- lines");

  const metadata = parseFrontmatter(match[1]!);
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new Error("frontmatter must be a YAML mapping");
  }
  return { metadata: metadata as Record<string, unknown>, body: (match[2] ?? "").trim() };
}

function parseFrontmatter(yaml: string): unknown {
  try {
    return parseYaml(yaml);
  } catch {
    // Skills written for other agents often have unquoted colons, as in
    // `description: Use when: ...`. Quote those values and try once more.
    return parseYaml(
      yaml.replace(/^([\w-]+):[ \t]+([^"'|>[{\s].*:.*)$/gm, (_, key, value) => `${key}: ${JSON.stringify(value)}`),
    );
  }
}

/**
 * Checks the frontmatter against the spec. As the spec's client guide advises,
 * a skill is only rejected when it can't be used at all; the rest are warnings.
 */
export function validateMetadata(metadata: Record<string, unknown>, directoryName: string) {
  const { name, description, compatibility } = metadata;
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!isNonEmptyString(name)) {
    errors.push("name is required");
  } else {
    if (name.length > 64) warnings.push("name is longer than 64 characters");
    if (!/^[\p{Ll}\p{Lo}\p{N}]+(-[\p{Ll}\p{Lo}\p{N}]+)*$/u.test(name)) {
      warnings.push(`name "${name}" may only use lowercase letters, numbers and single hyphens`);
    }
    if (name !== directoryName) warnings.push(`name "${name}" does not match its directory`);
  }

  if (!isNonEmptyString(description)) {
    errors.push("description is required");
  } else if (description.length > 1024) {
    warnings.push("description is longer than 1024 characters");
  }

  if (compatibility !== undefined && (!isNonEmptyString(compatibility) || compatibility.length > 500)) {
    warnings.push("compatibility must be 1-500 characters");
  }
  return { errors, warnings };
}

/** Stage 1: the only thing the model sees about a skill before it is activated. */
export function buildCatalog(skills: Iterable<Skill>): string {
  const entries = [...skills].map(
    ({ name, description }) =>
      `  <skill>\n    <name>${escapeXml(name)}</name>\n    <description>${escapeXml(description)}</description>\n  </skill>`,
  );
  return `<available_skills>\n${entries.join("\n")}\n</available_skills>`;
}

/** Stage 2: the full instructions, plus the names (not the contents) of bundled files. */
export function loadSkillContent(skill: Skill): string {
  const directory = dirname(skill.location);
  const { body } = parseSkillFile(readFileSync(skill.location, "utf8"));
  const resources = listResources(directory);

  const sections = [body, `Skill directory: ${directory}\nRelative paths in this skill are relative to the skill directory.`];
  if (skill.compatibility) sections.push(`Compatibility: ${skill.compatibility}`);
  if (resources.length > 0) {
    const files = resources.slice(0, MAX_LISTED_RESOURCES).map((file) => `  <file>${escapeXml(file)}</file>`);
    if (resources.length > MAX_LISTED_RESOURCES) files.push("  (more files not listed)");
    sections.push(`<skill_resources>\n${files.join("\n")}\n</skill_resources>`);
  }
  return `<skill_content name="${escapeXml(skill.name)}">\n${sections.join("\n\n")}\n</skill_content>`;
}

function listResources(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== "SKILL.md")
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
    .sort();
}

function toSkill(metadata: Record<string, unknown>, location: string): Skill {
  const { name, description, compatibility } = metadata;
  return {
    name: name as string,
    description: (description as string).trim(),
    ...(isNonEmptyString(compatibility) && { compatibility }),
    location,
  };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
