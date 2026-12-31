import type { Platform } from '../../../../packages/mobile-client/src'
import { createExample, EXAMPLE, type Example } from './computer'

export { ANSWERS, createExample, EXAMPLE, UNANSWERED, type Example } from './computer'

/** What a QR code of it would say. Nothing in it is a secret, and nothing is asked over a network. */
export const EXAMPLE_CODE = `astera-phone:v1:${EXAMPLE}:1:${'e'.repeat(22)}:${'e'.repeat(43)}:${EXAMPLE}:1-1`
export const isExample = (c: { runtimeId: string }): boolean => c.runtimeId === EXAMPLE
/** The phone, with the example at the one address that is no network's. */
export const withExample = (platform: Platform, example: Example): Platform => ({ ...platform, connect: async (at) => (at.address === EXAMPLE ? example.connect() : platform.connect(at)) })
