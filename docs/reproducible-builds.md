# Reproducible Android builds

The Android release APK can be rebuilt from source by anyone, and the result is byte-identical to the
published APK apart from the signature. This page describes what makes that possible and how to verify a release.

## Summary

- The release APK's contents depend only on the source commit, the version name and code, and the pinned
  toolchain. Build time, the build machine and the checkout path do not change any byte.
- The bundled WebAssembly SID engines come from the `libsidplayfp-wasm` npm package. Its exact source is the
  `third_party/libsidplayfp-wasm` submodule, which is pinned to that release's tag commit. That package is
  itself reproducible from its pinned sources with Debian's `emscripten` package.
- Every release publishes `c64commander-android-version.txt`, which states the release's `versionCode` and
  `versionName` so an independent rebuild can use the same values.

## What keeps the build reproducible

- **Build time.** `vite.config.ts` takes the build time shown in the app from `SOURCE_DATE_EPOCH`, or else
  from the commit time of `HEAD`, never from the clock (`resolveReproducibleBuildTime` in
  `src/lib/buildVersion.ts`).
- **Version identity.** Gradle reads `VERSION_NAME` / `VERSION_CODE` from the environment, or from
  `appVersionName` / `appVersionCode` in `android/local.properties` when the builder cannot pass
  environment variables.
- **The 7-Zip WebAssembly.** The native apps do not ship `7zz.wasm` (`scripts/prune-native-assets.mjs`).
  The web bundle names it after its package version and never inlines it, so its bytes do not reach the
  JavaScript chunks the APK contains.
- **Android NDK.** The native libraries compile with the version that `pinnedNdkVersion` in
  `android/app/build.gradle` names, and with no other. `android/scripts/select-ndk.sh` ignores an
  `ANDROID_NDK_ROOT` that holds a different version, and the build fails when the pinned version is not
  installed. `scripts/install-android-ndk.sh` installs it. Gradle packages the libraries as built, without the
  Android Gradle Plugin's strip step, which runs only on machines that have the plugin's own default NDK.
- **Native libraries.** `android/scripts/build-upstream-7zip.sh` and `android/scripts/build-libsidplayez.sh`
  build from the git submodules `third_party/7zip` and `third_party/libSidplayEZ` with `-ffile-prefix-map`, so the
  build path is not embedded.
- **Signing block.** The published APKs hold signatures only. `dependenciesInfo.includeInApk = false` keeps out
  the dependency list that the Android Gradle Plugin encrypts for Google Play, which no rebuild can reproduce.
  CI checks each published APK with `scripts/verify-apk-signing-blocks.mjs`.
- **Gradle.** The wrapper distribution is pinned by `distributionSha256Sum`. The project uses only
  Google's Maven repository and Maven Central. CI reads the same Maven Central artifacts from Google's mirror
  through `.github/gradle/maven-central-mirror.init.gradle`; a local build does not use that script.

`npm run lint:release-hygiene` (part of `npm run lint`) checks that the build has no Google Play Services or
Firebase dependencies, no extra Maven repositories, a pinned Gradle wrapper, opt-in unsigned release builds,
and complete store metadata under `fastlane/metadata/android/en-US/`.

## Building an unsigned release APK

A release build fails when signing material is missing. Builders that sign or verify the APK themselves pass
`-PunsignedRelease`:

```bash
npm ci
git submodule update --init third_party/7zip third_party/libSidplayEZ
scripts/install-android-ndk.sh
VERSION_NAME=<version> npm run cap:build:android
cd android
VERSION_CODE=<versionCode> VERSION_NAME=<version> ./gradlew :app:assembleRelease -PunsignedRelease
```

Take `<version>` and `<versionCode>` from the release's `c64commander-android-version.txt`, and build the
tag's commit.

## Verifying a release

Copy the signature of the published APK onto the unsigned rebuild with
[apksigcopier](https://github.com/obfusk/apksigcopier) and compare the bytes:

```bash
apksigcopier copy c64commander-<version>-android.apk android/app/build/outputs/apk/release/c64commander-<version>.apk rebuilt-signed.apk
cmp c64commander-<version>-android.apk rebuilt-signed.apk && echo identical
```

## Rebuilding the WebAssembly engines from source

```bash
git submodule update --init --recursive third_party/libsidplayfp-wasm
cd third_party/libsidplayfp-wasm
bash scripts/build-host.sh   # needs Debian trixie's emscripten 3.1.69+dfsg-3; see its README
```

The result is byte-identical to the files in `node_modules/libsidplayfp-wasm/dist/`. `npm run check:wasm-source`
confirms that the submodule is at the tag commit of the `libsidplayfp-wasm` version in `package-lock.json`.
When you update that dependency, move the submodule to the new release's tag in the same change.
