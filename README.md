# GameStream

P2P-трансляции игр для своей компании. Браузер и приложение для Windows.

## Сборка
    npm install
    node build.js                      # app/index.html
    x86_64-w64-mingw32-g++ -O2 -static -std=c++17 native/audiocap.cpp -o app/audiocap.exe -lole32 -luuid
    cd app && npm install && npx electron-builder --win portable --x64

## Выпуск новой версии
1. Поднять `version` в `app/package.json`, собрать.
2. На GitHub: Releases → Draft a new release, тег вида `v1.4.0`, приложить `GameStream.exe` и `GameStream.html`, опубликовать.
3. Приложения со старой версией при запуске покажут кнопку «Скачать».

Данные ретранслятора в код и в сборку не входят: их вводят на экране входа.
