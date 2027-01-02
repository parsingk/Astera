Pod::Spec.new do |s|
  s.name           = 'AsteraLink'
  s.version        = '0.1.0'
  s.summary        = "What Astera's client needs of an iPhone."
  s.description    = s.summary
  s.license        = 'Apache-2.0'
  s.author         = 'Astera'
  s.homepage       = 'https://astera.run'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
