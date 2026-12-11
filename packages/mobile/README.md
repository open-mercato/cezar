# CezarBot, the cezar mobile shell

A thin iOS and Android app that connects to a hosted cezar and shows that server's own cockpit, or
pairs with a cezar through the relay. Design: `.ai/specs/2026-10-31-mobile-apps-manager-first.md`
and `.ai/specs/2026-11-01-relay-qr-pairing.md`; the wire contract is `RELAY_PROTOCOL.md`.
Release builds, signing and store uploads: [RELEASING-MOBILE.md](../../RELEASING-MOBILE.md). No quick
actions yet. Push is for relay-paired servers. Without a `google-services.json`
(Android) or an APNs key at the relay (iOS) it works only while the app is open ([below](#push-notifications-android)).

> **iOS status:** the app compiles for the iOS Simulator in mobile-check's iOS leg, which blocks. The
> plain classes are tested on macOS, and every file typechecks against the Mac Catalyst SDK (see
> [Checks](#checks) and [iOS](#ios)). Signed builds come from `mobile-release.yml` (RELEASING-MOBILE.md).

## How it fits together

| Part | Where | Framework? |
| --- | --- | --- |
| Connect screen | `connect/`, bundled | Talks to the `Connection` plugin |
| Adapters | `android/…/mobile/MainActivity.java`, `ConnectionPlugin.java`, `ios/App/App/ShellViewController.swift`, `ConnectionPlugin.swift` | The only code that names Capacitor |
| Plain classes | `android/…/mobile/shell/`, `ios/App/App/Shell/` | None, enforced by `npm run check` |
| Server pages | `ServerActivity`, `ServerViewController` | A plain webview with no bridge |

Capacitor is not finally accepted (spec Q2), so everything that matters would survive dropping it.
Server pages get their **own** webview. Capacitor's webview shows only the connect page, because
Capacitor 8 on iOS injects its bridge into every main frame and its message handler checks no
origin. Page script reaches native code only by navigating to a `cezar://` URL: `cezar://servers` opens the native
device switcher (`DeviceSwitcherSheet`, `DeviceSheetController`), `cezar://reconnect` restarts the relay link and
`cezar://haptic` plays one tap of haptic feedback; the page never learns the list. While
the switcher is up, `RelayConnections` holds warm links beside the one on screen and the switch adopts one.

## App lock (Android)

Optional and off by default, on the Devices list. It prompts on every process start and after 60
seconds in the background, using the phone's biometrics or screen lock. `AppLock` watches the
activities, `LockPolicy` is the pure decision, and `LockShield` is the screen (spec QR3). It is a UI
gate: it holds no key, and keys and the relay work as before. iOS has the same lock in
`ios/App/App/Shell/Lock/`, with Face ID or Touch ID falling back to the passcode.

## The relay client (Android)

`android/…/mobile/shell/relay/` is plain Java over BouncyCastle's lightweight API and OkHttp's
WebSocket. iOS has the same classes, one Swift file per Java class, in `ios/App/App/Shell/Relay/`
(see [iOS](#ios)).

| Class | Job |
| --- | --- |
| `RelayCrypto` | Every primitive, each one a direct BouncyCastle call |
| `NoiseHandshake`, `NoiseCipher` | `XXpsk3`, `KK`, `Rekey` |
| `PairSecret`, `RelayOrigin`, `PairingClient`, `PairingFlow` | QR and typed code, one rendezvous |
| `RelayLink` | One phone socket and its session: proof, `hello`, ping, reconnect, close codes |
| `TunnelSession`, `TunnelStream`, `TunnelFrame`, `TunnelRecord` | The tunnel |
| `LoopbackProxy`, `ProxyRequest` | The plain-HTTP face under the webview |
| `RelayConnections` | One link and one listener per process |

> **The Noise state machine is unaudited.** No maintained library has `XXpsk3`, `KK` and `Rekey`, so
> it is thin code over audited primitives (spec QR8). It passes Noise's published vectors and every
> file in `test-vectors/relay/`, which the JVM tests read in place.

Test it on an emulator with a dev relay on the host. `10.0.2.2` is refused on purpose, so use the
same loopback address on both sides:

```bash
adb reverse tcp:8787 tcp:8787         # CEZ_RELAY_URL=http://127.0.0.1:8787 on the computer
```

Debug builds also accept `http` for `127.0.0.1`, `localhost` and `[::1]`, and have one way to pair
without a camera. It does not exist in a release build:

```bash
adb shell "am start --activity-clear-task -n com.openmercato.cezar.mobile/.shell.DebugPairActivity --es qr '<qr string>'"
```

The activity requires `android.permission.DUMP`, which adb's shell holds and an installed app cannot
get, so other apps on the phone cannot start a pairing through it. The app registers no `cezar-pair`
intent filter, on purpose: the string works only inside its own scanner (spec QR9). A debug build still trusts user
CAs: keep it to a phone you trust.

## Push notifications (Android)

A relay-paired server tells the phone when cezar needs the user (spec R5 as built,
`RELAY_PROTOCOL.md` § 7). It comes in two stages, and a phone uses one path per signal:

| Stage | When it works | Needs |
| --- | --- | --- |
| 1, local | The app is open, or left the screen less than 30 s ago | Nothing: no Firebase, no grant, no relay secret. Works the day a phone pairs |
| 2, FCM | The app is closed or the phone is asleep | `google-services.json` in the build, and the relay's `FCM_SERVICE_ACCOUNT_JSON` and `GRANT_SEAL_KEY` ([below](#turning-on-real-delivery)) |

**Stage 1.** While a server's session is up and its switch is on (and, on Android 13+, the permission
is granted), the app holds `GET /api/v1/workspace/phone/signals` open inside the encrypted session.
Each `signal` raises a **local** notification, unless that server's page is on screen. A stream that
ends while the session is up is reopened with backoff; a 404 (unknown device, older cezar) or 409
(`CEZ_PUSH=0`) stops it until the server is opened again. The socket closes 30 s after the server's
page leaves the screen, not at once, so a signal in that window still shows. Nothing keeps it longer:
no foreground service, wake lock, alarm or job, and if Android freezes the app sooner the signal is lost.

**Stage 2.** cezar never sends the phone's push token anything: the phone asks the relay
for a **grant** that seals its FCM token to that cezar's Ed25519 key, and hands the grant to cezar
inside the encrypted session (`PUT /api/v1/workspace/phone/push`). cezar sends a push only to a
phone with no session, so the two stages never both fire for one signal.

Both show the same fixed notification, `Cezar` / `Cezar needs you`, on one channel, tagged per
server so a second one replaces the first. The relay's carries only `s` (the cezarId) and the count; the
local one may also carry the manager its signal named, as a local-only extra. A tap opens that
server through the normal launch, so the app lock still applies, then loads `/manager/<id>`: the id
from the local notification, or else from cezar, asked inside the session. Nothing is ever approved
from a notification.

| Part | Where |
| --- | --- |
| Grants, renewal, revoke, tap routing, the signal stream, the 30 s close | `shell/push/`: plain Java with no Android or Firebase import (`npm run check` enforces both) |
| The streaming read inside the session | `shell/relay/TunnelGetStream.java` |
| FCM | `push/FcmTokenSource.java`, `push/CezarMessagingService.java` |
| The `attention` channel, the notifications the app posts itself | `push/PushNotifier.java` |
| The switch | Devices list, per relay server (`connect/`), Firebase or not |

How it behaves:

- After the **first** relay pairing the server view asks once whether to turn notifications on.
  Otherwise each relay server has a **Notifications** switch on the Devices list. Android 13+ asks
  for the notification permission when it goes on. Without Firebase both work the same, and only the
  grant steps below are skipped.
- On: Stage 1 starts with the next live session. With FCM, the grant is got and handed over on the
  next server open with a live session. It is renewed on
  open once under 30 days remain, when cezar holds none or another `grantId`, and after FCM rotates
  the token (minted at once, handed over on the next open).
- Off: the relay revokes the grant at once; cezar gets its `DELETE` with the next session.
- Forget this device: the goodbye makes cezar deny every grant, and the relay is asked to revoke too. A
  revoke that answers 429 or 503 keeps the grant and that server's device key, and is retried on each
  app open until a terminal answer or the grant expires. The Devices list names such a server as
  still being removed.
- State lives in `push.json` in the no-backup directory. The grant and the token are never logged.
- FCM auto-init is off, so the app asks FCM for nothing until a switch is on.

A tap on the **system** notification while the app's task is alive in the background: FCM 26.0.1
starts the launcher intent with `FLAG_ACTIVITY_CLEAR_TOP` and `s`, and `MainActivity` is
`singleTop`, so the server page on top is cleared and `onNewIntent` takes `s`. That is read from the
library, not yet seen on a device with real delivery.

### Turning on real delivery

The build works without Firebase, and then only Stage 1 runs: no `FirebaseApp` starts and no grant
is requested, while the switch and Stage 1 work as above. For Stage 2, a maintainer:

1. Creates a Firebase project, or uses the one the relay already uses.
2. Adds an **Android app** with the package name `com.openmercato.cezar.mobile` (`applicationId` in
   `android/app/build.gradle`).
3. Downloads its `google-services.json` into `packages/mobile/android/app/`. It is not a secret, but
   it is gitignored: do not commit it until Open Mercato owns the Firebase project. The build applies
   the google-services plugin only when the file exists.
4. Gives the relay (`open-mercato/rome`) a service account key from the **same** Firebase project:
   Project settings → Service accounts → Generate new private key, then
   `npx wrangler secret put FCM_SERVICE_ACCOUNT_JSON < key.json`. The relay also needs
   `GRANT_SEAL_KEY`, which seals the grants. Delete the downloaded key file afterwards.
5. Rebuilds the app, turns a server's switch on and opens that server once, so the grant reaches
   cezar.

## iOS

The same app, with the same connect page. Every plain class mirrors its Java twin by name, so the two
can be read side by side.

| Part | Where | Over |
| --- | --- | --- |
| Relay client, Noise, tunnel, loopback proxy | `Shell/Relay/` | CryptoKit (X25519, Ed25519, ChaChaPoly, HKDF, HMAC), CommonCrypto (PBKDF2), `URLSessionWebSocketTask`, Network's `NWListener` on 127.0.0.1 |
| Push logic | `Shell/Push/` | Plain Swift, the Java push tests ported |
| APNs, local notifications, taps | `Push/` | UIKit, UserNotifications |
| App lock, QR scanner, banner | `Shell/Lock/`, `Shell/Scanner/`, `Shell/UI/` | LocalAuthentication, AVFoundation |
| Wiring | `ShellServices.swift`, `ConnectionPlugin.swift`, `AppDelegate.swift`, `KeychainReset.swift` | |

Where it differs from Android:

- **Keys** are Keychain items, this device only, while unlocked, never synced. Keychain items outlive
  an uninstall, so the first launch of an install deletes any an old one left.
- **Each server has its own `WKWebsiteDataStore`** (iOS 17). Forget deletes the whole store, which is
  how it ends a cached Basic answer; a store still in use is deleted at the next launch.
- **The 30 s grace window** runs inside a background task, or iOS would suspend the app first.
- **URLSession always offers `permessage-deflate`.** It cannot be removed, so the header is sent
  empty and a `101` naming any extension is refused (§ 3). It cannot read a refused upgrade's body, so a
  `503` falls back to `Retry-After` or jitter.
- **Push** is APNs. `App/App.entitlements` asks for `aps-environment`, so the App ID needs the Push
  Notifications capability; if registration still fails, push stays off and Stage 1 still works. Stage 2
  needs an APNs key at the relay for the bundle ID `com.openmercato.cezar.mobile`. The app reads `s`
  at the top level of the payload, beside `aps`, so the relay must send it there.
- No debug pairing route yet: pair with the camera, or type the code.

## Icons and splash

Every launcher icon, splash and the connect screen's mark come from `docs/brand/cezar-icon-black.svg`
(guidelines: `docs/brand/README.md`). Regenerate after the mark changes; `npm test` fails while an
output is stale:

```bash
npm run brand                               # writes every output, no dependency
node scripts/build-brand.mjs --previews DIR # also renders circle, squircle, themed and splash previews
```

| Output | What |
| --- | --- |
| `drawable/ic_stat_cezar.xml` | The push notification's monochrome small icon: the mark filling 22 of 24 dp |
| `drawable/ic_launcher_foreground.xml` | Vector mark: the adaptive foreground and monochrome (themed) layer, and the splash icon. The mark plus x of clear space fills the 72 dp every mask shows. |
| `mipmap-anydpi-v26/ic_launcher*.xml`, `values/ic_launcher_background.xml` | Adaptive icon on tile black |
| `mipmap-*dpi/ic_launcher*.png` | Android 7 launchers: the brand tile, and a round one, at all five densities |
| `drawable/splash.xml` | The splash before Android 12; Android 12+ uses `windowSplashScreen*` in `styles.xml` |
| `AppIcon.appiconset`, `Splash.imageset` | iOS icon (default, dark, tinted) and launch image. |

## Build the debug APK

You need Node 22+, JDK 21 and the Android SDK with `platforms;android-36` and
`build-tools;36.0.0`. `ANDROID_HOME` and `JAVA_HOME` must point at them.

```bash
cd packages/mobile
npm ci
npx cap sync android
cd android
./gradlew :app:assembleDebug        # app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

The app needs an `https://` cezar in hosted mode. A Cloudflare quick tunnel is not enough: in the
M2 spike it passed the Basic challenge but delivered no live events. Debug builds also trust user-installed CAs, so a
local test gate with its own CA works on an emulator once that CA is installed there. Release
builds do not.

## Build a release

`mobile-release.yml` builds, signs and uploads both apps; [RELEASING-MOBILE.md](../../RELEASING-MOBILE.md)
is the step by step. Locally, with an upload keystore that never enters the repository (`*.jks` is ignored):

```bash
cd packages/mobile/android
export CEZAR_ANDROID_KEYSTORE=/path/to/upload.jks CEZAR_ANDROID_KEYSTORE_PASSWORD=… \
       CEZAR_ANDROID_KEY_ALIAS=upload CEZAR_ANDROID_KEY_PASSWORD=…
./gradlew -PcezarVersionName=0.1.0 :app:bundleRelease :app:assembleRelease
cd .. && node scripts/check-release.mjs --name 0.1.0 --signed
```

Without the four variables the release is unsigned. The version name comes from `-PcezarVersionName`
(else `package.json`) and the code from `scripts/release-version.mjs`. Release builds run R8 and
resource shrinking, and the debug-only trust of user CAs lives in `src/debug/`, so a release never
carries it; `check-release.mjs` proves both on the built APK.

## Build for iOS, on a Mac with Xcode

This path has not been run yet. Expect to fix compile errors the first time. Xcode 27 or later (App Store uploads need the iOS 27 SDK), an
iOS 17 or later simulator or iPhone.

```bash
cd packages/mobile
npm ci
npm run check                       # also fails when a Swift file is missing from the App target
npx cap sync ios
npx cap open ios                    # opens ios/App/App.xcodeproj
```

A new Swift file needs `npm run xcode:sync`, which adds it to the App target.

Xcode resolves Capacitor through Swift Package Manager (`ios/App/CapApp-SPM`), so there is no
`pod install`. Pick a team under Signing & Capabilities for the App target, choose a simulator or
your iPhone, and press Run.

## Checks

### Cockpit updates and Reload

The relay keeps one HTML shell per server in `BundleCache`, in addition to WebKit's per-server
`WKWebsiteDataStore`. A cold open paints the cached shell and revalidates once per proxy listener.
In iOS 0.1.1-rc.4 (10104), Reload could serve that shell again after the computer updated: the listener
had already used its revalidation attempt. Query-string cache busting and WebKit cache clearing
alone do not invalidate the separate native cache.

Reload navigations now request fresh HTML, and the proxy honors request cache directives before
reading its cache. Successful whole responses replace the cached shell. Failed attempts keep the
last good shell. Pairing keys, the proxy port and gate, cookies and website storage are preserved;
hashed assets keep their normal immutable caching. The cockpit checks connectivity before leaving
the working page and gives retry feedback. It never automatically reloads the stale banner.

This requires a new iOS binary for existing relay installs. A cockpit update supplies the button's
feedback but cannot change an already-installed native proxy. Until then, closing and reopening
the server starts a new listener and cache check; forgetting/re-pairing is unnecessary.

Focused browser coverage: `npx e2e run --config e2e.build-reload.config.ts --target webkit-phone`
and `--target desktop`. These browser runs complement Swift proxy tests; neither proves the last
distributed iOS binary in WKWebView. Record the installed build and device separately for that gate.

```bash
npm test                # connect-screen logic, node:test
npm run check           # plain classes must not name the framework; --selftest proves the check bites
npm run test:swift      # compiles the plain Swift classes for macOS and runs each suite in test/swift/
npm run typecheck:ios   # every iOS source against the Mac Catalyst SDK, with a Capacitor stub
cd android && ./gradlew :app:testDebugUnitTest   # JVM tests for the plain Java classes
```

Both need only the Command Line Tools, and neither proves an iOS build. `test:swift` proves the logic
of the plain classes on macOS; a source that imports UIKit is left out of it. `typecheck:ios` checks
every source against the real UIKit, WebKit and AVFoundation that Mac Catalyst ships, so it catches
wrong names and types there, but not iOS-only APIs, `Info.plist` or entitlements, and Capacitor is
a stub (`test/swift/stubs/Capacitor.swift`) copied from its 8.6 sources. Neither touches the real keychain.

The app needs iOS 17: each server gets its own `WKWebsiteDataStore(forIdentifier:)`, which is how
Forget this device ends a cached Basic answer (see `Shell/WebsiteData.swift`).

An emulator does not prove keychain, suspension or keyboard behaviour. Those need a real phone.
