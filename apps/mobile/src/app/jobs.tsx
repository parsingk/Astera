import type { ReactNode } from 'react'
import { Screen } from '../ui/Screen'
import { Text } from '../ui/Text'

export default function Jobs(): ReactNode {
  return (
    <Screen back={false}>
      <Text as="page">Jobs</Text>
    </Screen>
  )
}
