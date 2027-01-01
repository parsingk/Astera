# For the reviewers

What the two stores ask to be told, in English, to be copied into their forms ([../mobile-release.md](../mobile-release.md)).

## App Review notes (App Store, 4000)

```text
Astera Mobile is a companion to the Astera app for PCs, a free and open source tool that runs AI coding agents on a developer's own computer. The mobile app connects directly to that PC over the local network or a VPN. There is no account and no server of ours, so there is no sign-in to give you.

HOW TO REVIEW WITHOUT A PC
On the first screen, tap "Look around without a PC". It opens a built-in example computer that runs inside the app and needs no network. Its screens are the ones a real PC would fill:
1. Jobs: open the Job that asks a question and answer it. Open the finished Jobs to read a report, code changes, an image and a video.
2. Sessions: open a conversation, send a message, answer a permission request, or start a new session.
3. Notifications: see what happened and what is waiting for an answer.
4. Settings: change language and appearance, read the privacy policy, and contact us.
In the example the agents' answers are prepared texts, and a line at the top of each tab says that it is an example.

WHAT IS DIFFERENT WITH A REAL PC
- The camera reads the QR code shown by the PC app, once, to pair. The version of the PC app that shows it is released together with this app.
- "App lock", the notification settings and "Check the connection" appear after pairing with a real PC: the example keeps nothing private, sends no notifications and has no connection.
- Notifications are made on the device from what the PC reports; no push service is used.
- The local network permission is used only to reach the paired PC.
- The background task looks now and then for a question that waits on the paired PC.
The attached video, taken on an iPhone, shows pairing with a PC and using the app after it.

NOT A REMOTE DESKTOP
The app does not show the PC's screen and does not control its mouse or keyboard. Its own screens show the progress, messages and results that the Astera app on the PC reports, and send the user's answers back. It connects only to a PC the user has paired by approving it on that PC. A VPN is optional, for a user who is away from the PC's network.

NO VPN FUNCTIONALITY
The app is not a VPN and has no VPN feature. It does not use the NetworkExtension framework, has no VPN entitlement, does not install or start a VPN, and does not route or inspect the traffic of the device or of other apps. It collects no information through a VPN and shares none with anyone. The word "VPN" appears in the app and its description only because a user who is away from the PC's network can reach the PC through a separate VPN app of their own. The app reads from iOS whether the current network is Wi-Fi, mobile data or a VPN, to show it on the screen and to connect again when the network changes. This is not stored or sent to anyone.

AI CONTENT
The app does not generate content or call an AI service itself. It shows the work of agents the user installed and signed in to on their own PC. "Contact us" in the settings is where a problem can be reported.
```

## A question to App Review before the first submission

```text
Hello,

Our app, Astera Mobile, is a companion to a free desktop app. It connects directly to the user's own PC and has no account and no server, so we cannot provide a demo account.

For review we have built a full example into the app. On the first screen, "Look around without a PC" opens an example computer inside the app, where Jobs, conversations, answers and results can be tried without a network. App lock, notifications and the connection check need a real PC. The same button is available to every user in the released app. We will also attach a video of pairing with a real PC.

Guideline 2.1(a) mentions a built-in demo mode with prior approval by Apple. Is this example acceptable for review, or do you need anything else from us?

Thank you.
```

## A reply to App Review about VPN

Apple's automated check asks this of an app whose texts name a VPN (2027-01-02, build 3).

```text
Hello,

Astera Mobile does not have VPN features.

The app does not use the NetworkExtension framework, has no Network Extensions or Personal VPN entitlement, and does not install, configure or start a VPN. It does not route, inspect or filter the traffic of the device or of other apps. It only opens an encrypted TLS connection to the user's own PC, which the user has paired by scanning a QR code.

The word "VPN" appears in the app and its description because the app connects over whatever network the device is already on. A user who is away from the PC's network can reach the PC through a separate VPN app of their own choice. That VPN is not part of our app and is not provided by us. The app reads from iOS whether the current network is Wi-Fi, mobile data or a VPN, to show it on the screen and to connect again when the network changes. This is not stored or sent to anyone.

Answers to your questions:
1. What user information is the app collecting using VPN? None.
2. For what purposes is this information collected? None, because no information is collected.
3. Will the data be shared with any third parties? No. There is no such data, and we have no server that could receive or store it.

We have added this clarification to the App Review Information section.

Thank you.
```

## Sign-in details (Google Play)

```text
No sign-in is needed. On the first screen, tap "Look around without a PC". It opens a built-in example that works offline and can be used any number of times. Jobs, sessions, notifications, results, images, videos and settings can all be reviewed with it. App lock, system notifications and the connection check appear only after pairing with the user's own PC, by a QR code shown in the free Astera desktop app. The video in the foreground service declaration shows this.
```

## Foreground service: connectedDevice (Google Play)

Use: **Continuous data transfer to an external device**. The video shows pairing, the app being left, a question arriving as a notification, and the answer.

```text
The user pairs the app with their own PC by scanning a QR code. The service keeps the direct, encrypted network connection to that PC while the app is not on the screen, so that the user is told at once when an AI coding agent on the PC asks a question or finishes its work.

The user turns it on or off in Settings with "While the screen is off", and Android shows a notification for as long as it runs. It does not run when no PC is paired.

If the system delayed or stopped the work, a question from the agent would reach the user late, and the work on the PC would stand still until they opened the app.
```
