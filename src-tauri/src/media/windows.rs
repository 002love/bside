//! Windows System Media Transport Controls (SMTC) integration via `windows`.
//!
//! Runs a tiny hidden top-level Win32 window on a dedicated STA thread so SMTC works even
//! when bside starts quietly in the system tray without an open WebView window.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, PoisonError};

use bside::soloist::{MediaCommand, MediaPlaybackStatus as SoloistMediaStatus, SystemMediaState};
use tauri::AppHandle;
use tokio::sync::mpsc;
use windows::core::{w, HSTRING};
use windows::Foundation::{TimeSpan, TypedEventHandler};
use windows::Media::{
    MediaPlaybackStatus, MediaPlaybackType, PlaybackPositionChangeRequestedEventArgs,
    SystemMediaTransportControls, SystemMediaTransportControlsButton,
    SystemMediaTransportControlsButtonPressedEventArgs,
    SystemMediaTransportControlsTimelineProperties,
};
use windows::Storage::Streams::{
    DataWriter, InMemoryRandomAccessStream, RandomAccessStreamReference,
};
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::WinRT::{
    ISystemMediaTransportControlsInterop, RoInitialize, RoUninitialize, RO_INIT_SINGLETHREADED,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW, PostMessageW,
    PostQuitMessage, RegisterClassW, TranslateMessage, MSG, WINDOW_EX_STYLE, WM_APP, WM_CLOSE,
    WM_DESTROY, WNDCLASSW, WS_OVERLAPPEDWINDOW,
};

use super::{now_ms, BackendEvent, MediaArtwork};

const WM_MEDIA_UPDATE: u32 = WM_APP + 1;
/// 1 millisecond = 10,000 ticks of 100 nanoseconds (`Windows.Foundation.TimeSpan`).
const TICKS_PER_MS: i64 = 10_000;

enum WorkerMsg {
    Update {
        state: SystemMediaState,
        artwork: Option<Arc<MediaArtwork>>,
    },
    Clear,
    Shutdown,
}

/// Raw `HWND` wrapper safe to send to the coordinator to post Win32 messages.
#[derive(Clone, Copy)]
struct SendHwnd(isize);

impl SendHwnd {
    fn raw(self) -> HWND {
        HWND(self.0 as *mut core::ffi::c_void)
    }
}

