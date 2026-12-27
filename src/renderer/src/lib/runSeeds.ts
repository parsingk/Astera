/** The files at a project's root that its run configurations are found from: one that comes, goes or changes has them
 *  read again. The body counts and not only the name: a Spring Boot plugin added to build.gradle makes a bootRun. */
const SEED_FILES: ReadonlySet<string> = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'Cargo.toml',
  'go.mod',
  'build.gradle',
  'build.gradle.kts',
  // Whether the wrapper is there chooses the launcher (gradlew.bat, ./gradlew, or gradle)
  'gradlew',
  'gradlew.bat',
  'pom.xml',
  'mvnw',
  'mvnw.cmd',
  // These two do not seed a config (python/pytest have none — see hasPythonProject), but their presence is what flips
  // RunTypePicker's "detected" grouping. A root-level *.py file flips it too, but that is any of countless names: the
  // picker does not update live for that until the project reopens.
  'pyproject.toml',
  'requirements.txt',
  // Same for 'dockerfile': no seed, but its presence flips the picker's detection (hasDockerfile)
  'Dockerfile'
])

/** `name`: a file of the project's root, by its name. */
export const isSeedFile = (name: string): boolean => SEED_FILES.has(name)

/** Whether what a remote's watch named may have changed them: the root's own listing, or one that is open in a tab. */
export const seedsTouched = (c: { dirs: string[]; files: string[] }): boolean => c.dirs.includes('') || c.files.some(isSeedFile)
