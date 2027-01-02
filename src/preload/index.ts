import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  RendererApi,
  CoreEventChannel,
  CoreEvents,
  DownloadRow,
  HostStatus,
  HostRuntimeInstallState,
  UpdateCampaignInfo,
  UpdateStatus
} from '../core/types'

const invoke =
  (channel: string) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(channel, ...args)
const fire =
  (channel: string) =>
  (...args: unknown[]) =>
    ipcRenderer.send(channel, ...args)

const EVENT_CHANNELS = [
  'kube:watch',
  'kube:log',
  'kube:shell',
  'kube:forward',
  'session:data',
  'session:reset',
  'session:remote-size',
  'session:pty-size',
  'session:remote-exit',
  'session:remote-gone',
  'session:remote-link',
  'session:exit',
  'session:created',
  'session:rolled',
  'session:rollState',
  'session:busy',
  'session:schedState',
  'history:updated',
  'history:scan',
  'accounts:changed',
  'accounts:ghostsChanged',
  'files:changed',
  'files:changedBatch',
  'problems:changed',
  'plugins:changed',
  'plugins:attention',
  'plugins:status-text',
  'plugins:source-job',
  'plugins:panel-open',
  'plugins:panel-update',
  'plugins:open-refused',
  'plugins:ask',
  'plugins:askGone',
  'keys:fromPage',
  'tests:changed',
  'lsp:state',
  'files:opProgress',
  'worktree:createProgress',
  'git:changed',
  'gitPanel:changed',
  'gitPanel:write',
  'cli:install',
  'run:data',
  'run:status',
  'run:focus',
  'run:launchFailed',
  'preview:popup',
  'preview:otherPort',
  'remote:preview',
  'preview:agentTab',
  'preview:agentTabClose',
  'preview:agentBusy',
  'preview:agentPointer',
  'preview:agentEscape',
  'terminal:data',
  'terminal:exit',
  'terminal:created',
  'agentTerminal:created',
  'agentTerminal:state',
  'orch:state',
  'orch:host',
  'host:driver',
  'workspace:event',
  'mcpHttp:state',
  'understanding:changed',
  'sessionTasks:changed',
  'sessionTasks:goalIgnored',
  'github:prs-updated',
  'github:status',
  'usage:accounts-updated',
  'notify:activate',
  'conversation:append',
  'conversation:attention',
  'needs:changed',
  'conversation:pendingPrompt',
  'chat:event'
]

