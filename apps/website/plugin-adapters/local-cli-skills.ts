/** Each CLI owns its directory layout, visible name and stable source ID in loaded skills. */
export interface LocalCliSkillSource {
  readonly id: string;
  readonly name: string;
  readonly homeDirectory: string;
  readonly userSkillsDirectory?: string;
}

export const localCliSkillSources: readonly LocalCliSkillSource[] = [
  { id: "codex", name: "Codex", homeDirectory: ".codex" },
  { id: "claude-code", name: "Claude Code", homeDirectory: ".claude", userSkillsDirectory: "skills" },
];
