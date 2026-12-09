// The app's orchestration commands that need the Host's agents (universal agents Task 18). The app runs its own commands
// in main, whose copy of the command layer has no agents (`OrchServerDeps.agents` is the Host's alone), so these
// answered 409 from the app while the same commands through the Host work: who may review a Task of a Run (the New Task
// form's reviewer picker), and a Task made with its own reviewer, whose eligibility task-create asks the agents. Main
// sends them to the Host as it sends GitHub's (hostGitHub.ts). A Task made without a reviewer stays here, as it always
// did. Node-free.
export function needsHostAgents(cmd: string, args: Record<string, unknown>): boolean {
  switch (cmd) {
    case 'agents-eligible':
      return true
    case 'task-create':
      return args.reviewer !== undefined
    default:
      return false
  }
}
