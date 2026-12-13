// The app's orchestration commands that need the Host's agents and model profiles (model profiles design 3.7, fix round 1).
// The app runs its own commands in main, whose copy of the command layer has neither (`OrchServerDeps.agents` and
// `OrchServerDeps.modelProfiles` are the Host's alone): a profile picked in the New Task or New Job form was always 404
// there, and a Task for an external agent in a Job with a default profile could not tell whether the agent is OpenCode,
// so it would have been made without the profile. Main sends them to the Host, as it sends the agents' (hostAgents.ts)
// and an agent coordinator's (hostAgentCoordinator.ts). An account Task and a Job without a profile stay here, as they
// always did. Node-free.
export function needsHostModelProfiles(cmd: string, args: Record<string, unknown>): boolean {
  switch (cmd) {
    // A Task for an external agent (it may inherit its Job's profile, which asks whether the agent is OpenCode), or one
    // that names a profile for itself or its reviewer. tasks-add is the public name of task-create.
    case 'task-create':
    case 'tasks-add':
      return args.externalAgent !== undefined || args.modelProfile !== undefined || args.reviewerModelProfile !== undefined
    // A Job that names a default profile. jobs-create forwards to run-create.
    case 'run-create':
    case 'jobs-create':
      return args.modelProfile !== undefined
    default:
      return false
  }
}
