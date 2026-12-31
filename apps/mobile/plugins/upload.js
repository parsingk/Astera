// Android's release as Google Play takes it: signed by nobody until the person signs it (scripts/mobile-release/android.mjs).
const UPLOAD = 'asteraUpload'
const SIGNED = 'signingConfig signingConfigs.debug'
const UNSIGNED = `signingConfig project.hasProperty('${UPLOAD}') ? null : signingConfigs.debug`

/** app/build.gradle with a release that is signed with Expo's own debug key only where it is not to be uploaded. */
function withUpload(gradle) {
  if (gradle.includes(UNSIGNED)) return gradle
  const at = gradle.search(/\n\s*release \{/)
  const line = at < 0 ? -1 : gradle.indexOf(SIGNED, at)
  if (line < 0) throw new Error('app/build.gradle has no release that is signed with the debug key')
  return gradle.slice(0, line) + UNSIGNED + gradle.slice(line + SIGNED.length)
}

module.exports = { withUpload, UPLOAD }
