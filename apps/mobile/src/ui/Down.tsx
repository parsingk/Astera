// In place of a screen whose computer is not there any more: back down to the lists, or to the first screen.
import { useRouter } from 'expo-router'
import { useEffect } from 'react'

export function Down(): null {
  const router = useRouter()
  useEffect(() => {
    if (router.canDismiss()) router.dismissAll()
    else router.replace('/')
  }, [router])
  return null
}
