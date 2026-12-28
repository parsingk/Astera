import path from 'node:path'

/** The skill's folder name: the one Claude and Codex find through their account folders too. */
export const ORCHESTRATION_GUIDE_SKILL = 'astera-orchestration'
/** The stub in `ASTERA_SKILLS` that points an agent at the orchestration guide (the file `main/orchestration/stub.ts` installs for Claude and Codex). */
export const GUIDE_STUB_FILE = 'orchestration-stub.md'

/** The guide's own folder in `agyDir` (guidePathsOf), for an agent that is given a skill and not a workspace folder (Pi). */
export const guideSkillDirOf = (agyDir: string): string => path.join(agyDir, '.agents', 'skills', ORCHESTRATION_GUIDE_SKILL)

/** Where Grok Build and Kimi Code find it: in the folder their account runs on, since they read no skill of a folder that is
 *  only added to a session (measured: Grok 1.0.112 and 2.0.21, Kimi 2.10.1). One on the PC's login is given none. */
export const homeGuideOf = (home: string): string => path.join(home, 'skills', ORCHESTRATION_GUIDE_SKILL, 'SKILL.md')

/** The folders Astera owns under `<profile>/agent-terminals` that carry the guide stub to agy and OpenCode.
 *  agy lists `<agyDir>/.agents/skills/<name>/SKILL.md` once `agyDir` is added with `--add-dir`; OpenCode lists
 *  `<config dir>/skills/<name>/SKILL.md` from Astera's shared config folder. */
export function guidePathsOf(agentTerminalsRoot: string): { agyDir: string; agySkill: string; opencodeSkill: string } {
  const agyDir = path.join(agentTerminalsRoot, 'guide')
  return {
    agyDir,
    agySkill: path.join(guideSkillDirOf(agyDir), 'SKILL.md'),
    opencodeSkill: path.join(agentTerminalsRoot, 'opencode', 'skills', ORCHESTRATION_GUIDE_SKILL, 'SKILL.md')
  }
}
