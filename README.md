# Timezone Switch

[English](README.md) · [Русский](README.ru.md) · [Deutsch](README.de.md)

Timezone Switch is a Windows x64 tray application for changing the system time zone by city. It includes an offline city catalog, favorites, recent choices and a configurable shortcut. The interface supports English and Russian.

## Install and run

Download a release from [GitHub Releases](https://github.com/IvanDuvanOFF/timezone-switch/releases). Both builds require the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).

- Run `TimezoneSwitch-<version>-Setup.exe` to install for the current user in `%LOCALAPPDATA%\Programs\Timezone Switch`. The installer offers to open the WebView2 page if the runtime is missing. Close the app before installing or uninstalling it.
- Run `TimezoneSwitch.exe` directly for the portable build. It needs no installer, but stores preferences in the user's application configuration directory and caches a WebView2 loader under `%LOCALAPPDATA%\local.timezone.switcher`. Optional autostart changes Windows startup settings.

To remove the installed build, use Windows installed apps or its uninstaller. Preferences are retained. For the portable build, exit the app and delete the EXE. Disable optional autostart in settings first if enabled. Both executables are unsigned.

## Use

Left-click the tray icon or press `Alt+Shift+T` to open the switcher. Type a city such as `Vilnius`, or enter `+2` or `+05:30` to list cities with that offset right now. Select a city with a click or use the arrow keys and `Enter` to apply its Windows time zone, including daylight saving rules. Press `Esc` to dismiss the panel. Use the tray menu for favorites, settings and exit. Windows permissions or automatic time-zone management can prevent or override a change.

Settings also include language, theme, notifications, autostart and shortcut. The last selected city is highlighted in color while its Windows zone remains current. Other cities with the same Windows zone show a check mark, even across countries. Equal UTC offsets alone do not qualify. The tray menu shows a dot on the right of the active city. An active city outside favorites appears separately without being added to favorites. Without a valid current city, no city is highlighted and no dot appears, although same-zone check marks remain.

By default, choosing a city also synchronizes the current user's Windows country or region with that city. This applies to new preferences and older preferences without the setting. Disable **Change the Windows region with the city** (Russian: **Менять регион Windows вместе с городом**) in settings to opt out. Region changes happen only when a city is selected, including a repeat selection. For example, selecting Narva and then Helsinki changes the region from Estonia to Finland even though they share a Windows time zone. Language, locale, formats and keyboard are unchanged.

If the time zone succeeds but the region cannot be changed or verified, the app reports the partial result and keeps the selected zone. Select the city again to retry. Some regions may be unsupported by Windows. If the zone change fails, the region is not changed.

A successful city selection from the tray keeps the hidden panel hidden and does not take focus. An error or partial success opens the panel with feedback and an explicit retry action. The app does not silently repeat the change.

## Build from source

On Windows x64, install Git, Node.js 24, Rust via rustup, PowerShell 7, MSYS2 and WebView2 Runtime. Internet access is needed for dependencies and packaging tools. Ensure `tar.exe` is on PATH. The included catalog does not require Python or a data download for a build.

In the MSYS2 UCRT64 shell, install the compiler and binary tools.

```bash
pacman -S --needed mingw-w64-ucrt-x86_64-gcc mingw-w64-ucrt-x86_64-binutils
```

Open PowerShell 7, add MSYS2's `ucrt64\bin` and Cargo's `bin` to PATH, then run the following from a clean checkout of the [repository](https://github.com/IvanDuvanOFF/timezone-switch). Adjust the MSYS2 path if installed elsewhere.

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

The portable build is `dist-native/<version>/TimezoneSwitch.exe` and the installer is `dist-native/<version>/TimezoneSwitch-<version>-Setup.exe`. The scripts default to the version in `package.json`. Pass the same `-Version 0.1.42` to all three scripts to use another version. The installer script downloads verified packaging tools and checks its embedded EXE against the portable build. The smoke check does not install the application.

For local checks after dependency preparation, run `npm.cmd run typecheck`, `./node_modules/.bin/vue-tsc.cmd --noEmit -p tsconfig.test.json`, `npm.cmd run test:unit`, `cargo fetch --locked --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-gnu`, `./tests/scripts/run-rust-tests.ps1` and `./tests/scripts/run-contracts.ps1` in PowerShell 7 from the repository root. The Rust wrapper uses the GNU toolchain and offline dependencies. The contract checks require the verified tool cache prepared by the build and installer scripts.

## CI and releases

[`ci.yaml`](.github/workflows/ci.yaml) builds and checks Windows x64 on pull requests targeting `master` and can be called by another workflow. [`cd.yaml`](.github/workflows/cd.yaml) calls CI once on a push to `master` and publishes the verified executables for that commit after a successful build. Only the release job has write permission.

The exact release version is `1.0.0` in `package.json`. The npm lock, Cargo manifest and lock, and Tauri configuration must stay synchronized. Before a new release, manually bump all six application version fields. A push to `master` uses that exact version for tag `vMAJOR.MINOR.PATCH`. The run number does not change it. An existing tag pointing elsewhere or conflicting release provenance stops publication. A matching draft retry checks existing asset digests and uploads only missing assets. A matching published retry checks asset names without replacing them. Live GitHub Actions and publication have not yet been verified.

## Data and licenses

The bundled catalog uses [GeoNames](https://www.geonames.org/) data and [Unicode CLDR](https://github.com/unicode-org/cldr) time-zone mappings. Source hashes are recorded in [import.json](src-tauri/catalog/import.json). GeoNames data is available under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The [Unicode license](src/Unicode-LICENSE.txt) is included. This repository does not currently state a license for the application itself.
