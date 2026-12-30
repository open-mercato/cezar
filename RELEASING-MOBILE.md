# Releasing the mobile apps

The exact steps to put CezarBot, the cezar phone app (`packages/mobile`), on Google Play and the App Store. Everything
that can be built is in the repository; what is left needs an account, a secret or a decision that only
the owner can make. Each step says where it is done.

| Piece | Where |
| --- | --- |
| Release build, signing, version | `packages/mobile/android/app/build.gradle`, `packages/mobile/scripts/release-version.mjs` |
| Release check (version, signature, no debug code, cleartext only to loopback) | `packages/mobile/scripts/check-release.mjs` |
| CI on mobile PRs | `.github/workflows/mobile-check.yml` |
| Signed builds and uploads | `.github/workflows/mobile-release.yml` |
| Listing text, Data safety, App Privacy, age rating, reviewer notes | `packages/mobile/store/*.md` |
| Screenshots, feature graphic, Play icon | `packages/mobile/store/screenshots/`, `packages/mobile/store/graphics/` |
| Published privacy policy | https://openmercatocloud.com/privacy (same as the existing relay terms setup) |
| Internal mobile privacy draft | `packages/mobile/store/privacy-policy.md` → `privacy-policy.html`; not the published legal policy |
| Reviewer demo server | `packages/mobile/demo/` |

## Versions

The app has its own version, `packages/mobile/package.json`. `release-version.mjs` turns it into:

| | Example `0.1.0` | Example `0.2.0-rc.3` |
| --- | --- | --- |
| Android `versionName` | `0.1.0` | `0.2.0-rc.3` |
| Android `versionCode`, iOS `CFBundleVersion` | `10099` | `20003` |
| iOS `CFBundleShortVersionString` | `0.1.0` | `0.2.0` |

For production `0.1.2`, both `package.json` and its lockfile record `0.1.2`. The Android version code
and iOS build number are **10299**, above every earlier upload (the highest is `0.1.1`, **10199**; the
TestFlight builds `0.1.1-rc.5`…`rc.7` are 10105–10107); the iOS marketing version is `0.1.2`. Confirm in
both consoles that no equal or higher build has already been uploaded.

Code = major × 1 000 000 + minor × 10 000 + patch × 100 + (rc number, or 99 for the final release), so
every rc sorts below its release and both stores accept each upload as newer. Minor and patch stay
below 100, rc numbers run 1 to 98.

To release: bump `packages/mobile/package.json` in a PR, merge it, then a maintainer pushes the tag on
that commit: `git tag mobile-v0.1.0 && git push origin mobile-v0.1.0`. The workflow refuses a tag that
does not match `package.json` apart from an `-rc.N` suffix. A manual run (**Actions > Mobile release >
Run workflow**) releases what `package.json` says.

## 1. Accounts (once)

1. **Google Play Console** developer account, as an organization: https://play.google.com/console/signup.
   USD 25 once. An organization account needs a D-U-N-S number and verification, which takes days.
   A personal account created after November 2023 must also run a closed test with at least 12
   testers for 14 days before it can publish to production; an organization account does not.
2. **Apple Developer Program**, as an organization: https://developer.apple.com/programs/enroll/.
   USD 99 a year, D-U-N-S number required.
