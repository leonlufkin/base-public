require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name = 'BaseNotesNative'
  s.version = package['version']
  s.summary = 'Handwritten notes for the Base mobile app.'
  s.description = 'The BaseNotes library (PencilKit editor, on-device library, sync) and its Expo bridge.'
  s.homepage = 'https://github.com/leonlufkin/base-public'
  s.license = { :type => 'UNLICENSED' }
  s.author = 'Leon Lufkin'
  s.platforms = { :ios => '18.0' }
  s.source = { :path => '.' }
  s.static_framework = true
  # The library (ios/BaseNotes, also built by Package.swift for its tests on
  # macOS) and the bridge (ios/Bridge) compile into this one module.
  s.source_files = 'ios/**/*.swift'
  s.swift_version = '5.9'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }
  s.dependency 'ExpoModulesCore'
end
