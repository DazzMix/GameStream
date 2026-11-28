# GameStream

P2P-трансляции игр для своей компании. Браузер и приложение для Windows.

## Скачать
Раздел **Releases**: `GameStream.exe` (Windows) или `GameStream.html` (браузер).

## Выпуск новой версии
1. Поднять `version` в `app/package.json`.
2. Actions → Release → Run workflow. Через несколько минут появится релиз.

## Сборка вручную (Linux)
    npm ci && node build.js
    x86_64-w64-mingw32-g++ -O2 -static -std=c++17 native/audiocap.cpp -o app/audiocap.exe -lole32 -luuid
    x86_64-w64-mingw32-g++ -O2 -static native/keywatch.cpp -o app/keywatch.exe -luser32
    cd app && npm install && npx electron-builder --win portable --x64

Данные ретранслятора в код и в сборку не входят: их вводят на экране входа.
