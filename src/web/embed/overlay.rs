use serde::Serialize;

use super::svg::EmbedTheme;

/// Minimal, sanitized player payload pushed over `/embed/stream` for the OBS overlay.
/// Deliberately omits Spotify devices, queue items, private playlist contexts, and friend data.
#[derive(Debug, Clone, Serialize)]
pub struct EmbedOverlayEvent {
    pub playing: bool,
    pub paused: bool,
    pub idle: bool,
    pub track_name: String,
    pub artist_name: String,
    pub album_name: Option<String>,
    pub cover_data_uri: Option<String>,
    pub accent: String,
    pub position_ms: i64,
    pub duration_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Copy)]
pub struct OverlayRenderOptions {
    pub theme: EmbedTheme,
    pub compact: bool,
    pub align_right: bool,
    pub hide_idle: bool,
    /// Where the page gets the player from.
    pub stream_path: &'static str,
}

pub fn render_overlay_html(opts: OverlayRenderOptions) -> String {
    let is_light = opts.theme == EmbedTheme::Light;
    let body_class = format!(
        "{}{}{}",
        if is_light {
            "theme-light"
        } else {
            "theme-dark"
        },
        if opts.compact { " is-compact" } else { "" },
        if opts.align_right { " align-right" } else { "" },
    );
    let hide_idle_js = if opts.hide_idle { "true" } else { "false" };
    let stream_path = opts.stream_path;

    format!(
        r##"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>bside Now Playing Overlay</title>
  <style>
    :root {{
      --accent: #e88b5a;
      --card-bg: rgba(9, 9, 11, 0.88);
      --card-border: rgba(255, 255, 255, 0.12);
      --ink-primary: #ffffff;
      --ink-secondary: #b3b3bd;
      --ink-muted: #848494;
      --track-bg: rgba(255, 255, 255, 0.14);
      --art-bg: #15151a;
      --shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
    }}
    body.theme-light {{
      --card-bg: rgba(255, 255, 255, 0.92);
      --card-border: rgba(9, 9, 11, 0.12);
      --ink-primary: #09090b;
      --ink-secondary: #52525b;
      --ink-muted: #71717a;
      --track-bg: rgba(9, 9, 11, 0.12);
      --art-bg: #f4f4f5;
      --shadow: 0 12px 30px rgba(9, 9, 11, 0.16);
    }}
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    html, body {{
      background: transparent;
      overflow: hidden;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Inter", Roboto, Helvetica, Arial, sans-serif;
      -webkit-font-smoothing: antialiased;
    }}
    body {{
      display: flex;
      align-items: flex-start;
      padding: 12px;
    }}
    body.align-right {{
      justify-content: flex-end;
    }}
    .card {{
      position: relative;
      display: flex;
      align-items: center;
      gap: 14px;
      width: 400px;
      max-width: calc(100vw - 24px);
      padding: 13px 15px;
      border-radius: 14px;
      background: var(--card-bg);
      border: 1px solid var(--card-border);
      box-shadow: var(--shadow);
      overflow: hidden;
      backdrop-filter: blur(12px);
      transition: opacity 280ms ease, transform 280ms cubic-bezier(0.22, 1, 0.36, 1);
    }}
    body.is-compact .card {{
      width: 312px;
      padding: 10px 12px;
      gap: 11px;
      border-radius: 12px;
    }}
    .card.is-hidden {{
      opacity: 0;
      transform: translateY(8px);
      pointer-events: none;
    }}
    .glow {{
      position: absolute;
      inset: 0;
      pointer-events: none;
      background: radial-gradient(circle at 12% 50%, color-mix(in srgb, var(--accent) 26%, transparent), transparent 68%);
      transition: background 400ms ease;
    }}
    .cover {{
      position: relative;
      z-index: 1;
      width: 64px;
      height: 64px;
      flex-shrink: 0;
      border-radius: 9px;
      background: var(--art-bg);
      border: 1px solid var(--card-border);
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
    }}
    body.is-compact .cover {{
      width: 46px;
      height: 46px;
      border-radius: 7px;
    }}
    .cover img {{
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: none;
    }}
    .cover img.loaded {{
      display: block;
    }}
    .cover-placeholder {{
      width: 24px;
      height: 24px;
      border-radius: 999px;
      border: 2px solid var(--accent);
      opacity: 0.65;
    }}
    .meta {{
      position: relative;
      z-index: 1;
      min-width: 0;
      flex: 1;
    }}
    .top-row {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 4px;
    }}
    body.is-compact .top-row {{
      display: none;
    }}
    .status {{
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      font-weight: 600;
      color: var(--ink-muted);
    }}
    .status.is-live {{
      color: var(--accent);
    }}
    .eq {{
      display: inline-flex;
      align-items: flex-end;
      gap: 2px;
      height: 10px;
    }}
    .eq span {{
      display: block;
      width: 2.5px;
      height: 10px;
      border-radius: 1.5px;
      background: var(--accent);
      transform-origin: bottom;
      opacity: 0.55;
      transform: scaleY(0.45);
    }}
    .status.is-live .eq span {{
      opacity: 1;
    }}
    .status.is-live .eq span:nth-child(1) {{ animation: eq1 0.85s ease-in-out infinite; }}
    .status.is-live .eq span:nth-child(2) {{ animation: eq2 0.72s ease-in-out infinite 0.14s; }}
    .status.is-live .eq span:nth-child(3) {{ animation: eq3 0.94s ease-in-out infinite 0.28s; }}
    @keyframes eq1 {{ 0%, 100% {{ transform: scaleY(0.30); }} 50% {{ transform: scaleY(0.96); }} }}
    @keyframes eq2 {{ 0%, 100% {{ transform: scaleY(0.94); }} 50% {{ transform: scaleY(0.28); }} }}
    @keyframes eq3 {{ 0%, 100% {{ transform: scaleY(0.42); }} 50% {{ transform: scaleY(0.88); }} }}
    .brand {{
      font-size: 10.5px;
      font-weight: 600;
      color: var(--ink-muted);
      opacity: 0.78;
    }}
    .title {{
      font-size: 15px;
      font-weight: 700;
      letter-spacing: -0.015em;
      color: var(--ink-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }}
    body.is-compact .title {{
      font-size: 13.5px;
    }}
    .artist {{
      margin-top: 2px;
      font-size: 12px;
      color: var(--ink-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }}
    body.is-compact .artist {{
      font-size: 11.5px;
    }}
    .progress-wrap {{
      margin-top: 9px;
      display: flex;
      align-items: center;
      gap: 9px;
    }}
    body.is-compact .progress-wrap {{
      margin-top: 6px;
    }}
    .progress-track {{
      flex: 1;
      height: 3.5px;
      border-radius: 999px;
      background: var(--track-bg);
      overflow: hidden;
    }}
    .progress-fill {{
      height: 100%;
      width: 0%;
      border-radius: 999px;
      background: var(--accent);
      transition: width 220ms linear;
    }}
    .time {{
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-variant-numeric: tabular-nums;
      font-size: 10.5px;
      color: var(--ink-muted);
      flex-shrink: 0;
    }}
    body.is-compact .time {{
      display: none;
    }}
  </style>
</head>
<body class="{body_class}">
  <div id="card" class="card">
    <div class="glow"></div>
    <div class="cover">
      <img id="cover-img" alt="" />
      <div id="cover-placeholder" class="cover-placeholder"></div>
    </div>
    <div class="meta">
      <div class="top-row">
        <div id="status" class="status">
          <span class="eq"><span></span><span></span><span></span></span>
          <span id="status-label">Connecting…</span>
        </div>
        <span class="brand">bside</span>
      </div>
      <div id="title" class="title">Waiting for playback…</div>
      <div id="artist" class="artist">Spotify</div>
      <div id="progress-wrap" class="progress-wrap" style="display:none;">
        <div class="progress-track"><div id="progress-fill" class="progress-fill"></div></div>
        <div id="time" class="time">0:00 / 0:00</div>
      </div>
    </div>
  </div>
  <script>
    (function () {{
      var hideIdle = {hide_idle_js};
      var card = document.getElementById('card');
      var coverImg = document.getElementById('cover-img');
      var coverPlaceholder = document.getElementById('cover-placeholder');
      var statusEl = document.getElementById('status');
      var statusLabel = document.getElementById('status-label');
      var titleEl = document.getElementById('title');
      var artistEl = document.getElementById('artist');
      var progressWrap = document.getElementById('progress-wrap');
      var progressFill = document.getElementById('progress-fill');
      var timeEl = document.getElementById('time');

      var latest = null;
      var receivedAt = Date.now();

      function fmtMs(ms) {{
        if (!ms || ms < 0) return '0:00';
        var total = Math.floor(ms / 1000);
        var mins = Math.floor(total / 60);
        var secs = total % 60;
        return mins + ':' + (secs < 10 ? '0' : '') + secs;
      }}

      function renderProgress() {{
        if (!latest || latest.idle || !latest.duration_ms) {{
          progressWrap.style.display = 'none';
          return;
        }}
        var elapsed = latest.playing ? Math.max(0, Date.now() - receivedAt) : 0;
        var pos = Math.min(latest.duration_ms, Math.max(0, (latest.position_ms || 0) + elapsed));
        var pct = Math.max(0, Math.min(100, (pos / latest.duration_ms) * 100));
        progressWrap.style.display = 'flex';
        progressFill.style.width = pct.toFixed(2) + '%';
        timeEl.textContent = fmtMs(pos) + ' / ' + fmtMs(latest.duration_ms);
      }}

      function applyState(data) {{
        latest = data;
        receivedAt = Date.now();
        if (data.accent) {{
          document.documentElement.style.setProperty('--accent', data.accent);
        }}
        var isHidden = hideIdle && (data.idle || (!data.playing && !data.paused));
        card.classList.toggle('is-hidden', isHidden);

        statusEl.classList.toggle('is-live', Boolean(data.playing));
        statusLabel.textContent = data.playing ? 'Now playing' : data.paused ? 'Paused' : 'Not playing';
        titleEl.textContent = data.track_name || 'Not playing';
        artistEl.textContent = data.artist_name || 'Spotify';

        if (data.cover_data_uri && data.cover_data_uri.indexOf('data:image/') === 0) {{
          coverImg.src = data.cover_data_uri;
          coverImg.classList.add('loaded');
          coverPlaceholder.style.display = 'none';
        }} else {{
          coverImg.removeAttribute('src');
          coverImg.classList.remove('loaded');
          coverPlaceholder.style.display = 'block';
        }}
        renderProgress();
      }}

      function connect() {{
        var es = new EventSource('{stream_path}');
        es.addEventListener('now_playing', function (ev) {{
          try {{
            applyState(JSON.parse(ev.data));
          }} catch (_) {{}}
        }});
        es.onerror = function () {{
          es.close();
          window.setTimeout(connect, 3000);
        }};
      }}

      connect();
      window.setInterval(renderProgress, 250);
    }})();
  </script>
</body>
</html>"##,
    )
}
