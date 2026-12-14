# Welcome to your Expo app 👋

This is an [Expo](https://expo.dev) project created with [`create-expo-app`](https://www.npmjs.com/package/create-expo-app).

## Get started

1. Install dependencies

   ```bash
   npm install
   ```

2. Start the app

   ```bash
   npx expo start
   ```

In the output, you'll find options to open the app in a

- [development build](https://docs.expo.dev/develop/development-builds/introduction/)
- [Android emulator](https://docs.expo.dev/workflow/android-studio-emulator/)
- [iOS simulator](https://docs.expo.dev/workflow/ios-simulator/)
- [Expo Go](https://expo.dev/go), a limited sandbox for trying out app development with Expo

You can start developing by editing the files inside the **src/app** directory. This project uses [file-based routing](https://docs.expo.dev/router/introduction).

## Get a fresh project

When you're ready, run:

```bash
npm run reset-project
```

This command will move the starter code to the **example** directory and create a blank **src/app** directory where you can start developing.

### Other setup steps

- To set up ESLint for linting, run `npx expo lint`, or follow our guide on ["Using ESLint and Prettier"](https://docs.expo.dev/guides/using-eslint/)
- If you'd like to set up unit testing, follow our guide on ["Unit Testing with Jest"](https://docs.expo.dev/develop/unit-testing/)
- Learn more about the TypeScript setup in this template in our guide on ["Using TypeScript"](https://docs.expo.dev/guides/typescript/)

## Learn more

To learn more about developing your project with Expo, look at the following resources:

- [Expo documentation](https://docs.expo.dev/): Learn fundamentals, or go into advanced topics with our [guides](https://docs.expo.dev/guides).
- [Learn Expo tutorial](https://docs.expo.dev/tutorial/introduction/): Follow a step-by-step tutorial where you'll create a project that runs on Android, iOS, and the web.

## Join the community

Join our community of developers creating universal apps.

- [Expo on GitHub](https://github.com/expo/expo): View our open source platform and contribute.
- [Discord community](https://chat.expo.dev): Chat with Expo users and ask questions.

## Cindy-Timer

Der Timer liegt in `src/app/cindy.tsx`. Die Dauer ist auf 1–60 Minuten einstellbar und
startet mit 20 Minuten. Während des Laufs wird die Anzeige nicht durch einen Countdown
von einem Zähler heruntergezählt, sondern aus einer festen Startzeit berechnet:

```text
verstrichene Zeit = accumulatedMs + (Date.now() - startedAt)
```

`accumulatedMs` enthält die Zeiten früherer Lauf-Abschnitte. Beim Pausieren wird der
aktuelle Wert gespeichert, beim Weiter wird `startedAt` neu gesetzt. Dadurch bleibt die
Zeit auch dann korrekt, wenn das Handy schläft oder die App kurz in den Hintergrund geht.

Für den Signalton bei gesperrtem Gerät werden beim Start absolute `DATE`-Trigger über
`expo-notifications` geplant: eine Benachrichtigung pro voller Minute und eine separate
Benachrichtigung am Ende. Letztere nutzt `finish.wav`, alle vorherigen `beep.wav`. Auf
Android laufen diese Signale über die eigenen Kanäle `cindy-minute` und `cindy-finish`
mit `AndroidImportance.MAX` und `AndroidAudioUsage.ALARM`. Bei geöffneter App spielt
`expo-audio` dieselben Dateien direkt ab; die 200-ms-Tick-Schleife löst das Minutensignal
aus und verhindert beim Zurückkehren aus dem Hintergrund ein doppeltes Finish-Signal.

Die benutzerdefinierten Sounds funktionieren nicht in Expo Go – dafür ist ein
Development Build oder der lokale-native Build nötig.

## Lokaler Android-Test (Windows)

Alle tooling-relevanten Daten liegen außerhalb des Repos unter `E:\Android`:

- SDK: `E:\Android\Sdk`
- AVDs: `E:\Android\avd`
- Gradle-Cache: `E:\Android\gradle-cache`
- JDK 17: `C:\Program Files\Microsoft\jdk-17.0.21.103-hotspot`

Die zugehörigen Benutzer-Umgebungsvariablen sind gesetzt. Nach dem Setzen ein neues
PowerShell-Fenster öffnen, damit sie sichtbar sind. In `E:\Android\gradle-cache\gradle.properties`
steht `android.cmakeVersion=3.31.6`. Das umgeht den Windows-Fehler „Filename longer than
260 characters“ mit dem älteren Ninja aus CMake 3.22.1.

Gerät per USB verbinden, USB-Debugging aktivieren und prüfen:

```powershell
& E:\Android\Sdk\platform-tools\adb.exe devices
```

Danach im Projektordner bauen und installieren:

```powershell
cd E:\projekt\PumpAndCode
npx expo run:android
```

Alternativ nur das APK bauen und direkt installieren:

```powershell
cd E:\projekt\PumpAndCode\android
.\gradlew.bat assembleDebug --no-daemon
& E:\Android\Sdk\platform-tools\adb.exe install -r ..\app\build\outputs\apk\debug\app-debug.apk
```

Für den Hintergrundtest: Timer starten, Display sperren und auf die Minutensignale
achten. Auf Android 12+ kann es nötig sein, exakte Alarme für die App zu erlauben, und
die Akku-Optimierung sollte für den Test deaktiviert sein.
