# Timezone Switch

[English](README.md) · [Русский](README.ru.md) · [Deutsch](README.de.md)

Timezone Switch — приложение для Windows x64 в системном трее, которое меняет системный часовой пояс по выбранному городу. В нём есть автономный каталог городов, избранное, список недавних городов и настраиваемое сочетание клавиш. Интерфейс поддерживает русский и английский языки.

## Установка и запуск

Скачайте выпуск на странице [GitHub Releases](https://github.com/IvanDuvanOFF/timezone-switch/releases). Для обеих сборок нужна среда [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).

- Запустите `TimezoneSwitch-<version>-Setup.exe`, чтобы установить приложение для текущего пользователя в `%LOCALAPPDATA%\Programs\Timezone Switch`. При отсутствии WebView2 установщик предложит открыть страницу среды. Перед установкой и удалением закройте приложение.
- Запустите `TimezoneSwitch.exe` напрямую для portable-версии. Установщик ей не нужен, однако настройки сохраняются в пользовательском каталоге конфигурации, а загрузчик WebView2 кэшируется в `%LOCALAPPDATA%\local.timezone.switcher`. При включении автозапуска меняются настройки запуска Windows.

Для удаления установленной версии используйте список установленных приложений Windows или программу удаления. Настройки сохраняются. Чтобы удалить portable-версию, выйдите из приложения и удалите EXE. Если автозапуск включён, сначала отключите его в настройках. Оба EXE не подписаны.

## Использование

Нажмите левой кнопкой на значок в трее или используйте `Alt+Shift+T`. Введите название города, например `Вильнюс`, или смещение `+2` либо `+05:30`, чтобы увидеть города с таким смещением сейчас. Нажмите на город или выберите его стрелками и нажмите `Enter`. Windows сразу применит часовой пояс города с учётом правил перехода на летнее время. Клавиша `Esc` скрывает панель. В меню трея доступны избранное, настройки и выход. В настройках можно изменить язык, тему, уведомления, автозапуск и сочетание клавиш. Права Windows или автоматическое управление часовым поясом могут не позволить изменить пояс или переопределить его.

## Сборка из исходников

В Windows x64 установите Git, Node.js 24, Rust через rustup, PowerShell 7, MSYS2 и WebView2 Runtime. Для зависимостей и инструментов упаковки нужен интернет. Убедитесь, что `tar.exe` доступен в PATH. Готовый каталог городов входит в репозиторий. Для сборки приложения не нужно устанавливать Python или скачивать базу городов.

В оболочке MSYS2 UCRT64 установите компилятор и бинарные инструменты.

```bash
pacman -S --needed mingw-w64-ucrt-x86_64-gcc mingw-w64-ucrt-x86_64-binutils
```

Откройте PowerShell 7, добавьте `ucrt64\bin` MSYS2 и `bin` Cargo в PATH и выполните команды в чистом клоне [репозитория](https://github.com/IvanDuvanOFF/timezone-switch). Если MSYS2 установлен в другом месте, измените путь.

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

Portable-файл находится в `dist-native/<version>/TimezoneSwitch.exe`, установщик — в `dist-native/<version>/TimezoneSwitch-<version>-Setup.exe`. По умолчанию сценарии используют версию из `package.json`. Чтобы выбрать другую версию, передайте всем трём сценариям одинаковый параметр `-Version 0.1.42`. Сценарий установщика загружает проверяемые инструменты упаковки и сверяет вложенный EXE с portable-сборкой. Сценарий `smoke.ps1` проверяет запуск приложения без установки.

## CI и выпуски

[`ci.yaml`](.github/workflows/ci.yaml) собирает и проверяет Windows x64 для pull request в `master` и может вызываться другим workflow. [`cd.yaml`](.github/workflows/cd.yaml) при push в `master` один раз вызывает CI и после успешной сборки публикует проверенные EXE для этого коммита. Право записи есть только у задачи публикации.

Тег имеет вид `vMAJOR.MINOR.PATCH`. К базовому номеру patch из `package.json` добавляется номер запуска CD. Неудачные запуски могут оставлять пропуски, а повтор сохраняет номер. Реальная работа GitHub Actions и публикация выпуска пока не проверены.

## Данные и лицензии

Встроенный каталог использует данные [GeoNames](https://www.geonames.org/) и сопоставления часовых поясов [Unicode CLDR](https://github.com/unicode-org/cldr). Хеши источников записаны в [import.json](src-tauri/catalog/import.json). Данные GeoNames доступны по лицензии [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). [Лицензия Unicode](src/Unicode-LICENSE.txt) включена в репозиторий. Лицензия самого приложения в репозитории пока не указана.
