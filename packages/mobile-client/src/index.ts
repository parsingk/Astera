// What the phone app does that is no screen (Mobile M2 design): the paired computers, each with its connection, its lists and
// its changes. README.md says how it is used.
export { createMobileClient, type ComputerView, type MobileClient } from './computers'
export type { ChangeEnd, OpenChange } from './changes'
export type { Card, Conversation, Facts, Part, Talk, Turn } from './conversation'
export type { Heard } from './follow'
export type { LinkState, Ready } from './link'
export type { Computer, PairFailure, PairStep } from './pair'
export type { Platform, Wire } from './platform'
export { namedOutput, outputPiece, taskOutputs, type OutputPiece, type OutputRow, type TaskOutputs } from './outputs'
export { diffRead, filesRead, outputRead, taskResult, type CheckRow, type DiffRead, type FileRow, type FilesRead, type Finding, type TaskNext, type TaskResult } from './result'
export type { AskWhy, RecheckWhy, Said } from './says'
export { agentRows, jobDetail, loadOf, sessionModels, usageRows, type AgentRow, type Asks, type JobDetail, type JobRow, type Load, type ProjectRow, type QuestionRow, type SessionModels, type SessionRow, type TaskRow, type UsageRow, type View, type Watch } from './views'
export type { PhoneAction, PhoneGrant } from '../../../src/core/remote/phoneGrant'
