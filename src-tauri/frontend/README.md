Tauri embeds the folder in `frontendDist` into the app. bside needs none: every window shows a page
of the server in the app, `http://127.0.0.1:<port>`, and that server has `web/dist` in it already.
With `web/dist` here as well, each app would carry the web UI twice.
