// The way back down to what lies under every other screen: the lists, or the first screen where there is no computer.
import { router, useRouter } from 'expo-router'
import { useEffect } from 'react'

/** Down to the Jobs, with no screen left under them. */
export function toJobs(): void {
  if (router.canDismiss()) router.dismissAll()
  router.replace('/jobs')
}

/** In place of a screen that has nothing to show any more. */
export function Down(): null {
  const router = useRouter()
  useEffect(() => {
    if (router.canDismiss()) router.dismissAll()
    else router.replace('/')
  }, [router])
  return null
}