pub(crate) struct WindowsBackend {
    hwnd: SendHwnd,
    queue: Arc<Mutex<VecDeque<WorkerMsg>>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl WindowsBackend {
    pub(crate) async fn start(
        _app: AppHandle,
        events: mpsc::UnboundedSender<BackendEvent>,
    ) -> Option<Self> {
        let queue = Arc::new(Mutex::new(VecDeque::new()));
        let worker_queue = Arc::clone(&queue);
        let (ready_tx, ready_rx) = tokio::sync::oneshot::channel::<Option<SendHwnd>>();

        let thread = std::thread::Builder::new()
            .name("bside-smtc".into())
            .spawn(move || {
                run_smtc_thread(worker_queue, events, ready_tx);
            })
            .ok()?;

        match ready_rx.await {
            Ok(Some(hwnd)) => Some(Self {
                hwnd,
                queue,
                thread: Some(thread),
            }),
            _ => {
                let _ = thread.join();
                None
            }
        }
    }

    pub(crate) async fn update(
        &mut self,
        state: &SystemMediaState,
        artwork: Option<Arc<MediaArtwork>>,
        _seeked: bool,
    ) {
        self.post(WorkerMsg::Update {
            state: state.clone(),
            artwork,
        });
    }

    pub(crate) async fn clear(&mut self) {
        self.post(WorkerMsg::Clear);
    }

    pub(crate) async fn shutdown(&mut self) {
        self.post(WorkerMsg::Shutdown);
        if let Some(thread) = self.thread.take() {
            let _ = tokio::task::spawn_blocking(move || {
                let _ = thread.join();
            })
            .await;
        }
    }

    fn post(&self, msg: WorkerMsg) {
        {
            let mut q = self.queue.lock().unwrap_or_else(PoisonError::into_inner);
            q.push_back(msg);
        }
        unsafe {
            let _ = PostMessageW(Some(self.hwnd.raw()), WM_MEDIA_UPDATE, WPARAM(0), LPARAM(0));
        }
    }
}

fn run_smtc_thread(
    queue: Arc<Mutex<VecDeque<WorkerMsg>>>,
    events: mpsc::UnboundedSender<BackendEvent>,
    ready_tx: tokio::sync::oneshot::Sender<Option<SendHwnd>>,
) {
    let ro_ok = unsafe { RoInitialize(RO_INIT_SINGLETHREADED) }.is_ok();
    let setup = create_hidden_window().and_then(|hwnd| {
        let smtc = init_smtc(hwnd, &events)?;
        Ok((hwnd, smtc))
    });

    let (hwnd, smtc) = match setup {
        Ok(pair) => pair,
        Err(err) => {
            eprintln!("[warn] Windows media controls unavailable: {err}");
            let _ = ready_tx.send(None);
            if ro_ok {
                unsafe { RoUninitialize() };
            }
            return;
        }
    };

    let _ = ready_tx.send(Some(SendHwnd(hwnd.0 as isize)));
    let mut last_art_url: Option<String> = None;

    let mut msg = MSG::default();
    while unsafe { GetMessageW(&mut msg, None, 0, 0) }.as_bool() {
        if msg.message == WM_MEDIA_UPDATE {
            let batch: Vec<WorkerMsg> = {
                let mut q = queue.lock().unwrap_or_else(PoisonError::into_inner);
                q.drain(..).collect()
            };
            let mut quitting = false;
            for item in batch {
                match item {
                    WorkerMsg::Update { state, artwork } => {
                        if let Err(err) =
                            apply_smtc(&smtc, &state, artwork.as_deref(), &mut last_art_url)
                        {
                            eprintln!("[warn] Could not update Windows media controls: {err}");
                        }
                    }
                    WorkerMsg::Clear => {
                        clear_smtc(&smtc, &mut last_art_url);
                    }
                    WorkerMsg::Shutdown => {
                        clear_smtc(&smtc, &mut last_art_url);
                        quitting = true;
                    }
                }
            }
            if quitting {
                unsafe {
                    let _ = DestroyWindow(hwnd);
                }
                continue;
            }
        }
        unsafe {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }

    if ro_ok {
        unsafe { RoUninitialize() };
    }
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_CLOSE => {
            let _ = DestroyWindow(hwnd);
            LRESULT(0)
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

fn create_hidden_window() -> windows::core::Result<HWND> {
    let class_name = w!("bside_smtc_window");
    let hmodule = unsafe { GetModuleHandleW(None)? };
    let hinstance = HINSTANCE(hmodule.0);

    let wc = WNDCLASSW {
        lpfnWndProc: Some(wnd_proc),
        hInstance: hinstance,
        lpszClassName: class_name,
        ..Default::default()
    };
    unsafe {
        RegisterClassW(&wc);
        CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            class_name,
            w!("bside"),
            WS_OVERLAPPEDWINDOW,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(hinstance),
            None,
        )
    }
}

fn init_smtc(
    hwnd: HWND,
    events: &mpsc::UnboundedSender<BackendEvent>,
) -> windows::core::Result<SystemMediaTransportControls> {
    let interop: ISystemMediaTransportControlsInterop =
        windows::core::factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()?;
    let smtc: SystemMediaTransportControls = unsafe { interop.GetForWindow(hwnd)? };

    smtc.SetIsEnabled(false)?;

    let btn_tx = events.clone();
    let btn_handler = TypedEventHandler::<
        SystemMediaTransportControls,
        SystemMediaTransportControlsButtonPressedEventArgs,
    >::new(move |_, args| {
        if let Some(args) = args.as_ref() {
            let cmd = match args.Button()? {
                SystemMediaTransportControlsButton::Play => Some(MediaCommand::Play),
                SystemMediaTransportControlsButton::Pause => Some(MediaCommand::Pause),
                SystemMediaTransportControlsButton::Stop => Some(MediaCommand::Stop),
                SystemMediaTransportControlsButton::Next => Some(MediaCommand::Next),
                SystemMediaTransportControlsButton::Previous => Some(MediaCommand::Previous),
                _ => None,
            };
            if let Some(cmd) = cmd {
                let _ = btn_tx.send(BackendEvent::Command(cmd));
            }
        }
        Ok(())
    });
    smtc.ButtonPressed(&btn_handler)?;

    let seek_tx = events.clone();
    let seek_handler = TypedEventHandler::<
        SystemMediaTransportControls,
        PlaybackPositionChangeRequestedEventArgs,
    >::new(move |_, args| {
        if let Some(args) = args.as_ref() {
            let ticks = args.RequestedPlaybackPosition()?.Duration;
            let pos_ms = (ticks / TICKS_PER_MS).max(0);
            let _ = seek_tx.send(BackendEvent::Command(MediaCommand::SeekTo(pos_ms)));
        }
        Ok(())
    });
    smtc.PlaybackPositionChangeRequested(&seek_handler)?;

    Ok(smtc)
}

fn apply_smtc(
    smtc: &SystemMediaTransportControls,
    state: &SystemMediaState,
    artwork: Option<&MediaArtwork>,
    last_art_url: &mut Option<String>,
) -> windows::core::Result<()> {
    smtc.SetIsEnabled(true)?;
    smtc.SetIsPlayEnabled(true)?;
    smtc.SetIsPauseEnabled(true)?;
    smtc.SetIsStopEnabled(true)?;
    smtc.SetIsNextEnabled(true)?;
    smtc.SetIsPreviousEnabled(true)?;

    let playback_status = match state.status {
        SoloistMediaStatus::Playing | SoloistMediaStatus::Buffering => {
            MediaPlaybackStatus::Playing
        }
        SoloistMediaStatus::Paused => MediaPlaybackStatus::Paused,
    };
    smtc.SetPlaybackStatus(playback_status)?;

    let updater = smtc.DisplayUpdater()?;
    updater.SetType(MediaPlaybackType::Music)?;
    let music = updater.MusicProperties()?;
    music.SetTitle(&HSTRING::from(&state.title))?;
    music.SetArtist(&HSTRING::from(&state.artist_display()))?;
    music.SetAlbumTitle(&HSTRING::from(state.album.as_deref().unwrap_or("")))?;

    match artwork {
        Some(art) if last_art_url.as_deref() != Some(art.url.as_str()) => {
            if let Ok(thumb) = thumbnail_from_bytes(&art.bytes) {
                updater.SetThumbnail(&thumb)?;
                *last_art_url = Some(art.url.clone());
            }
        }
        None if last_art_url.is_some() => {
            updater.SetThumbnail(None::<&RandomAccessStreamReference>)?;
            *last_art_url = None;
        }
        _ => {}
    }

    updater.Update()?;

    if state.duration_ms > 0 {
        let elapsed_ms = state.estimated_position_ms(now_ms());
        let timeline = SystemMediaTransportControlsTimelineProperties::new()?;
        timeline.SetStartTime(TimeSpan { Duration: 0 })?;
        timeline.SetMinSeekTime(TimeSpan { Duration: 0 })?;
        timeline.SetEndTime(TimeSpan {
            Duration: state.duration_ms.saturating_mul(TICKS_PER_MS),
        })?;
        timeline.SetMaxSeekTime(TimeSpan {
            Duration: state.duration_ms.saturating_mul(TICKS_PER_MS),
        })?;
        timeline.SetPosition(TimeSpan {
            Duration: elapsed_ms.saturating_mul(TICKS_PER_MS),
        })?;
        smtc.UpdateTimelineProperties(&timeline)?;
    }

    Ok(())
}

fn thumbnail_from_bytes(bytes: &[u8]) -> windows::core::Result<RandomAccessStreamReference> {
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream.GetOutputStreamAt(0)?)?;
    writer.WriteBytes(bytes)?;
    writer.StoreAsync()?.get()?;
    writer.FlushAsync()?.get()?;
    writer.DetachStream()?;
    stream.Seek(0)?;
    RandomAccessStreamReference::CreateFromStream(&stream)
}

fn clear_smtc(smtc: &SystemMediaTransportControls, last_art_url: &mut Option<String>) {
    *last_art_url = None;
    let _ = smtc.SetPlaybackStatus(MediaPlaybackStatus::Stopped);
    if let Ok(updater) = smtc.DisplayUpdater() {
        let _ = updater.ClearAll();
        let _ = updater.Update();
    }
    let _ = smtc.SetIsEnabled(false);
}
