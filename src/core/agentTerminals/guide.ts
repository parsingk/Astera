import path from 'node:path'

/** The skill's folder name: the one Claude and Codex find through their account folders too. */
export const ORCHESTRATION_GUIDE_SKILL = 'astera-orchestration'
/** The stub in `ASTERA_SKILLS` that points an agent at the orchestration guide (the file `main/orchestration/stub.ts` installs for Claude and Codex). */
export const GUIDE_STUB_FILE = 'orchestration-stub.md'

/** The folders Astera owns under `<profile>/agent-terminals` that carry the guide stub to agy and OpenCode.
 *  agy lists `<agyDir>/.agents/skills/<name>/SKILL.md` once `agyDir` is added with `--add-dir`; OpenCode lists
 *  `<config dir>/skills/<name>/SKILL.md` from Astera's shared config folder. */
export function guidePathsOf(agentTerminalsRoot: string): { agyDir: string; agySkill: string; opencodeSkill: string } {
  const agyDir = path.join(agentTerminalsRoot, 'guide')
  return {
    agyDir,
    agySkill: path.join(agyDir, '.agents', 'skills', ORCHESTRATION_GUIDE_SKILL, 'SKILL.md'),
    opencodeSkill: path.join(agentTerminalsRoot, 'opencode', 'skills', ORCHESTRATION_GUIDE_SKILL, 'SKILL.md')
  }
}
