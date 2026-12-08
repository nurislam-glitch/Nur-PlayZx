Nur PlayZ PWA Fix Package
=========================

Included files:
1. manifest.json          - Valid Web App Manifest with 192x192 & 512x512 icons, types, sizes, screenshots, and shortcut.
2. sw.js                  - Service worker for caching and faster loading.
3. icon-192.png           - 192x192 PNG icon.
4. icon-512.png           - 512x512 PNG icon.
5. screenshot-mobile.png  - 720x1280 mobile screenshot.
6. screenshot-desktop.png - 1280x720 desktop screenshot.
7. starter-index.html     - Reference <head> and service worker registration snippet.

How to apply:
- Upload manifest.json, sw.js, icon-192.png, icon-512.png, screenshot-mobile.png, and screenshot-desktop.png to the root of your Nur-PlayZ GitHub repository (same folder as your index.html).
- In your existing index.html <head>, make sure you have:
  <link rel="manifest" href="./manifest.json">
- Before </body> in your existing index.html, make sure the service worker registration script is included.
- Replace icon-192.png, icon-512.png, screenshot-mobile.png, and screenshot-desktop.png with your real Nur PlayZ artwork/screenshots keeping the exact file names and dimensions (or update sizes in manifest.json to match).
