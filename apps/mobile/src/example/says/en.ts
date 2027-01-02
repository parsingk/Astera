import type { ExampleKey } from './index'

export const en: Record<ExampleKey, string> = {
  'pc': 'Example PC',
  'account.claude': 'Personal',
  'account.codex': 'Work',
  'reply': 'This conversation is an example. Once you connect your PC, the Claude or Codex on it answers here.',
  'check.test': 'Tests',
  'check.types': 'Type check',

  'ask.title': 'Redesign the product page',
  'ask.about': 'Make it easier to pick options on the product page.',
  'ask.task': 'Decide how options are picked',
  'ask.question': 'How should options be shown on mobile?',
  'ask.sheet': 'In a sheet from the bottom',
  'ask.inline': 'Open on the page',
  'ask.both': 'Build both and compare',
  'ask.report': 'I built the option picker on the product page and added tests.',

  'logs.title': 'Sort out payment errors',
  'logs.task': 'Collect the logs and group them by cause',
  'logs.why': 'Saves the payment error logs of the last 7 days to a file.',
  'logs.me': 'Collect the recent payment errors and group them by cause.',
  'logs.ai': 'I’ll save the logs of the last 7 days to a file first, then group them by cause.',
  'logs.done': 'I grouped 42 payment errors by cause.\n\n| Cause | Count |\n|---|--:|\n| Card limit reached | 25 |\n| Timed out | 11 |\n| Wrong card number | 6 |\n\nAll the timeouts happened last Tuesday afternoon.',
  'logs.declined': 'I didn’t save the logs. I worked from the error list that was already there. The most common cause is a card limit that was reached.',

  'run.title': 'Order cancellation',
  'run.about': 'Let customers cancel an order themselves until it ships.',
  'run.first': 'Map the current order flow',
  'run.second': 'Build the cancel API',
  'run.third': 'Add a cancel button',
  'run.report': 'I wrote down how an order’s status changes in `docs/orders.md`. The cancellation belongs in `src/orders/cancel.ts`.',
  'cancel.me': 'Let customers cancel an order themselves until it ships. The existing tests must still pass.',
  'cancel.plan': 'I’ll check the order’s status first and allow a cancellation only before it ships.',
  'cancel.now': 'Cancelling an order that has already shipped now returns `409`. I’m running the tests.',

  'failed.title': 'Smaller product images',
  'failed.task': 'Convert to WebP',
  'failed.report': 'I added the code that converts product images to WebP. 2 tests still fail: transparent PNGs and images that are already small should be left alone.',
  'failed.fixed': 'Transparent PNGs and images that are already small are now left alone. All 9 tests pass.',
  'failed.one': 'leaves a transparent PNG as it is',
  'failed.two': 'does not compress a small image again',

  'film.title': 'Product video',
  'film.task': 'Make a 5-second video and a cover',
  'film.report': 'I made a 5-second video and a cover image. The video opens with a sunrise, and the cover is its last frame.\n\nYou can change the length with `seconds` in `src/video.tsx`.',

  'deploy.title': 'Deployment steps',
  'deploy.me': 'Write down how this repository is deployed.',
  'deploy.ai': 'There are three steps.\n\n1. `npm run build` builds it.\n2. `npm run package` makes the installer.\n3. `npm run deploy` deploys it.\n\nOne problem: when the build fails, the next step still runs. Should I fix that too?'
}