const api = {
  accounts: {
    list: invoke('accounts.list'),
    create: invoke('accounts.create'),
    import: invoke('accounts.import'),
    remove: invoke('accounts.remove'),
    loginStatus: invoke('accounts.loginStatus'),
    detect: invoke('accounts.detect'),
    ghosts: invoke('accounts.ghosts'),
    email: invoke('accounts.email'),
    emailOfDir: invoke('accounts.emailOfDir'),
    logout: invoke('accounts.logout'),
    syncSettings: invoke('accounts.syncSettings')
  },
  sessions: {
    spawn: invoke('sessions.spawn'),
    write: fire('sessions.write'),
    resize: fire('sessions.resize'),
    ack: fire('sessions.ack'),
    kill: invoke('sessions.kill'),
    list: invoke('sessions.list'),
    rename: invoke('sessions.rename'),
    resumeDefaults: invoke('sessions.resumeDefaults')
  },
  history: {
    page: invoke('history.page'),
    projectsPage: invoke('history.projectsPage'),
    preview: invoke('history.preview'),
    continueBrief: invoke('history.continueBrief'),
    refresh: invoke('history.refresh'),
    deleteProjects: invoke('history.deleteProjects')
  },
  projects: {
    getDefaultAccount: invoke('projects.getDefaultAccount'),
    setDefaultAccount: invoke('projects.setDefaultAccount'),
    getDefaultAgent: invoke('projects.getDefaultAgent'),
    setDefaultAgent: invoke('projects.setDefaultAgent'),
    getDefaultModelProfile: invoke('projects.getDefaultModelProfile'),
    setDefaultModelProfile: invoke('projects.setDefaultModelProfile')
  },
  worktrees: {
    list: invoke('worktrees.list'),
    create: invoke('worktrees.create'),
    cancelCreate: invoke('worktrees.cancelCreate'),
    listBranches: invoke('worktrees.listBranches'),
    remove: invoke('worktrees.remove'),
    isGitRepo: invoke('worktrees.isGitRepo'),
    getRoot: invoke('worktrees.getRoot'),
    setRoot: invoke('worktrees.setRoot'),
    pushState: invoke('worktrees.pushState')
  },
  pr: {
    draftFor: invoke('pr.draftFor'),
    create: invoke('pr.create')
  },
  higgsfield: {
    list: invoke('higgsfield.list'),
    add: invoke('higgsfield.add'),
    importCurrent: invoke('higgsfield.importCurrent'),
    login: invoke('higgsfield.login'),
    loginState: invoke('higgsfield.loginState'),
    cancelLogin: invoke('higgsfield.cancelLogin'),
    remove: invoke('higgsfield.remove'),
    setCurrent: invoke('higgsfield.setCurrent'),
    setWorkspace: invoke('higgsfield.setWorkspace')
  },
  kube: {
    recheck: invoke('kube.recheck'),
    classify: invoke('kube.classify'),
    contexts: invoke('kube.contexts'),
    target: invoke('kube.target'),
    setTarget: invoke('kube.setTarget'),
    setOverlay: invoke('kube.setOverlay'),
    useContext: invoke('kube.useContext'),
    preview: invoke('kube.preview'),
    run: invoke('kube.run'),
    cancel: invoke('kube.cancel'),
    reload: invoke('kube.reload'),
    render: invoke('kube.render'),
    status: invoke('kube.status'),
    cluster: {
      namespaces: invoke('kube.cluster.namespaces'),
      crds: invoke('kube.cluster.crds'),
      counts: invoke('kube.cluster.counts'),
      get: invoke('kube.cluster.get'),
      describe: invoke('kube.cluster.describe'),
      events: invoke('kube.cluster.events'),
      pods: invoke('kube.cluster.pods'),
      reveal: invoke('kube.cluster.reveal'),
      list: invoke('kube.cluster.list'),
      watch: invoke('kube.cluster.watch'),
      unwatch: invoke('kube.cluster.unwatch'),
      editBase: invoke('kube.cluster.editBase'),
      dependents: invoke('kube.cluster.dependents'),
      manifestFor: invoke('kube.cluster.manifestFor')
    },
    write: {
      preview: invoke('kube.write.preview'),
      run: invoke('kube.write.run'),
      cancel: invoke('kube.write.cancel')
    },
    logs: {
      start: invoke('kube.logs.start'),
      stop: invoke('kube.logs.stop'),
      save: invoke('kube.logs.save')
    },
    shell: {
      start: invoke('kube.shell.start'),
      write: fire('kube.shell.write'),
      resize: fire('kube.shell.resize'),
      stop: invoke('kube.shell.stop')
    },
    forward: {
      start: invoke('kube.forward.start'),
      stop: invoke('kube.forward.stop'),
      localPort: invoke('kube.forward.localPort')
    }
  },
  github: {
    status: invoke('github.status'),
    recheck: invoke('github.recheck'),
    prs: invoke('github.prs'),
    refresh: invoke('github.refresh'),
    subscribe: fire('github.subscribe'),
    unsubscribe: fire('github.unsubscribe')
  },
  usage: {
    session: invoke('usage.session'),
    // Beside usage.session rather than replacing it — the status bar's question ("how is the session
    // I am looking at") and this one ("which account should the next run go on") are different, and
    // the status-bar path needs no credentials at all (design doc §2/§4).
    accounts: invoke('usage.accounts'),
    subscribe: fire('usage.subscribe'),
    unsubscribe: fire('usage.unsubscribe')
  },
  notify: {
    activeSession: fire('notify.activeSession'),
    remoteWaiting: fire('notify.remoteWaiting')
  },
  localHistory: {
    list: invoke('localHistory.list'),
    restore: invoke('localHistory.restore')
  },
  scheduler: {
    registerAgent: invoke('scheduler.registerAgent'),
    disable: invoke('scheduler.disable'),
    state: invoke('scheduler.state')
  },
  slack: {
    getConfig: invoke('slack.getConfig'),
    setConfig: invoke('slack.setConfig')
  },
  /** `astera` 명령을 사람의 PATH 에서 닿는 자리에 깔아 둔다(공개 CLI 설계 §10). */
  cli: {
    status: invoke('cli.status'),
    install: invoke('cli.install'),
    uninstall: invoke('cli.uninstall'),
    pathRepairedAtStart: invoke('cli.pathRepairedAtStart')
  },
  mcpClients: {
    status: invoke('mcpClients.status'),
    register: invoke('mcpClients.register')
  },
  mcpHttp: {
    status: invoke('mcpHttp.status'),
    token: invoke('mcpHttp.token'),
    tokenHint: invoke('mcpHttp.tokenHint'),
    newToken: invoke('mcpHttp.newToken')
  },
  settings: {
    getKubectlPath: invoke('settings.getKubectlPath'),
    setKubectlPath: invoke('settings.setKubectlPath'),
    getKubeconfigFiles: invoke('settings.getKubeconfigFiles'),
    setKubeconfigFiles: invoke('settings.setKubeconfigFiles'),
    getLang: invoke('settings.getLang'),
    setLang: invoke('settings.setLang'),
    getWorkUnitTrackingEnabled: invoke('settings.getWorkUnitTrackingEnabled'),
    setWorkUnitTrackingEnabled: invoke('settings.setWorkUnitTrackingEnabled'),
    getAgentBrowserEnabled: invoke('settings.getAgentBrowserEnabled'),
    setAgentBrowserEnabled: invoke('settings.setAgentBrowserEnabled'),
    getAgentAppEnabled: invoke('settings.getAgentAppEnabled'),
    setAgentAppEnabled: invoke('settings.setAgentAppEnabled'),
    getGithubPolling: invoke('settings.getGithubPolling'),
    setGithubPolling: invoke('settings.setGithubPolling'),
    getDesktopNotify: invoke('settings.getDesktopNotify'),
    setDesktopNotify: invoke('settings.setDesktopNotify'),
    getWorkspaceFeatures: invoke('settings.getWorkspaceFeatures'),
    setWorkspaceFeatures: invoke('settings.setWorkspaceFeatures'),
    getPluginRail: invoke('settings.getPluginRail'),
    setPluginRail: invoke('settings.setPluginRail'),
    getLanguageServers: invoke('settings.getLanguageServers'),
    setLanguageServers: invoke('settings.setLanguageServers'),
    getGenerator: invoke('settings.getGenerator'),
    setGenerator: invoke('settings.setGenerator'),
    listModels: invoke('settings.listModels'),
    getResumeStrategy: invoke('settings.getResumeStrategy'),
    setResumeStrategy: invoke('settings.setResumeStrategy'),
    getAgentPermissionMode: invoke('settings.getAgentPermissionMode'),
    setAgentPermissionMode: invoke('settings.setAgentPermissionMode'),
    getReviewerSettings: invoke('settings.getReviewerSettings'),
    setReviewerSettings: invoke('settings.setReviewerSettings'),
    testExternalReviewer: invoke('settings.testExternalReviewer'),
    agentStates: invoke('settings.agentStates'),
    saveAgentRegistrations: invoke('settings.saveAgentRegistrations'),
    confirmAgent: invoke('settings.confirmAgent'),
    registerDeclaredAgent: invoke('settings.registerDeclaredAgent'),
    getMcpAccess: invoke('settings.getMcpAccess'),
    setMcpAccess: invoke('settings.setMcpAccess'),
    getMcpSessions: invoke('settings.getMcpSessions'),
    setMcpSessions: invoke('settings.setMcpSessions'),
    getMcpGithubWrite: invoke('settings.getMcpGithubWrite'),
    setMcpGithubWrite: invoke('settings.setMcpGithubWrite'),
    getGithubLifecycle: invoke('settings.getGithubLifecycle'),
    setGithubLifecycle: invoke('settings.setGithubLifecycle'),
    getMcpHttp: invoke('settings.getMcpHttp'),
    setMcpHttp: invoke('settings.setMcpHttp'),
    getJobContinuityEnabled: invoke('settings.getJobContinuityEnabled'),
    setJobContinuityEnabled: invoke('settings.setJobContinuityEnabled'),
    getTerminalFont: invoke('settings.getTerminalFont'),
    setTerminalFont: invoke('settings.setTerminalFont'),
    getTheme: invoke('settings.getTheme'),
    setTheme: invoke('settings.setTheme'),
    getFirstRunAsked: invoke('settings.getFirstRunAsked'),
    markFirstRunAsked: invoke('settings.markFirstRunAsked'),
    getFirstSessionMade: invoke('settings.getFirstSessionMade'),
    markFirstSessionMade: invoke('settings.markFirstSessionMade'),
    takeRecoveryNotice: invoke('settings.takeRecoveryNotice'),
    getDefaultSessionKind: invoke('settings.getDefaultSessionKind'),
    setDefaultSessionKind: invoke('settings.setDefaultSessionKind')
  },
  problems: {
    list: invoke('problems.list')
  },
  tests: {
    list: invoke('tests.list'),
    rerun: invoke('tests.rerun')
  },
  lsp: {
    setOpen: invoke('lsp.setOpen'),
    saved: invoke('lsp.saved'),
    status: invoke('lsp.status'),
    install: invoke('lsp.install'),
    remove: invoke('lsp.remove'),
    restart: invoke('lsp.restart'),
    log: invoke('lsp.log'),
    venvFor: invoke('lsp.venvFor')
  },
  files: {
    list: invoke('files.list'),
    read: invoke('files.read'),
    readDataUrl: invoke('files.readDataUrl'),
    write: invoke('files.write'),
    watch: invoke('files.watch'),
    unwatch: invoke('files.unwatch'),
    watchProject: invoke('files.watchProject'),
    unwatchProject: invoke('files.unwatchProject'),
    create: invoke('files.create'),
    rename: invoke('files.rename'),
    move: invoke('files.move'),
    remove: invoke('files.remove'),
    copy: invoke('files.copy'),
    importExternal: invoke('files.importExternal'),
    pathForFile: (file: File) => webUtils.getPathForFile(file),
    reveal: invoke('files.reveal'),
    countEntries: invoke('files.countEntries'),
    quickOpen: invoke('files.quickOpen'),
    searchText: invoke('files.searchText'),
    resolveLink: invoke('files.resolveLink'),
    openFolder: invoke('files.openFolder'),
    admitMedia: invoke('files.admitMedia'),
    exists: invoke('files.exists')
  },
  media: {
    stat: invoke('media.stat'),
    task: invoke('media.task'),
    openExternal: invoke('media.openExternal'),
    reveal: invoke('media.reveal')
  },
  git: {
    status: invoke('git.status'),
    watch: invoke('git.watch'),
    unwatch: invoke('git.unwatch')
  },
  explorer: {
    folders: invoke('explorer.folders'),
    openFolder: invoke('explorer.openFolder'),
    forgetFolder: invoke('explorer.forgetFolder'),
    useFolder: invoke('explorer.useFolder')
  },
  gitPanel: {
    probe: invoke('gitPanel.probe'),
    repoOf: invoke('gitPanel.repoOf'),
    workTrees: invoke('gitPanel.workTrees'),
    opened: invoke('gitPanel.opened'),
    openRepo: invoke('gitPanel.openRepo'),
    forget: invoke('gitPanel.forget'),
    use: invoke('gitPanel.use'),
    status: invoke('gitPanel.status'),
    log: invoke('gitPanel.log'),
    refs: invoke('gitPanel.refs'),
    detail: invoke('gitPanel.detail'),
    stashDetail: invoke('gitPanel.stashDetail'),
    diff: invoke('gitPanel.diff'),
    watch: invoke('gitPanel.watch'),
    unwatch: invoke('gitPanel.unwatch'),
    stage: invoke('gitPanel.stage'),
    unstage: invoke('gitPanel.unstage'),
    discard: invoke('gitPanel.discard'),
    applyLines: invoke('gitPanel.applyLines'),
    commit: invoke('gitPanel.commit'),
    amendInfo: invoke('gitPanel.amendInfo'),
    fetch: invoke('gitPanel.fetch'),
    cancelFetch: invoke('gitPanel.cancelFetch'),
    pullRebase: invoke('gitPanel.pullRebase'),
    pull: invoke('gitPanel.pull'),
    push: invoke('gitPanel.push'),
    deleteRemoteRef: invoke('gitPanel.deleteRemoteRef'),
    addRemote: invoke('gitPanel.addRemote'),
    renameRemote: invoke('gitPanel.renameRemote'),
    removeRemote: invoke('gitPanel.removeRemote'),
    checkout: invoke('gitPanel.checkout'),
    createBranch: invoke('gitPanel.createBranch'),
    renameBranch: invoke('gitPanel.renameBranch'),
    deleteBranch: invoke('gitPanel.deleteBranch'),
    createTag: invoke('gitPanel.createTag'),
    deleteTag: invoke('gitPanel.deleteTag'),
    operation: invoke('gitPanel.operation'),
    leaving: invoke('gitPanel.leaving'),
    merge: invoke('gitPanel.merge'),
    rebase: invoke('gitPanel.rebase'),
    cherryPick: invoke('gitPanel.cherryPick'),
    revert: invoke('gitPanel.revert'),
    reset: invoke('gitPanel.reset'),
    continueOperation: invoke('gitPanel.continueOperation'),
    abortOperation: invoke('gitPanel.abortOperation'),
    skipOperation: invoke('gitPanel.skipOperation'),
    resolveSide: invoke('gitPanel.resolveSide'),
    markResolved: invoke('gitPanel.markResolved'),
    stashSave: invoke('gitPanel.stashSave'),
    applyStash: invoke('gitPanel.applyStash'),
    dropStash: invoke('gitPanel.dropStash'),
    stashSwitch: invoke('gitPanel.stashSwitch'),
    search: invoke('gitPanel.search'),
    fileHistory: invoke('gitPanel.fileHistory'),
    compare: invoke('gitPanel.compare'),
    blame: invoke('gitPanel.blame'),
    rebasePlan: invoke('gitPanel.rebasePlan'),
    interactiveRebase: invoke('gitPanel.interactiveRebase'),
    submodules: invoke('gitPanel.submodules'),
    updateSubmodule: invoke('gitPanel.updateSubmodule'),
    openSubmodule: invoke('gitPanel.openSubmodule'),
    flow: invoke('gitPanel.flow'),
    setupFlow: invoke('gitPanel.setupFlow'),
    startFlow: invoke('gitPanel.startFlow'),
    finishFlow: invoke('gitPanel.finishFlow'),
    forgetFlow: invoke('gitPanel.forgetFlow')
  },
  run: {
    list: invoke('run.list'),
    listActive: invoke('run.listActive'),
    start: invoke('run.start'),
    runFile: invoke('run.runFile'),
    stop: invoke('run.stop'),
    dismiss: invoke('run.dismiss'),
    output: invoke('run.output'),
    replay: invoke('run.replay'),
    resolveLink: invoke('run.resolveLink'),
    write: fire('run.write'),
    resize: fire('run.resize'),
    saveConfigs: invoke('run.saveConfigs'),
    listJdks: invoke('run.listJdks'),
    listPythonInterpreters: invoke('run.listPythonInterpreters'),
    listComposeServices: invoke('run.listComposeServices'),
    listDotnetProjects: invoke('run.listDotnetProjects')
  },
  terminal: {
    open: invoke('terminal.open'),
    list: invoke('terminal.list'),
    write: fire('terminal.write'),
    resize: fire('terminal.resize'),
    close: invoke('terminal.close')
  },
  agentTerminal: {
    list: invoke('agentTerminal.list')
  },
  agentList: {
    read: invoke('agentList.read')
  },
  agentAccounts: {
    state: invoke('agentAccounts.state'),
    peek: invoke('agentAccounts.peek'),
    refresh: invoke('agentAccounts.refresh'),
    usage: invoke('agentAccounts.usage'),
    add: invoke('agentAccounts.add'),
    candidates: invoke('agentAccounts.candidates'),
    signIn: invoke('agentAccounts.signIn'),
    remove: invoke('agentAccounts.remove'),
    syncSettings: invoke('agentAccounts.syncSettings'),
    signInTerminal: invoke('agentAccounts.signInTerminal')
  },
  system: {
    pickFolder: invoke('system.pickFolder'),
    pickFile: invoke('system.pickFile'),
    pathExists: invoke('system.pathExists'),
    checkCli: invoke('system.checkCli'),
    checkCliInstalled: invoke('system.checkCliInstalled'),
    installCli: invoke('system.installCli'),
    relaunch: invoke('system.relaunch'),
    appVersion: invoke('system.appVersion'),
    // fire — 메인이 답할 것이 없고, 렌더러도 기다릴 것이 없다. 한 방향의 신고다.
    rendererReady: fire('system.rendererReady'),
    homeDir: invoke('system.homeDir'),
    openExternal: invoke('system.openExternal')
  },
  preview: {
    toggleDevTools: invoke('preview.toggleDevTools'),
    emulate: invoke('preview.emulate'),
    captureElement: invoke('preview.captureElement'),
    registerAgentGuest: invoke('preview.registerAgentGuest'),
    unregisterAgentGuest: invoke('preview.unregisterAgentGuest'),
    agentStop: invoke('preview.agentStop')
  },
  clipboard: {
    // A sandboxed preload has no clipboard module, and the terminal's key handler needs these answers at
    // once (xterm takes a boolean back synchronously), so main answers them through synchronous IPC.
    // A call the guard refuses answers null (main/ipcGuard.ts), so these still hand back a string and a boolean
    readText: (): string => {
      const text: unknown = ipcRenderer.sendSync('clipboard.readTextSync')
      return typeof text === 'string' ? text : ''
    },
    writeText: (text: string): void => void ipcRenderer.sendSync('clipboard.writeTextSync', text),
    hasFiles: (): boolean => ipcRenderer.sendSync('clipboard.hasFilesSync') === true,
    requestFilePaste: invoke('clipboard.requestFilePaste'),
    writeFiles: invoke('clipboard.writeFiles')
  },
  update: {
    onStatus: (cb: (s: UpdateStatus) => void) => {
      const l = (_e: unknown, s: UpdateStatus): void => cb(s)
      ipcRenderer.on('update:status', l)
      return (): void => {
        ipcRenderer.removeListener('update:status', l)
      }
    },
    onCampaign: (cb: (c: UpdateCampaignInfo) => void) => {
      const l = (_e: unknown, c: UpdateCampaignInfo): void => cb(c)
      ipcRenderer.on('update:campaign', l)
      return (): void => {
        ipcRenderer.removeListener('update:campaign', l)
      }
    },
    campaignState: () => ipcRenderer.invoke('update:campaignState'),
    dismissCampaign: (id: string) => ipcRenderer.invoke('update:dismissCampaign', id),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: () => ipcRenderer.invoke('update:install'),
    /** The manual-install copy in the update cache this app runs from, or null (main: manualInstallCopyOf). */
    copyLocation: (): Promise<string | null> => ipcRenderer.invoke('update:copyLocation'),
    installCopy: (): Promise<{ ok: true } | { ok: false; message: string } | { ok: false; cancelled: true }> =>
      ipcRenderer.invoke('update:installCopy')
  },
  rolling: {
    forceRoll: invoke('rolling.forceRoll'),
    state: invoke('rolling.state')
  },
  app: {
    // The 'quit app' of the forced-update gate. win.close cannot be used: on win32/macOS it only minimises to the tray
    quit: () => ipcRenderer.send('app.quit'),
    quitEndingSessions: () => ipcRenderer.send('app.quitEndingSessions'),
    // How many open files are not saved, this computer's and a server's: main asks about them before it quits (quitGuard.ts)
    setUnsaved: (n: number) => ipcRenderer.send('app.unsaved', n),
    // Whether an editor still holds typed text back: counted as unsaved until its text reaches the buffers
    setEditing: (busy: boolean) => ipcRenderer.send('app.editing', busy)
  },
  keys: {
    get: invoke('keys.get'),
    set: invoke('keys.set'),
    reset: invoke('keys.reset'),
    forPages: fire('keys.forPages')
  },
  orch: {
    list: invoke('orch.list'),
    opened: invoke('orch.opened'),
    /** The Host gate, read once at mount. **Its own door rather than a field on the snapshot** —
     *  the list call is only ever made with a project open, and the state that needs this most is the one
     *  with none (ruling F41). Changes arrive on the 'orch:host' event. */
    hostGate: invoke('orch.hostGate'),
    runDetail: invoke('orch.runDetail'),
    completion: invoke('orch.completion'),
    command: invoke('orch.command'),
    unwatch: invoke('orch.unwatch')
  },
  plugins: {
    list: invoke('plugins.list'),
    preparePanel: invoke('plugins.preparePanel'),
    setPanelTheme: invoke('plugins.setPanelTheme'),
    inspect: invoke('plugins.inspect'),
    install: invoke('plugins.install'),
    setEnabled: invoke('plugins.setEnabled'),
    remove: invoke('plugins.remove'),
    logs: invoke('plugins.logs'),
    get: invoke('plugins.get'),
    doctor: invoke('plugins.doctor'),
    audit: invoke('plugins.audit'),
    catalog: invoke('plugins.catalog'),
    catalogInspect: invoke('plugins.catalogInspect'),
    catalogConfigure: invoke('plugins.catalogConfigure'),
    catalogInstall: invoke('plugins.catalogInstall'),
    autoUpdate: invoke('plugins.autoUpdate'),
    progress: invoke('plugins.progress'),
    cancel: invoke('plugins.cancel'),
    safeMode: invoke('plugins.safeMode'),
    settings: invoke('plugins.settings'),
    configure: invoke('plugins.configure'),
    grants: invoke('plugins.grants'),
    revoke: invoke('plugins.revoke'),
    answer: invoke('plugins.answer'),
    askShown: invoke('plugins.askShown'),
    openFileIn: invoke('plugins.openFileIn')
  },
  // Settings › Extensions (Agent Control Plane release 1): the Host's shared extensions, through main's route
  extensions: {
    list: invoke('extensions.list'),
    discover: invoke('extensions.discover'),
    import: invoke('extensions.import'),
    setEnabled: invoke('extensions.setEnabled'),
    remove: invoke('extensions.remove'),
    replace: invoke('extensions.replace'),
    setIsolation: invoke('extensions.setIsolation'),
    pluginList: invoke('extensions.pluginList'),
    pluginDiscover: invoke('extensions.pluginDiscover'),
    pluginShare: invoke('extensions.pluginShare'),
    pluginUpdate: invoke('extensions.pluginUpdate'),
    pluginCheck: invoke('extensions.pluginCheck'),
    pluginRemove: invoke('extensions.pluginRemove'),
    pluginSetEnabled: invoke('extensions.pluginSetEnabled')
  },
  // Settings › Agent profiles and the profile pickers (Agent Profiles design §8): the Host's profiles, through main's route
  agentProfiles: {
    list: invoke('agentProfiles.list'),
    create: invoke('agentProfiles.create'),
    update: invoke('agentProfiles.update'),
    archive: invoke('agentProfiles.archive'),
    restore: invoke('agentProfiles.restore'),
    remove: invoke('agentProfiles.remove'),
    sandboxSetup: invoke('agentProfiles.sandboxSetup'),
    sandboxReadiness: invoke('agentProfiles.sandboxReadiness'),
    sandboxDefaultRemove: invoke('agentProfiles.sandboxDefaultRemove')
  },
  // Model profiles (a named model an OpenCode session can run on): the Host's profiles, through main's route
  modelProfiles: {
    list: invoke('modelProfiles.list'),
    create: invoke('modelProfiles.create'),
    update: invoke('modelProfiles.update'),
    archive: invoke('modelProfiles.archive'),
    restore: invoke('modelProfiles.restore'),
    models: invoke('modelProfiles.models'),
    check: invoke('modelProfiles.check'),
    setEndpoints: invoke('modelProfiles.setEndpoints')
  },
  // Settings › Security & Access and Run detail's token totals (observe mode design §11): the Host's observe rules,
  // records and tokens, through main's route
  audit: {
    policies: invoke('audit.policies'),
    setMode: invoke('audit.setMode'),
    setOtherwise: invoke('audit.setOtherwise'),
    addRule: invoke('audit.addRule'),
    editRule: invoke('audit.editRule'),
    removeRule: invoke('audit.removeRule'),
    moveRule: invoke('audit.moveRule'),
    resetRules: invoke('audit.resetRules'),
    list: invoke('audit.list'),
    summary: invoke('audit.summary'),
    runTokens: invoke('audit.runTokens'),
    runReport: invoke('audit.runReport'),
    taskTokens: invoke('audit.taskTokens')
  },
  // Settings › Security & Access › Credentials and Audit Logs' credential uses (credentials design §7): the Host's
  // Credentials list, through main's route
  credentials: {
    list: invoke('credentials.list'),
    uses: invoke('credentials.uses'),
    addHideOnly: invoke('credentials.addHideOnly'),
    editHideOnly: invoke('credentials.editHideOnly'),
    deleteHideOnly: invoke('credentials.deleteHideOnly'),
    setHiding: invoke('credentials.setHiding'),
    reset: invoke('credentials.reset')
  },
  // Settings › Security & Access › Findings and the Agent profiles mark (lifecycle design §7): the Host's findings,
  // through main's findings route
  findings: {
    list: invoke('findings.list'),
    ignore: invoke('findings.ignore'),
    unignore: invoke('findings.unignore')
  },
  // The Jobs view's "+ From a source" (plugin Phase 4c): the Host's job sources, through main's sources route
  sources: {
    list: invoke('sources.list'),
    items: invoke('sources.items'),
    show: invoke('sources.show'),
    create: invoke('sources.create')
  },
  serverFiles: {
    download: invoke('serverFiles.download'),
    cancel: invoke('serverFiles.cancel'),
    reveal: invoke('serverFiles.reveal'),
    onProgress: (cb: (row: DownloadRow) => void) => {
      const l = (_e: unknown, row: DownloadRow): void => cb(row)
      ipcRenderer.on('serverFiles:progress', l)
      return (): void => {
        ipcRenderer.removeListener('serverFiles:progress', l)
      }
    }
  },
  phones: {
    shown: invoke('phones.shown'),
    status: invoke('phones.status'),
    on: invoke('phones.on'),
    off: invoke('phones.off'),
    offer: invoke('phones.offer'),
    offerWait: invoke('phones.offerWait'),
    cancel: invoke('phones.cancel'),
    answer: invoke('phones.answer'),
    set: invoke('phones.set'),
    revoke: invoke('phones.revoke')
  },
  remote: {
    list: invoke('remote.list'),
    add: invoke('remote.add'),
    remove: invoke('remote.remove'),
    ping: invoke('remote.ping'),
    startServer: invoke('remote.startServer'),
    shutdownServer: invoke('remote.shutdownServer'),
    logs: invoke('remote.logs'),
    log: invoke('remote.log'),
    saveDiagnostics: invoke('remote.saveDiagnostics'),
    disconnect: invoke('remote.disconnect'),
    reconnect: invoke('remote.reconnect'),
    preview: {
      open: invoke('remote.preview.open'),
      release: invoke('remote.preview.release'),
      join: invoke('remote.preview.join'),
      retry: invoke('remote.preview.retry')
    },
    projects: invoke('remote.projects'),
    detail: invoke('remote.detail'),
    readReports: invoke('remote.readReports'),
    expect: invoke('remote.expect'),
    thisMachine: invoke('remote.thisMachine'),
    addresses: invoke('remote.addresses'),
    start: invoke('remote.start'),
    stop: invoke('remote.stop'),
    pair: invoke('remote.pair'),
    revoke: invoke('remote.revoke')
  },
  remoteSessions: {
    attach: invoke('remoteSessions.attach'),
    detach: invoke('remoteSessions.detach')
  },
  understanding: {
    get: invoke('understanding.get'),
    regenerate: invoke('understanding.regenerate')
  },
  sessionTasks: {
    list: invoke('sessionTasks.list'),
    complete: invoke('sessionTasks.complete'),
    cancel: invoke('sessionTasks.cancel')
  },
  host: {
    status: invoke('host.status'),
    /** Every change of the Host's status, as it happens. The row also polls, but a Host that stops
     *  answering is news a person is waiting for right then — they are looking at the screen because
     *  a session did not open — and a poll would leave them reading a stale "connected" for up to
     *  half a minute (docs/2026-09-22-host-unresponsive-recovery-design.md F1). */
    onStatus: (cb: (s: HostStatus) => void) => {
      const l = (_e: unknown, s: HostStatus): void => cb(s)
      ipcRenderer.on('host:status', l)
      return (): void => {
        ipcRenderer.removeListener('host:status', l)
      }
    },
    /** The Host runtime's install, as the status bar shows it (stage 3 task 2). */
    runtimeInstall: invoke('host.runtimeInstall'),
    onRuntimeInstall: (cb: (s: HostRuntimeInstallState) => void) => {
      const l = (_e: unknown, s: HostRuntimeInstallState): void => cb(s)
      ipcRenderer.on('host:runtime-install', l)
      return (): void => {
        ipcRenderer.removeListener('host:runtime-install', l)
      }
    },
    sessionsOutlivingApp: invoke('host.sessionsOutlivingApp'),
    survivesUpdate: invoke('host.survivesUpdate'),
    replace: invoke('host.replace'),
    driver: invoke('host.driver'),
    holdings: invoke('host.holdings')
  },
  workspace: {
    list: invoke('workspace.list'),
    stop: invoke('workspace.stop'),
    close: invoke('workspace.close'),
    size: invoke('workspace.size')
  },
  needs: { list: invoke('needs.list') },
  conversation: {
    open: invoke('conversation.open'),
    more: invoke('conversation.more'),
    close: invoke('conversation.close'),
    pause: invoke('conversation.pause'),
    attention: invoke('conversation.attention'),
    pendingPrompt: invoke('conversation.pendingPrompt'),
    model: invoke('conversation.model'),
    models: invoke('conversation.models'),
    attach: invoke('conversation.attach'),
    files: invoke('conversation.files')
  },
  // A chat session talks to its adapter through these; everything it hears back arrives on the one
  // 'chat:event' channel above, not as a return value (chat-sessions design §6).
  chat: {
    send: invoke('chat.send'),
    interrupt: invoke('chat.interrupt'),
    answer: invoke('chat.answer'),
    setModel: invoke('chat.setModel'),
    setPermissionMode: invoke('chat.setPermissionMode'),
    // chat takeover P8: the session's unattended permission policy.
    setUnattendedPermission: invoke('chat.setUnattendedPermission'),
    listPermissionModes: invoke('chat.listPermissionModes'),
    listModels: invoke('chat.listModels'),
    listCommands: invoke('chat.listCommands'),
    configuredModel: invoke('chat.configuredModel'),
    state: invoke('chat.state'),
    retryWithBypass: invoke('chat.retryWithBypass')
  },
  platform: process.platform,
  arch: process.arch,
  win: {
    minimize: () => ipcRenderer.send('win.minimize'),
    maximizeToggle: () => ipcRenderer.send('win.maximizeToggle'),
    close: () => ipcRenderer.send('win.close'),
    isMaximized: () => ipcRenderer.invoke('win.isMaximized'),
    onMaximizeChange: (cb) => {
      const l = (_e: unknown, isMax: boolean): void => cb(isMax)
      ipcRenderer.on('win:maximized', l)
      return () => ipcRenderer.removeListener('win:maximized', l)
    }
  },
  on<C extends CoreEventChannel>(channel: C, cb: (payload: CoreEvents[C]) => void): () => void {
    if (!EVENT_CHANNELS.includes(channel)) throw new Error(`unknown event channel: ${channel}`)
    const listener = (_e: unknown, payload: CoreEvents[C]): void => cb(payload)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  }
} satisfies RendererApi

contextBridge.exposeInMainWorld('api', api)
