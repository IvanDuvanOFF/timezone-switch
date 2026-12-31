# Timezone Switch

[English](README.md) · [Русский](README.ru.md) · [Deutsch](README.de.md)

Timezone Switch ist eine Anwendung für Windows x64 im Infobereich, die die Systemzeitzone anhand einer Stadt ändert. Sie enthält einen Offline-Städtekatalog, Favoriten, zuletzt gewählte Städte und eine einstellbare Tastenkombination. Die Oberfläche unterstützt Englisch und Russisch.

## Installation und Start

Laden Sie eine Version von [GitHub Releases](https://github.com/IvanDuvanOFF/timezone-switch/releases) herunter. Beide Varianten benötigen die [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).

- Starten Sie `TimezoneSwitch-<version>-Setup.exe`, um die Anwendung für den aktuellen Benutzer unter `%LOCALAPPDATA%\Programs\Timezone Switch` zu installieren. Falls WebView2 fehlt, bietet das Setup die entsprechende Webseite an. Beenden Sie die Anwendung vor der Installation oder Deinstallation.
- Starten Sie `TimezoneSwitch.exe` direkt für die portable Variante. Sie benötigt kein Setup, speichert aber Einstellungen im Benutzerkonfigurationsordner und einen WebView2-Loader unter `%LOCALAPPDATA%\local.timezone.switcher`. Der optionale Autostart ändert die Windows-Starteinstellungen.

Entfernen Sie die installierte Variante über die Windows-App-Liste oder ihr Deinstallationsprogramm. Die Einstellungen bleiben erhalten. Für die portable Variante beenden Sie die Anwendung und löschen die EXE. Deaktivieren Sie zuvor gegebenenfalls den Autostart in den Einstellungen. Beide EXE-Dateien sind unsigniert.

## Verwendung

Klicken Sie mit der linken Maustaste auf das Symbol im Infobereich oder drücken Sie `Alt+Shift+T`. Geben Sie einen Städtenamen wie `Vilnius` oder einen UTC-Versatz wie `+2` oder `+05:30` ein. Bei der Suche nach einem Versatz erscheinen Städte, für die er momentan gilt. Klicken Sie auf eine Stadt oder wählen Sie sie mit den Pfeiltasten und `Enter` aus, um ihre Windows-Zeitzone einschließlich der Sommerzeitregeln zu übernehmen. Mit `Esc` schließen Sie das Fenster. Das Menü im Infobereich enthält Favoriten, Einstellungen und Beenden. Windows-Berechtigungen oder die automatische Zeitzonenverwaltung können eine Änderung verhindern oder überschreiben.

In den Einstellungen stehen außerdem Sprache, Design, Benachrichtigungen, Autostart und Tastenkombination zur Verfügung. Die zuletzt gewählte Stadt ist farbig hervorgehoben, solange ihre Windows-Zeitzone aktuell ist. Andere Städte mit derselben Windows-Zeitzone erhalten ein Häkchen, auch wenn sie in anderen Ländern liegen. Ein gleicher UTC-Versatz allein genügt nicht. Im Menü des Infobereichs steht rechts neben der aktuellen Stadt ein Punkt. Ist sie kein Favorit, erscheint sie separat, ohne zu den Favoriten hinzugefügt zu werden. Ohne gültige aktuelle Stadt gibt es weder farbige Hervorhebung noch Punkt, die Häkchen für dieselbe Zeitzone bleiben jedoch bestehen.

Standardmäßig synchronisiert die Stadtauswahl auch das Windows-Land oder die Region des aktuellen Benutzers mit dem Land der Stadt. Das gilt für neue Einstellungen und für ältere Einstellungen ohne diese Option. Zum Ausschalten deaktivieren Sie **Change the Windows region with the city** (russisch **Менять регион Windows вместе с городом**) in den Einstellungen. Die Region wird nur bei der Stadtauswahl geändert, auch bei erneuter Auswahl. Beispielsweise wechselt sie bei Narva und anschließend Helsinki von Estland zu Finnland, obwohl beide dieselbe Windows-Zeitzone haben. Sprache, Systemgebietsschema, Formate und Tastatur bleiben unverändert.

Wenn die Zeitzone übernommen wurde, die Region aber nicht geändert oder überprüft werden kann, meldet die Anwendung das Teilergebnis und behält die gewählte Zeitzone bei. Wählen Sie die Stadt erneut, um es zu versuchen. Einige Regionen werden möglicherweise von Windows nicht unterstützt. Schlägt die Zeitzonenänderung fehl, bleibt die Region unverändert.

Bei erfolgreicher Stadtauswahl über das Infobereichsmenü bleibt das verborgene Fenster verborgen und nimmt keinen Fokus. Bei einem Fehler oder Teilerfolg öffnet es sich mit einer Meldung und einer ausdrücklichen Wiederholungsmöglichkeit. Die Anwendung wiederholt die Änderung nicht automatisch.

## Aus dem Quellcode erstellen

Installieren Sie unter Windows x64 Git, Node.js 24, Rust über rustup, PowerShell 7, MSYS2 und die WebView2 Runtime. Für Abhängigkeiten und Paketwerkzeuge ist Internetzugang erforderlich. Stellen Sie sicher, dass `tar.exe` im PATH liegt. Der enthaltene Katalog benötigt beim Build weder Python noch einen Datendownload.

Installieren Sie Compiler und Binärwerkzeuge in der MSYS2-UCRT64-Shell.

```bash
pacman -S --needed mingw-w64-ucrt-x86_64-gcc mingw-w64-ucrt-x86_64-binutils
```

Öffnen Sie PowerShell 7, fügen Sie `ucrt64\bin` von MSYS2 und `bin` von Cargo zum PATH hinzu und führen Sie die folgenden Befehle in einem frischen Klon des [Repositorys](https://github.com/IvanDuvanOFF/timezone-switch) aus. Passen Sie den MSYS2-Pfad bei Bedarf an.

```powershell
git clone https://github.com/IvanDuvanOFF/timezone-switch.git
cd timezone-switch
$env:PATH = "C:\msys64\ucrt64\bin;$env:USERPROFILE\.cargo\bin;$env:PATH"
rustup toolchain install stable-x86_64-pc-windows-gnu --profile minimal
npm.cmd ci
./scripts/build.ps1
./scripts/build-installer.ps1
./scripts/smoke.ps1
```

Die portable Datei liegt unter `dist-native/<version>/TimezoneSwitch.exe`, das Setup unter `dist-native/<version>/TimezoneSwitch-<version>-Setup.exe`. Standardmäßig verwenden die Skripte die Version aus `package.json`. Für eine andere Version übergeben Sie allen drei Skripten denselben Parameter `-Version 0.1.42`. Das Setup-Skript lädt überprüfte Paketwerkzeuge und vergleicht die enthaltene EXE mit dem portablen Build. Der Smoke-Test installiert die Anwendung nicht.

Für lokale Prüfungen führen Sie nach Vorbereitung der Abhängigkeiten in PowerShell 7 im Repository-Stamm `npm.cmd run typecheck`, `./node_modules/.bin/vue-tsc.cmd --noEmit -p tsconfig.test.json`, `npm.cmd run test:unit`, `cargo fetch --locked --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-gnu`, `./tests/scripts/run-rust-tests.ps1` und `./tests/scripts/run-contracts.ps1` aus. Der Rust-Wrapper verwendet die GNU-Toolchain und Offline-Abhängigkeiten. Die Vertragsprüfungen benötigen den durch Build- und Setup-Skripte vorbereiteten verifizierten Werkzeugcache.

## CI und Releases

[`ci.yaml`](.github/workflows/ci.yaml) erstellt und prüft Windows x64 für Pull Requests gegen `master` und kann von einem anderen Workflow aufgerufen werden. [`cd.yaml`](.github/workflows/cd.yaml) ruft CI bei einem Push auf `master` einmal auf und veröffentlicht nach erfolgreichem Build die geprüften EXE-Dateien für diesen Commit. Nur der Release-Job hat Schreibrechte.

Die genaue Release-Version in `package.json` ist `1.0.0`. Npm-Lockdatei, Cargo-Manifest und -Lockdatei sowie Tauri-Konfiguration müssen dieselbe Anwendungsversion tragen. Vor einem neuen Release sind alle sechs Versionsfelder der Anwendung manuell zu erhöhen. Ein Push auf `master` verwendet diese Version für den Tag `vMAJOR.MINOR.PATCH`. Die Laufnummer ändert sie nicht. Ein Tag auf einem anderen Commit oder eine abweichende Release-Herkunft stoppt die Veröffentlichung. Ein erneuter Lauf für einen passenden Entwurf prüft die Hashes vorhandener Dateien und lädt nur fehlende hoch. Bei einem veröffentlichten Release werden die Dateinamen geprüft und Dateien nicht ersetzt. GitHub Actions und die Veröffentlichung wurden noch nicht live überprüft.

## Daten und Lizenzen

Der enthaltene Katalog verwendet Daten von [GeoNames](https://www.geonames.org/) und Zeitzonenzuordnungen aus [Unicode CLDR](https://github.com/unicode-org/cldr). Die Quell-Hashes stehen in [import.json](src-tauri/catalog/import.json). GeoNames-Daten sind unter [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) verfügbar. Die [Unicode-Lizenz](src/Unicode-LICENSE.txt) liegt bei. Für die Anwendung selbst ist im Repository derzeit keine Lizenz angegeben.
