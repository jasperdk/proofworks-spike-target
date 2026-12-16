// @ts-check
// The skill file of the harnesses that read project skills from `.agents/skills/` (see
// harness-choice: adapters that write the same path must write the same bytes). A file,
// not a folder, so the CLI does not load it as an adapter; it names no harness.

/**
 * A project skill under `.agents/skills/<name>/SKILL.md`: `name` and `description`
 * frontmatter on line 1, then the mark that says who wrote the file, then the body.
 * @param {{ name: string, description: string, body: string }} skill @param {string} mark
 */
export function agentsSkill(skill, mark) {
  return {
    path: `.agents/skills/${skill.name}/SKILL.md`,
    // A JSON string is a quoted YAML string, whatever the text holds.
    text: `---\nname: ${skill.name}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n<!-- ${mark} -->\n\n${skill.body}`,
  };
}
