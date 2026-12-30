import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { buildCatalog, discoverSkills, loadSkillContent, parseSkillFile, validateMetadata } from "../src/skills.ts";

/** Writes files into a new skills directory, e.g. { "pdf/SKILL.md": "..." } */
function skillsDir(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "mini-agent-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const skillFile = (name: string, description = "Does a thing.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n# Body of ${name}\n`;

test("finds the three bundled skills with no warnings", () => {
  const { skills, warnings } = discoverSkills(join(import.meta.dirname, "../.skills"));
  assert.deepEqual([...skills.keys()], ["changelog-generator", "internal-comms", "welcome-me"]);
  assert.deepEqual(warnings, []);
});

test("ignores files and folders without a SKILL.md, and a missing skills directory", () => {
  const dir = skillsDir({ "README.md": "hi", "notes/todo.md": "hi", "pdf/SKILL.md": skillFile("pdf") });
  assert.deepEqual([...discoverSkills(dir).skills.keys()], ["pdf"]);
  assert.equal(discoverSkills(join(dir, "nope")).skills.size, 0);
});

test("skips a broken skill, reports it, and still loads the others", () => {
  const dir = skillsDir({
    "good/SKILL.md": skillFile("good"),
    "no-description/SKILL.md": "---\nname: no-description\n---\nbody",
    "no-frontmatter/SKILL.md": "# Just markdown",
    "zz-copy/SKILL.md": skillFile("good"),
  });
  const { skills, warnings } = discoverSkills(dir);
  assert.deepEqual([...skills.keys()], ["good"]);
  assert.match(warnings.join("\n"), /no-description: skipped, description is required/);
  assert.match(warnings.join("\n"), /no-frontmatter: skipped/);
  assert.match(warnings.join("\n"), /zz-copy: skipped, duplicate name "good"/);
});

test("parses frontmatter and body, including Windows line endings and --- in the body", () => {
  const { metadata, body } = parseSkillFile("---\r\nname: pdf\r\ndescription: PDFs\r\n---\r\n\r\nOne\r\n---\r\nTwo\r\n");
  assert.equal(metadata.name, "pdf");
  assert.equal(body, "One\r\n---\r\nTwo");
});

test("recovers from an unquoted colon in the description", () => {
  const { metadata } = parseSkillFile("---\nname: pdf\ndescription: Use this when: the user has a PDF\n---\nbody");
  assert.equal(metadata.description, "Use this when: the user has a PDF");
});

test("checks names against the spec", () => {
  const warningsFor = (name: string) => validateMetadata({ name, description: "x" }, name).warnings;
  for (const valid of ["pdf", "pdf-processing", "a1-b2", "x".repeat(64)]) assert.deepEqual(warningsFor(valid), [], valid);
  for (const invalid of ["PDF", "-pdf", "pdf-", "pdf--x", "pdf_x", "x".repeat(65)]) {
    assert.equal(warningsFor(invalid).length, 1, invalid);
  }
  assert.equal(validateMetadata({ name: "pdf", description: "x" }, "other").warnings.length, 1);
});

test("the catalog has names and descriptions, but no instructions", () => {
  const { skills } = discoverSkills(skillsDir({ "pdf/SKILL.md": skillFile("pdf", "Reads <PDF> & more") }));
  const catalog = buildCatalog(skills.values());
  assert.match(catalog, /<name>pdf<\/name>/);
  assert.match(catalog, /Reads &lt;PDF&gt; &amp; more/);
  assert.doesNotMatch(catalog, /Body of pdf/);
});

test("activation returns the body and lists bundled files without reading them", () => {
  const dir = skillsDir({ "pdf/SKILL.md": skillFile("pdf"), "pdf/references/forms.md": "SECRET REFERENCE TEXT" });
  const content = loadSkillContent(discoverSkills(dir).skills.get("pdf")!);
  assert.match(content, /# Body of pdf/);
  assert.match(content, /<file>references\/forms\.md<\/file>/);
  assert.doesNotMatch(content, /SECRET REFERENCE TEXT|description:/);
});