3. **Firebase project** (optional, for Android notifications while the app is closed):
   https://console.firebase.google.com, add an Android app with package `com.openmercato.cezar.mobile`,
   download `google-services.json`. Without it the app notifies only while open. The relay then also
   needs its own `FCM_SERVICE_ACCOUNT_JSON` and `GRANT_SEAL_KEY` (`packages/mobile/README.md`, "Turning on
   real delivery").
4. **Existing privacy policy URL**, see [step 5](#5-privacy-policy); no new hosting is required.
5. **A small VPS and a DNS name** for the reviewer demo, see [step 6](#6-reviewer-demo).

## 2. Android, once

### 2.1 The upload key

Play App Signing keeps the key that signs what users install. You keep only an **upload key**, which
Google can reset if it is lost. Create it on your own machine, never in the repository (`*.jks` is
ignored there anyway):

```bash
keytool -genkeypair -v -keystore cezar-upload.jks -alias upload \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Open Mercato, O=Open Mercato"
base64 -i cezar-upload.jks | pbcopy        # macOS; Linux: base64 -w0 cezar-upload.jks
```

Keep the `.jks` file and both passwords in the team password manager.

### 2.2 The app in Play Console

1. **Create app**: name `CezarBot`, default language English (United States), App, Free. Accept the
   declarations.
2. **Policy and programs > App content**, every item:
   - Privacy policy: the URL from step 5.
   - App access: **All or some functionality is restricted**, add the instructions from
     `packages/mobile/store/reviewer-notes.md` ("Play Console: App access").
   - Ads: No. Content rating: answers in `store/age-rating.md`. Target audience: 18 and over.
   - Data safety: answers in `store/data-safety.md`.
   - News app, government app, financial features, health: No / none.
3. **Grow > Store presence > Main store listing**: text from `store/listing.md`; app icon
   `store/graphics/play-icon-512.png`; feature graphic `store/graphics/feature-graphic.png`; phone
   screenshots `store/screenshots/android/phone/*.png`. Category: Tools. Contact email.
4. **Setup > App signing**: leave **Use Google-generated key** (the default for a new app).

### 2.3 The service account for uploads

1. In Google Cloud (https://console.cloud.google.com), pick or create a project, enable the **Google
   Play Android Developer API**, create a service account and add a JSON key. Download the JSON.
2. In Play Console, **Users and permissions > Invite new users**: the service account's email. Under
   **App permissions** add `CezarBot` with **Release to testing tracks** and **Manage testing track
   releases** (nothing else).

### 2.4 GitHub secrets

Repository **Settings > Environments > mobile-release > Add environment secret** (not a repository
secret, which an edited workflow on any branch can read). The environment needs required reviewers:

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | The base64 of `cezar-upload.jks` from 2.1 |
| `ANDROID_KEYSTORE_PASSWORD` | The keystore password |
| `ANDROID_KEY_ALIAS` | `upload` |
| `ANDROID_KEY_PASSWORD` | The key password (same as the keystore's if you pressed Enter) |
| `PLAY_SERVICE_ACCOUNT_JSON` | The whole JSON key file from 2.3 |
| `GOOGLE_SERVICES_JSON` | Optional: the whole `google-services.json` from Firebase |

### 2.5 The first upload

Google only accepts API uploads once the app exists, and a new app's first release must be a draft.

1. **Actions > Mobile release > Run workflow**: Android on, iOS off, `dry_run` off, `play_status`
   **draft**. The run signs the AAB and APK, checks them, attaches the APK to a **draft** GitHub
   Release `mobile-v0.1.0`, and creates a draft release on Play's **internal testing** track.
2. Play Console > **Test and release > Testing > Internal testing**: add a tester list (your own Google
   account), open the draft release, **Review release > Start rollout**. Rolling it out also enrolls the
   app in Play App Signing with the key from 2.1 as its upload key.
3. Install from the tester link on a real phone and run the [checklist](#7-store-review-checklist).
4. From then on, tags and manual runs use `play_status` **completed**, which rolls out to internal
   testing directly. Promote a tested build to closed, open or production testing in Play Console.

The APK on the GitHub Release is signed with the **upload** key, so it cannot update a Play install, or
be updated by one. Say that wherever the APK is linked. Publish the draft GitHub Release by hand.

## 3. iOS, once

1. **Identifier**: https://developer.apple.com/account/resources/identifiers > **+** > App IDs > App,
   explicit bundle ID `com.openmercato.cezar.mobile`, description `cezar`. Tick **Push Notifications**:
   the app's `App.entitlements` asks for `aps-environment`, and signing fails without it.
2. **App record**: App Store Connect > **Apps > + > New App**: iOS, name `CezarBot` (if taken, `CezarBot:
   coding agents`), primary language English (U.S.), the bundle ID above, SKU `cezar-mobile`, full
   access.
3. **API key**: App Store Connect > **Users and Access > Integrations > App Store Connect API > Team
   Keys > +**, access **Admin** (automatic signing creates the cloud-managed distribution certificate
   and profile, which needs Admin). Download the `.p8` once. Note the **Key ID** and the **Issuer ID**
   above the table.
4. **Team ID**: https://developer.apple.com/account > Membership details.
5. **1Password**: in the vault `cezar-release`, item `app-store-connect` with `private-key` (the whole
   `.p8` file, including the BEGIN and END lines), `key-id` and `issuer-id`, and `team-id` in item
   `apple-notarization`. Copy them into the 1Password Environment
   `cezar-desktop-release` as well: the iOS job reads that copy through the `desktop-release`
   environment ([docs/desktop-release.md](docs/desktop-release.md#credential-broker)), so it waits for
   that environment's reviewer.
6. **Xcode**: App Store Connect accepts only builds made with the **iOS 27 SDK or later, from Xcode 27
   or later** (ITMS-90725; enforced from April 2027). Both iOS jobs, mobile-release's archive and
   mobile-check's simulator build, run on the `xcode-27` runner image (`macos-latest` and `macos-26`
   stop at Xcode 26.x) and select the newest released Xcode 27+ with
   `packages/mobile/scripts/select-xcode.sh`, which fails early if the image has none. The release job
   logs `xcodebuild -version` and the SDK, and fails unless the archive's `DTSDKName` is `iphoneos27`
   or later. When Apple raises the minimum, bump the runner label and the `27` in both workflows. A
   local build for upload needs Xcode 27 or later too.
7. **First TestFlight build**: **Run workflow** with iOS on. It archives on a macOS runner with
   automatic signing, exports an `.ipa` (kept as a run artifact) and uploads it with `altool`.
   mobile-check's iOS leg already compiles the app for the simulator on every change, so a failure
   here is signing, provisioning or upload, not Swift.
   Automatic signing archives with a development profile first, and Apple creates none for a team
   with no devices (`Your team has no devices from which to generate a provisioning profile`).
   Register one iPhone or iPad under **Devices > +** in Certificates, Identifiers & Profiles. Its
   UDID: connect it to a Mac, open it in Finder and click the line under its name until the UDID
   shows (right-click to copy).
8. In App Store Connect > **TestFlight**: answer **export compliance** (see `store/data-safety.md`),
   add yourself as an internal tester, install through the TestFlight app and run the checklist.
9. **App Store tab**: App Privacy (`store/data-safety.md`), Age Rating (`store/age-rating.md`), the
   listing (`store/listing.md`), screenshots `store/screenshots/ios/iphone-6.9/` (also 6.5" and
   `ipad-13/`; the app targets iPad too), privacy policy URL, support URL, and **App Review
   Information** from `store/reviewer-notes.md`. Then **Add for Review**.

## 4. Every release

1. Bump `packages/mobile/package.json`, merge, tag `mobile-vX.Y.Z` (or `-rc.N`).
2. Watch **Actions > Mobile release**. Every skipped step says why in a notice.
3. Android: test the internal build, then promote it in Play Console. iOS: test in TestFlight, then
   submit the build for review.
4. Publish the draft GitHub Release.

## 5. Privacy policy

Both stores, and Apple's guideline 5.1.1 inside the app too, need a public privacy policy URL.

Use **https://openmercatocloud.com/privacy** in both store consoles and for every privacy-policy
link in the mobile app. This is the exact URL already used by the relay terms sheet
(`packages/mobile/connect/screens.js`) and the cockpit's shared `RELAY_TERMS`
(`packages/contract/src/phones.ts`). The connect-screen footer and `store/listing.md` use it too.
An unauthenticated HTTPS GET returned HTTP 200 at that exact URL on 2026-11-16.

No new privacy page, cezar.run route or docs-site deployment is required. Do not copy, replace or
rewrite the externally hosted legal text as part of this release. Before submission, verify it
still loads without a login:

```bash
curl --fail --location --max-time 30 https://openmercatocloud.com/privacy -o /tmp/cezar-published-privacy.html
```

`packages/mobile/store/privacy-policy.md` and its generated HTML remain an **internal technical
draft** describing iOS and Android behavior, with unconfirmed facts marked for the owner. They are
not the published policy and must not be staged or uploaded as its replacement. The local
renderer and its `--final` guard are review tools, not prerequisites for publishing this release.
Do not treat either the internal draft or selecting a working URL as approval of legal facts or
the store's privacy declarations.

### Production 0.1.1 submission blockers

For PR #2261, the user explicitly approved legal/provider coverage under the existing Open Mercato
privacy policy on 2026-11-16: **"Legal: I confirm coverage"**. Coverage is no longer a release blocker.
The externally hosted legal text stays unchanged, and the internal draft's placeholders remain
internal review notes rather than additional release gates.

Status on 2026-11-17:

- **Export sign-off — done:** the owner approved **worldwide except France**, the published
  standard-encryption route and `ITSAppUsesNonExemptEncryption = false`, now set in
  `packages/mobile/ios/App/App/Info.plist`
  ([worksheet](packages/mobile/store/export-compliance.md)). The owner applies the no-France
  availability in App Store Connect.
- **Signing/TestFlight — proven:** `Mobile release` signed and uploaded builds 10099 and 10101–10104
  (latest run 43825027385, 2026-11-16). `0.1.1` is build `10199`, above all of them.
- **App Privacy — decided:** Device ID and Email Address are declared collected, **linked**, not
  tracking, for app functionality, in both `store/data-safety.md` and `PrivacyInfo.xcprivacy`.
- **Store QA — before submission, not before merge:** deploy the reviewer demo (§ 6) and put its
  domain in the review notes; run the real-device checklist below on the 0.1.1 TestFlight build,
  including production APNs delivery and the privacy link; enter reviewer credentials, App Review
  contact and copyright in App Store Connect. Android forms and Firebase apply only to an Android
  submission (not this round).

### Production 0.1.2

`0.1.2` (build **10299**) ships the Android reload fix merged after `0.1.1`: one Refresh loads a new
cockpit build instead of the copy the app kept for the session (#2618; iOS has had it since `0.1.1`,
#2263), plus the Your cezars screen (#2340), the black-screen guard (#2362) and the badge fixes (#2361). Checked on 2026-12-07 against
`0.1.1` (`0f3bc7d73`): no new SDK, dependency, permission, entitlement, `Info.plist`/`PrivacyInfo`
key or network destination (the new probes and badge refresh reach only the user's own paired cezars,
over the relay or direct link already declared), so `store/data-safety.md`, App Privacy and
`store/export-compliance.md` carry over unchanged.

As of 2026-12-07, Android signing and Play secrets (§ 2.4) are not set in the repository, so a tag builds an **unsigned**
Android release as a run artifact only: no Play upload and no draft GitHub Release (that release is
created by the signed Android job). iOS uploads to TestFlight once 1Password is set up (§ 3).

## 6. Reviewer demo

Both stores must be able to use the app without our help. `packages/mobile/demo/README.md` sets up a
dry-run cezar on a small VPS, reset every night, with credentials a reviewer types into the app. Follow
it, then paste the URL and the credentials into Play Console (App access) and App Store Connect (App
Review Information > Sign-in required), as `store/reviewer-notes.md` shows.

## 7. Store review checklist

Before every submission, on a real phone with the store build (internal testing or TestFlight):

- [ ] Fresh install opens the connect screen; no crash on Android 7 (API 24) and the newest Android, and
      on the oldest supported iOS.
- [ ] Pair by QR code with a real cezar, and by typed code; the Manager opens.
- [ ] Add the demo server directly with the reviewer credentials from `store/reviewer-notes.md`, exactly
      as a reviewer would, and reach the Manager.
- [ ] Notifications: turn the switch on, leave the app, make cezar need you; the notification arrives
      (closed-app delivery only with Firebase).
- [ ] App lock on and off; Forget a server, and pair it again.
- [ ] Deny the camera: typed code still works. Deny notifications: nothing breaks.
- [ ] No debug UI, test server or placeholder text anywhere. `check-release.mjs` passed in the run.
- [ ] Listing, screenshots and description match this build (no feature it lacks, e.g. iOS pairing).
- [ ] Privacy policy URL loads without login and matches the build (Firebase, push, iOS).
- [ ] Data safety and App Privacy still match `store/data-safety.md`; nothing new was added (SDK,
      permission, network call).
- [ ] Demo server is up (`curl -fsS https://<demo-host>/api/v1/health` with the credentials) and was
      reset in the last 24 hours; credentials in both consoles are current.
- [ ] Content rating and target audience answered; iOS export rationale approved and answers recorded
      using `packages/mobile/store/export-compliance.md`; final archive matches its inventory.
- [ ] After explicit approval, verify App Store availability implements the launch plan **worldwide
      except France** (within Apple's supported/lawful markets); retain the selection evidence. Do
      not declare France unavailable while it remains selected. Reassess before adding France.
- [ ] Version code and build number higher than every earlier upload (`release-version.mjs` does this
      as long as the version in `package.json` went up).
- [ ] Reviewer notes mention the relay, both pairing methods and the demo access.

Common rejections to pre-empt: **Apple 2.1** (reviewer could not sign in: demo down or wrong
credentials), **Apple 4.2** (minimum functionality: the notes explain the native parts, QR pairing,
keychain sign-in, end-to-end encrypted relay, notifications and app lock), **Apple 5.1.1** (privacy link
dead because the page is not hosted yet), **Play "App access"** (instructions missing), **Play Data safety mismatch** (an SDK
added since the form was filled).
