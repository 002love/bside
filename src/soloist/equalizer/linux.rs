// Adapted from crmne/spotifast, copyright (c) 2026 Carmine Paolino. See web/public/spotifast-license.txt.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Server {
    /// It plays audio, or didn't say: the private route goes through it.
    Audio,
    /// It runs, but without a sink or a sound card: PulseAudio or another
    /// server plays the audio, and anything sent to PipeWire is lost.
    Silent,
    /// Nothing answers, so Soloist can't reach it either.
    Absent,
}
/// The stream properties Soloist runs with, added to any the user set.
///
/// Only this child's stream stays at unity: its documented volume events
/// drive our final gain after the equalizer.
/// WirePlumber still links the internal stream to its explicit target.
/// PipeWire's PulseAudio server enumerates only the exact playback class
/// `Stream/Output/Audio`, so application capture sees the processed stream.
///
/// `node.dont-fallback` keeps it from ever reaching a speaker unprocessed,
/// but alone it makes WirePlumber destroy the stream the moment the private
/// sink goes (linking/find-defined-target.lua), and Soloist then has nothing
/// left to link to a rebuilt route. `node.linger` makes WirePlumber wait for
/// the sink's name to come back instead.
#[cfg(target_os = "linux")]
pub fn child_props(existing: &str) -> String {
    let existing = existing.trim();
    let existing = existing
        .strip_prefix('{')
        .and_then(|props| props.strip_suffix('}'))
        .unwrap_or(existing);
    format!(
        "{{ {existing}\n media.class = Stream/Output/Audio/Internal node.hidden = true \
          channelmix.lock-volumes = true node.dont-fallback = true node.dont-move = true node.linger = true }}"
    )
}

/// The same for a Soloist that plays through libpulse, which it does where it
/// finds no PipeWire client.conf in the usual places, as on NixOS: it reads
/// neither `--audio-device` nor `PIPEWIRE_PROPS`, and `PULSE_SINK` names
/// its sink (#1347). The stream keeps its class: pipewire-pulse finds a
/// client's own stream by it.
#[cfg(target_os = "linux")]
pub fn pulse_props(existing: &str) -> String {
    format!(
        "{existing} channelmix.lock-volumes=true node.dont-fallback=true node.dont-move=true node.linger=true"
    )
    .trim_start()
    .to_owned()
}

use super::*;
use ::pipewire as pw;
use pw::{properties::properties, proxy::ProxyT, spa};
use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, HashSet, VecDeque},
    rc::Rc,
    sync::atomic::AtomicUsize,
};
use std::{sync::atomic::AtomicU32, time::Instant};
/// How often the main loop reports what went wrong in the audio path.
const REPORT_EVERY: Duration = Duration::from_secs(10);
/// A shorter run of digital silence between sounds is a piece missing
/// from what Soloist sent, not a quiet moment in a song.
const GAP_LIMIT: Duration = Duration::from_millis(250);
const EPIPE: i32 = 32;
const RATE: usize = 44_100;
/// The fastest rate the streams accept. It sizes the queues once and for
/// all, at `MAX_HELD_SECONDS` of stereo.
const MAX_RATE: usize = 384_000;
/// Samples per second of stereo held at most before queued audio counts
/// as abandoned: a target at PipeWire's largest quantum, and a cycle more.
const MAX_HELD: f64 = 1.5;
/// The least audio the output keeps queued. Soloist's stream is async, so
/// the graph doesn't wait for it, and the two streams' order inside a
/// cycle isn't fixed either. This rides out both: one flipped order costs
/// a quantum, one late cycle another, at the usual 21 ms quantum. Measured
/// against 100 ms, more margin only made each re-prime longer.
const MIN_TARGET: Duration = Duration::from_millis(60);
/// How much the output's read may run off the true rate to put a margin
/// back or take one off: about 9 cents, under what anyone can hear, and
/// enough to rebuild the margin in 12 s with no silence at all.
const DRIFT: f64 = 0.005;
/// The most the target grows to on a machine that keeps running dry.
const MAX_TARGET: Duration = Duration::from_millis(250);
/// What one dropout adds to the target.
const TARGET_STEP: Duration = Duration::from_millis(40);
/// What each `CLEAN_SPELL` without a dropout takes off it again.
const TARGET_EASE: Duration = Duration::from_millis(10);
const CLEAN_SPELL: Duration = Duration::from_secs(30);
/// How far over the target the queue may be before it is cut, not eased.
const CUT_OVER: Duration = Duration::from_millis(50);
/// The longest fade at either end of a hole or a splice.
const FADE: Duration = Duration::from_millis(5);
/// How much output passes between looks at whether the delay has grown.
const TRIM_EVERY: Duration = Duration::from_secs(1);
/// The samples processed in one go, a whole number of stereo frames.
/// A longer quantum than this is worked through in pieces.
const CHUNK: usize = 4096;
/// How long the input may stay silent behind a link that won't go away.
const FOREIGN_LIMIT: Duration = Duration::from_secs(10);
/// How long another client's link into the input stands before it is
/// removed. Pulse clients see the input as a sink, and Wine opens a test
/// stream on every sink at startup, waiting until it is linked and has a
/// format. Removing that link at once left it waiting for pipewire-pulse
/// to time out, about 40 s (#1265); it is gone by itself within
/// milliseconds. The input stays silent meanwhile either way.
const FOREIGN_GRACE: Duration = Duration::from_secs(1);
/// How long a PipeWire without any audio output gets to show one, for a
/// session manager still bringing the devices up.
const AUDIO_SETTLE: Duration = Duration::from_secs(1);
/// How long a PipeWire that doesn't answer gets before it is taken to be
/// the audio server, as it was before it was asked.
const PROBE_LIMIT: Duration = Duration::from_secs(3);
/// How many timer ticks the streams may refuse to change state.
const ACTIVATE_TRIES: u32 = 20;

#[derive(Default)]
struct Graph {
    clients: HashMap<u32, u32>,
    nodes: HashMap<u32, u32>,
    names: HashMap<u32, String>,
    links: HashMap<u32, (u32, u32)>,
    /// Other processes running the child's own program: Soloist starts
    /// one, in a session of its own, so it is not the child by PID.
    helpers: HashSet<u32>,
    checked: HashSet<u32>,
}
#[derive(Debug, PartialEq, Eq)]
enum Route {
    Waiting,
    Owned,
    Foreign,
}
impl Graph {
    fn route(&self, input: u32, pid: u32) -> Route {
        if pid == 0 {
            return Route::Waiting;
        }
        let mut any = false;
        for (from, _) in self.links.values().filter(|(_, to)| *to == input) {
            let Some(owner) = self
                .nodes
                .get(from)
                .and_then(|client| self.clients.get(client))
            else {
                return Route::Waiting;
            };
            if *owner != pid && !self.helpers.contains(owner) {
                return Route::Foreign;
            }
            any = true;
        }
        if any { Route::Owned } else { Route::Waiting }
    }

    /// The links into `input` from anything but the child.
    fn foreign_links(&self, input: u32, pid: u32) -> Vec<u32> {
        self.links
            .iter()
            .filter(|(_, (from, to))| {
                *to == input
                    && self
                        .nodes
                        .get(from)
                        .and_then(|client| self.clients.get(client))
                        .is_some_and(|owner| *owner != pid && !self.helpers.contains(owner))
            })
            .map(|(link, _)| *link)
            .collect()
    }

    fn link_source(&self, link: u32) -> &str {
        self.links
            .get(&link)
            .and_then(|(from, _)| self.names.get(from))
            .map_or("an unnamed node", String::as_str)
    }

    /// Sorts out which clients run the child's program, by its executable
    /// rather than a name any client could claim. Each process once.
    fn note_helpers(&mut self, child: u32) {
        let program = |pid: u32| std::fs::read_link(format!("/proc/{pid}/exe")).ok();
        let Some(own) = program(child) else { return };
        let pids: Vec<u32> = self.clients.values().copied().collect();
        for pid in pids {
            if pid != child && self.checked.insert(pid) && program(pid).as_ref() == Some(&own) {
                self.helpers.insert(pid);
            }
        }
    }
}

/// The foreign links into the input, by when each was first seen, and
/// the ones already asked to go.
#[derive(Default)]
struct Strangers {
    seen: HashMap<u32, Instant>,
    removed: HashSet<u32>,
}
impl Strangers {
    /// Of the foreign `links` there are now, the ones to remove: each
    /// once, after it has stood for `FOREIGN_GRACE`.
    fn due(&mut self, links: &[u32], now: Instant) -> Vec<u32> {
        self.seen.retain(|link, _| links.contains(link));
        self.removed.retain(|link| links.contains(link));
        links
            .iter()
            .copied()
            .filter(|link| {
                let since = *self.seen.entry(*link).or_insert(now);
                now.duration_since(since) >= FOREIGN_GRACE && self.removed.insert(*link)
            })
            .collect()
    }
}

/// Whether a registry object shows PipeWire playing audio: a sink, or a
/// sound card it manages, though its sinks may not be up yet. Soloist's
/// private inputs, ours or another bside's, are not outputs.
fn plays_audio(kind: &pw::types::ObjectType, class: &str, name: &str) -> bool {
    match kind {
        pw::types::ObjectType::Node => {
            matches!(class, "Audio/Sink" | "Audio/Duplex") && !name.starts_with("bside.soloist.")
        }
        pw::types::ObjectType::Device => class == "Audio/Device",
        _ => false,
    }
}

/// Asks the PipeWire bside reaches whether it is the audio server.
/// It can run beside PulseAudio for screen sharing and cameras alone,
/// with no sink at all, where a route through it is heard nowhere (#1217).
fn probe() -> Server {
    pw::init();
    let Ok(mainloop) = pw::main_loop::MainLoopRc::new(None) else {
        return Server::Audio;
    };
    let Ok(context) = pw::context::ContextRc::new(&mainloop, None) else {
        return Server::Audio;
    };
    let Ok(core) = context.connect_rc(None) else {
        return Server::Absent;
    };
    let Ok(registry) = core.get_registry_rc() else {
        return Server::Audio;
    };
    let audio = Rc::new(Cell::new(false));
    let found = audio.clone();
    let found_loop = mainloop.clone();
    let _registry_listener = registry
        .add_listener_local()
        .global(move |global| {
            let Some(props) = global.props else { return };
            let class = props.get("media.class").unwrap_or_default();
            let name = props.get("node.name").unwrap_or_default();
            if plays_audio(&global.type_, class, name) {
                found.set(true);
                found_loop.quit();
            }
        })
        .register();
    let synced = Rc::new(Cell::new(false));
    let Ok(pending) = core.sync(0) else {
        return Server::Audio;
    };
    let done = synced.clone();
    let _core_listener = core
        .add_listener_local()
        .done(move |id, seq| {
            if id == pw::core::PW_ID_CORE && seq == pending {
                done.set(true);
            }
        })
        .register();
    let started = Instant::now();
    let timer_loop = mainloop.clone();
    let timer_synced = synced.clone();
    let timer_audio = audio.clone();
    let timer = mainloop.loop_().add_timer(move |_| {
        let waited = started.elapsed();
        // An output seen ends the wait at once: only a PipeWire without
        // one gets the time to bring its devices up.
        let settled = timer_audio.get() || waited >= AUDIO_SETTLE;
        if (timer_synced.get() && settled) || waited >= PROBE_LIMIT {
            timer_loop.quit();
        }
    });
    if timer
        .update_timer(
            Some(Duration::from_millis(50)),
            Some(Duration::from_millis(50)),
        )
        .into_result()
        .is_err()
    {
        return Server::Audio;
    }
    mainloop.run();
    // Only a graph seen whole, with no output in it, is one without audio.
    if audio.get() || !synced.get() {
        Server::Audio
    } else {
        Server::Silent
    }
}

/// Whether a core error means the connection is gone. Everything else,
/// even on the core object, is one request PipeWire turned down, with the
/// connection fine: pw_stream, on the same event, stops only for this.
/// A hangup is reported as -EPIPE on PW_ID_CORE (module-protocol-native.c).
fn connection_lost(id: u32, res: i32) -> bool {
    id == pw::core::PW_ID_CORE && res == -EPIPE
}

/// Proxies of objects that have left, held until the server has said so.
///
/// The registry reports a global's removal before the server has told us
/// its resource went. Dropping a proxy in between asks the server to
/// destroy what it no longer has, and it answers "unknown resource N
/// op:7" (PW_CORE_METHOD_DESTROY). A proxy dropped after it was removed
/// sends nothing.
struct Leaving<T>(Vec<(Rc<Cell<bool>>, T)>);
impl<T> Default for Leaving<T> {
    fn default() -> Self {
        Self(Vec::new())
    }
}
impl<T> Leaving<T> {
    fn add(&mut self, gone: Rc<Cell<bool>>, proxy: T) {
        self.0.push((gone, proxy));
    }
    /// Drops the ones the server has removed.
    fn settle(&mut self) {
        self.0.retain(|(gone, _)| !gone.get());
    }
}

/// Samples between the two streams' callbacks: the input writes, the
/// output reads. Their threads may differ, and neither can wait, so this
/// is lock-free. Each sample is an atomic, which needs no unsafe code and
/// is an ordinary load or store on anything this runs on.
struct Ring {
    samples: Box<[AtomicU32]>,
    /// Counts of samples ever written and read, wrapping.
    written: AtomicUsize,
    read: AtomicUsize,
}
impl Ring {
    fn new(capacity: usize) -> Self {
        Self {
            samples: (0..capacity).map(|_| AtomicU32::new(0)).collect(),
            written: AtomicUsize::new(0),
            read: AtomicUsize::new(0),
        }
    }
    fn len(&self) -> usize {
        self.written
            .load(Ordering::Acquire)
            .wrapping_sub(self.read.load(Ordering::Acquire))
    }
    /// For the writer. False, with nothing written, if they won't all fit.
    fn write(&self, samples: &[[u8; 4]]) -> bool {
        if self.len() + samples.len() > self.samples.len() {
            return false;
        }
        let mut at = self.written.load(Ordering::Relaxed);
        for bytes in samples {
            let sample = f32::from_le_bytes(*bytes);
            let sample = if sample.is_finite() { sample } else { 0.0 };
            self.samples[at % self.samples.len()].store(sample.to_bits(), Ordering::Relaxed);
            at = at.wrapping_add(1);
        }
        self.written.store(at, Ordering::Release);
        true
    }
    /// For the reader. How many samples it took into `out`.
    fn read(&self, out: &mut [f32]) -> usize {
        let count = self.len().min(out.len());
        let mut at = self.read.load(Ordering::Relaxed);
        for slot in &mut out[..count] {
            let bits = self.samples[at % self.samples.len()].load(Ordering::Relaxed);
            *slot = f32::from_bits(bits);
            at = at.wrapping_add(1);
        }
        self.read.store(at, Ordering::Release);
        count
    }
    /// For the reader. Leaves whatever has been written unread.
    fn skip(&self) {
        self.read
            .store(self.written.load(Ordering::Acquire), Ordering::Release);
    }
}

/// What happened in the realtime callbacks, kept in atomics so they can
/// count without waiting. The main loop empties these into the log.
struct Stats {
    /// Output cycles the queue couldn't fill: an audible dropout here.
    short_reads: AtomicU32,
    short_frames: AtomicU32,
    /// Output cycles rendered silent because the chain was being swapped.
    chain_misses: AtomicU32,
    /// Input blocks that didn't fit in the ring.
    overflows: AtomicU32,
    /// Frames thrown away to keep the delay from growing.
    skipped_frames: AtomicU32,
    /// Input blocks dropped while the input's owner was in doubt.
    unowned: AtomicU32,
    /// Cycles when the input's callback got no audio at all.
    input_empty: AtomicU32,
    /// Input blocks smaller than the output's cycle, and the smallest.
    /// Nothing else sees these: such a cycle has input, and it isn't zero.
    short_inputs: AtomicU32,
    smallest_input: AtomicUsize,
    /// Frames in at the input's rate, and out at the output's: what the
    /// two streams really moved, which a steady deficit shows up in.
    frames_in: AtomicU32,
    frames_out: AtomicU32,
    /// Frames of silence rendered while holding for the margin.
    held_frames: AtomicU32,
    /// Runs of silence inside the sound: missing before our ring.
    input_gaps: AtomicU32,
    input_gap_frames: AtomicU32,
    /// Output cycles no input had arrived since the one before. Harmless
    /// as long as the queue has a margin, so these log only alongside.
    cycles_without_input: AtomicU32,
    /// The fewest frames left in the queue after a read.
    low_water: AtomicUsize,
    /// The input's run of digital silence, and whether sound came before.
    quiet_frames: AtomicUsize,
    sounding: AtomicBool,
    /// The queue ran out inside that run: unheard if the silence was the
    /// song's, a dropout if the sound comes back as from a hole.
    dry_in_quiet: AtomicBool,
    /// The output's latest cycle, for the log.
    quantum: AtomicUsize,
    rate: AtomicU32,
    /// The frames the queue is being steered towards.
    target: AtomicUsize,
    /// Dropouts ever, which the chain's target follows. Never emptied.
    faults: AtomicU32,
    /// Output frames read off the true rate.
    drift_frames: AtomicU32,
}
impl Default for Stats {
    fn default() -> Self {
        Self {
            short_reads: AtomicU32::new(0),
            short_frames: AtomicU32::new(0),
            chain_misses: AtomicU32::new(0),
            overflows: AtomicU32::new(0),
            skipped_frames: AtomicU32::new(0),
            unowned: AtomicU32::new(0),
            input_empty: AtomicU32::new(0),
            short_inputs: AtomicU32::new(0),
            smallest_input: AtomicUsize::new(usize::MAX),
            frames_in: AtomicU32::new(0),
            frames_out: AtomicU32::new(0),
            held_frames: AtomicU32::new(0),
            input_gaps: AtomicU32::new(0),
            input_gap_frames: AtomicU32::new(0),
            cycles_without_input: AtomicU32::new(0),
            low_water: AtomicUsize::new(usize::MAX),
            quiet_frames: AtomicUsize::new(0),
            sounding: AtomicBool::new(false),
            dry_in_quiet: AtomicBool::new(false),
            quantum: AtomicUsize::new(0),
            rate: AtomicU32::new(RATE as u32),
            target: AtomicUsize::new(0),
            faults: AtomicU32::new(0),
            drift_frames: AtomicU32::new(0),
        }
    }
}
impl Stats {
    fn add(counter: &AtomicU32, by: usize) {
        counter.fetch_add(by as u32, Ordering::Relaxed);
    }
    /// For the input's callback: what a block says about what Soloist
    /// sent. A late Soloist isn't an xrun, its stream being async, and
    /// PipeWire fills the cycle it missed with zeros. True for those: the
    /// music comes after them, late rather than lost, so they are no part
    /// of it, and the output's margin plays across the hole. If it was a
    /// silence in the song after all, the queue runs out in that silence,
    /// where nobody can hear it.
    fn is_hole(&self, samples: &[[u8; 4]], input_rate: u32) -> bool {
        let frames = samples.len() / 2;
        if frames == 0 {
            return false;
        }
        let limit = (f64::from(input_rate) * GAP_LIMIT.as_secs_f64()) as usize;
        if samples
            .iter()
            .all(|bytes| f32::from_le_bytes(*bytes) == 0.0)
        {
            let quiet = self.quiet_frames.fetch_add(frames, Ordering::Relaxed) + frames;
            return quiet <= limit && self.sounding.load(Ordering::Relaxed);
        }
        let quiet = self.quiet_frames.swap(0, Ordering::Relaxed);
        let dry = self.dry_in_quiet.swap(false, Ordering::Relaxed);
        if quiet > 0 && quiet <= limit && self.sounding.load(Ordering::Relaxed) {
            Self::add(&self.input_gaps, 1);
            Self::add(&self.input_gap_frames, quiet);
            if dry {
                Self::add(&self.short_reads, 1);
                Self::add(&self.short_frames, quiet);
                Self::add(&self.faults, 1);
            }
        }
        self.sounding.store(true, Ordering::Relaxed);
        false
    }
    /// Sound from before a pause or a flush says nothing of what follows.
    fn restart(&self) {
        self.sounding.store(false, Ordering::Relaxed);
        self.quiet_frames.store(0, Ordering::Relaxed);
        self.dry_in_quiet.store(false, Ordering::Relaxed);
    }
    /// Empties the counters.
    fn take(&self) -> Report {
        let take = |counter: &AtomicU32| counter.swap(0, Ordering::Relaxed);
        Report {
            short_reads: take(&self.short_reads),
            short_frames: take(&self.short_frames),
            chain_misses: take(&self.chain_misses),
            overflows: take(&self.overflows),
            skipped_frames: take(&self.skipped_frames),
            unowned: take(&self.unowned),
            input_empty: take(&self.input_empty),
            short_inputs: take(&self.short_inputs),
            smallest_input: self.smallest_input.swap(usize::MAX, Ordering::Relaxed),
            frames_in: take(&self.frames_in),
            frames_out: take(&self.frames_out),
            held_frames: take(&self.held_frames),
            drift_frames: take(&self.drift_frames),
            target: self.target.load(Ordering::Relaxed),
            input_gaps: take(&self.input_gaps),
            input_gap_frames: take(&self.input_gap_frames),
            cycles_without_input: take(&self.cycles_without_input),
            low_water: self.low_water.swap(usize::MAX, Ordering::Relaxed),
            quantum: self.quantum.load(Ordering::Relaxed),
            rate: self.rate.load(Ordering::Relaxed),
        }
    }
}

/// One report's worth of `Stats`.
#[derive(Debug, Default, PartialEq, Eq)]
struct Report {
    short_reads: u32,
    short_frames: u32,
    chain_misses: u32,
    overflows: u32,
    skipped_frames: u32,
    unowned: u32,
    input_empty: u32,
    short_inputs: u32,
    smallest_input: usize,
    frames_in: u32,
    frames_out: u32,
    held_frames: u32,
    drift_frames: u32,
    target: usize,
    input_gaps: u32,
    input_gap_frames: u32,
    cycles_without_input: u32,
    low_water: usize,
    quantum: usize,
    rate: u32,
}
impl Report {
    /// The log line, if anything went wrong. Which number moved says where
    /// the fault is: `input gaps` and `empty inputs` are before our ring
    /// (Soloist was late), the rest are in it.
    fn line(&self) -> Option<String> {
        if self.short_reads == 0
            && self.chain_misses == 0
            && self.overflows == 0
            && self.skipped_frames == 0
            && self.unowned == 0
            && self.input_empty == 0
            && self.input_gaps == 0
            && self.short_inputs == 0
        {
            return None;
        }
        let ms = |frames: u64| frames * 1000 / u64::from(self.rate.max(1));
        let low = match self.low_water {
            usize::MAX => "no reads".to_owned(),
            low => format!("{} ms", ms(low as u64)),
        };
        let smallest = match self.smallest_input {
            usize::MAX => 0,
            smallest => smallest,
        };
        Some(format!(
            "Soloist audio, last {} s: {} short reads ({} ms silent), {} chain lock misses, \
                 {} ring overflows, {} ms skipped, {} unowned blocks dropped, {} input gaps \
                 ({} ms), {} empty inputs, {} short inputs (smallest {smallest}), \
                 {} cycles without input, lowest margin {low}, quantum {}, \
                 {} frames in, {} out, {} ms held, {} ms read off rate, target {} ms",
            REPORT_EVERY.as_secs(),
            self.short_reads,
            ms(u64::from(self.short_frames)),
            self.chain_misses,
            self.overflows,
            ms(u64::from(self.skipped_frames)),
            self.unowned,
            self.input_gaps,
            ms(u64::from(self.input_gap_frames)),
            self.input_empty,
            self.short_inputs,
            self.cycles_without_input,
            self.quantum,
            self.frames_in,
            self.frames_out,
            ms(u64::from(self.held_frames)),
            ms(u64::from(self.drift_frames)),
            ms(self.target as u64),
        ))
    }
}

/// Everything the output's callback works on. It owns this for as long
/// as it holds the lock, and only ever tries for it. Allocating is done
/// beforehand, here in `new`, for the sizes `pull` and `block` work in.
struct Chain {
    eq: Processor,
    input_rate: u32,
    output_rate: u32,
    input_resampler: Option<resample::Resampler>,
    limiter: limiter::Limiter,
    samples: VecDeque<f64>,
    gain: f64,
    /// One `CHUNK` from the ring, and what the rate conversion makes of it.
    pulled: Vec<f32>,
    converted: Vec<f32>,
    /// One `CHUNK` on its way out, at the output rate.
    block: Vec<f64>,
    /// The ring's write count at the output's last cycle.
    seen: usize,
    /// Whether the output is playing the queue, or holding for it to fill.
    primed: bool,
    /// The fullest the queue has stayed before a read, since `watched`
    /// frames ago: what could go without ever running short.
    lowest: usize,
    watched: usize,
    /// What repeated dropouts have added to the target, in frames, and
    /// the frames played since the last one.
    extra: usize,
    clean: usize,
    /// The dropouts `Stats` had counted when this last looked.
    faults: u32,
    /// How far the read moves per output frame, what it is meant to be,
    /// and how far it stands between two queued frames.
    step: f64,
    wanted_step: f64,
    phase: f64,
}
impl Chain {
    fn new(eq: Processor, input_rate: u32, output_rate: u32) -> Self {
        let resampler = |from, to| {
            let mut resampler = resample::Resampler::new(from, to, 2);
            if let Some(resampler) = &mut resampler {
                resampler.reserve(CHUNK);
            }
            resampler
        };
        // A chunk converted, and the frames rounding can add to it.
        let room = |from: u32, to: u32| (CHUNK * to as usize).div_ceil(from as usize) + 64;
        Self {
            eq,
            input_rate,
            output_rate,
            input_resampler: resampler(input_rate, output_rate),
            limiter: limiter::Limiter::new(f64::from(output_rate)),
            samples: VecDeque::with_capacity((MAX_RATE as f64 * MAX_HELD) as usize),
            gain: 0.0,
            pulled: vec![0.0; CHUNK],
            converted: Vec::with_capacity(room(input_rate, output_rate)),
            block: vec![0.0; CHUNK],
            seen: 0,
            primed: false,
            lowest: usize::MAX,
            watched: 0,
            extra: 0,
            clean: 0,
            faults: 0,
            step: 1.0,
            wanted_step: 1.0,
            phase: 0.0,
        }
    }
    fn frames_in(&self, time: Duration) -> usize {
        (f64::from(self.output_rate) * time.as_secs_f64()) as usize
    }
    /// The frames to hold before playing after running dry: two quanta,
    /// and never less than `MIN_TARGET`. A hold is silence, so it stays
    /// this short however large the target has grown.
    fn floor(&self, frames: usize) -> usize {
        self.frames_in(MIN_TARGET).max(frames * 2)
    }
    /// The frames the queue is steered towards.
    fn target(&self, frames: usize) -> usize {
        let floor = self.floor(frames);
        (floor + self.extra).min(self.frames_in(MAX_TARGET).max(floor))
    }
    /// Grows the target on a new dropout, and eases it back after a clean
    /// spell. Not during a hold: nothing plays there to be clean.
    fn adapt_target(&mut self, frames: usize, stats: &Stats) {
        let faults = stats.faults.load(Ordering::Relaxed);
        if std::mem::replace(&mut self.faults, faults) != faults {
            let most = self
                .frames_in(MAX_TARGET)
                .saturating_sub(self.floor(frames));
            self.extra = (self.extra + self.frames_in(TARGET_STEP)).min(most);
            self.clean = 0;
            return;
        }
        self.clean += frames;
        if self.clean >= self.frames_in(CLEAN_SPELL) {
            self.clean = 0;
            self.extra = self.extra.saturating_sub(self.frames_in(TARGET_EASE));
        }
    }
    /// Decides what this cycle of `frames` does: true plays the queue,
    /// false holds it and renders silence.
    fn pace(&mut self, frames: usize, stats: &Stats) -> bool {
        if frames == 0 {
            return false;
        }
        let fill = self.samples.len() / 2;
        if !self.primed {
            self.wanted_step = 1.0;
            self.step = 1.0;
            self.phase = 0.0;
            if fill < self.floor(frames) {
                return false;
            }
            self.primed = true;
            // The fader's ramp brings the sound back without a click.
            self.gain = 0.0;
            self.lowest = usize::MAX;
            self.watched = 0;
        }
        stats
            .low_water
            .fetch_min(fill.saturating_sub(frames), Ordering::Relaxed);
        if fill < frames {
            // Running out in the song's own silence is no dropout, and the
            // hold after it puts back a margin spent on late cycles. The
            // input can only tell which it was when the sound returns.
            if stats.quiet_frames.load(Ordering::Relaxed) == 0 {
                Stats::add(&stats.short_reads, 1);
                Stats::add(&stats.short_frames, frames - fill);
                Stats::add(&stats.faults, 1);
            } else {
                stats.dry_in_quiet.store(true, Ordering::Relaxed);
            }
            self.fade_out(fill);
            self.primed = false;
            self.adapt_target(frames, stats);
            stats.target.store(self.target(frames), Ordering::Relaxed);
            return true;
        }
        self.adapt_target(frames, stats);
        let target = self.target(frames);
        stats.target.store(target, Ordering::Relaxed);
        // A margin comes back by reading a little slow, never by silence.
        // Between the two is the steady place: a quantum's worth of play
        // that is only where the cycles happen to fall.
        self.wanted_step = if fill < target {
            1.0 - DRIFT
        } else if fill > target + frames {
            1.0 + DRIFT
        } else {
            1.0
        };
        if self.wanted_step != 1.0 {
            self.step = self.wanted_step;
            Stats::add(&stats.drift_frames, frames);
        }
        self.lowest = self.lowest.min(fill);
        self.watched += frames;
        if self.watched >= (f64::from(self.output_rate) * TRIM_EVERY.as_secs_f64()) as usize {
            // A cycle or two over is the streams' order, or a chain lock
            // miss, and easing deals with it. A long way over is a change
            // of quantum, and too much to ease.
            let slack = frames + self.frames_in(CUT_OVER);
            if self.lowest > target + slack {
                let excess = self.lowest - target;
                self.splice(excess);
                Stats::add(&stats.skipped_frames, excess);
            }
            self.lowest = usize::MAX;
            self.watched = 0;
        }
        true
    }
    fn fade_frames(&self) -> usize {
        (f64::from(self.output_rate) * FADE.as_secs_f64()) as usize
    }
    /// Fades what is left of the queue's `fill` frames into silence.
    fn fade_out(&mut self, fill: usize) {
        let fade = fill.min(self.fade_frames());
        for back in 0..fade {
            let gain = (back as f64 + 0.5) / fade as f64;
            let frame = fill - 1 - back;
            self.samples[frame * 2] *= gain;
            self.samples[frame * 2 + 1] *= gain;
        }
    }
    /// Takes `excess` frames off the front of the queue, crossfading what
    /// was next into what is now next so the jump doesn't click.
    fn splice(&mut self, excess: usize) {
        let fill = self.samples.len() / 2;
        let fade = self.fade_frames().min(fill.saturating_sub(excess));
        for frame in 0..fade {
            let share = (frame as f64 + 0.5) / fade as f64;
            for channel in 0..2 {
                let old = self.samples[frame * 2 + channel];
                let new = &mut self.samples[(frame + excess) * 2 + channel];
                *new = old * (1.0 - share) + *new * share;
            }
        }
        self.samples.drain(..excess * 2);
    }
    /// Forgets the signal.
    fn reset(&mut self) {
        self.samples.clear();
        self.eq.reset();
        self.gain = 0.0;
        self.primed = false;
        self.step = 1.0;
        self.wanted_step = 1.0;
        self.phase = 0.0;
        if let Some(resampler) = &mut self.input_resampler {
            resampler.reset();
        }
        self.limiter.reset();
    }
    /// Moves what the input wrote into `samples`, at the output's rate.
    fn pull(&mut self, ring: &Ring, stats: &Stats) {
        let written = ring.written.load(Ordering::Acquire);
        if std::mem::replace(&mut self.seen, written) == written {
            Stats::add(&stats.cycles_without_input, 1);
        }
        // A missing output must never accumulate a song to play later.
        if ring.len() as f64 > f64::from(self.input_rate) * MAX_HELD {
            Stats::add(&stats.skipped_frames, ring.len() / 2);
            ring.skip();
            self.reset();
            return;
        }
        loop {
            let count = ring.read(&mut self.pulled);
            if count == 0 {
                return;
            }
            self.converted.clear();
            match &mut self.input_resampler {
                Some(resampler) => {
                    resampler.process_into(&self.pulled[..count], &mut self.converted);
                }
                None => self.converted.extend_from_slice(&self.pulled[..count]),
            }
            if (self.samples.len() + self.converted.len()) as f64
                > f64::from(self.output_rate) * MAX_HELD
            {
                Stats::add(&stats.skipped_frames, self.samples.len() / 2);
                self.reset();
                continue;
            }
            self.samples
                .extend(self.converted.iter().copied().map(f64::from));
        }
    }
    /// Fills at most one `CHUNK` of interleaved float frames.
    /// The next frame of the queue, at the read's `step`. At a step of one
    /// on a whole frame this is the queue as it stands, sample for sample.
    fn next_frame(&mut self) -> [f64; 2] {
        let pop = |samples: &mut VecDeque<f64>| {
            [
                samples.pop_front().unwrap_or(0.0),
                samples.pop_front().unwrap_or(0.0),
            ]
        };
        if self.step == 1.0 && self.phase == 0.0 {
            return pop(&mut self.samples);
        }
        if self.samples.len() < 4 {
            self.phase = 0.0;
            return pop(&mut self.samples);
        }
        let share = self.phase;
        let frame = [0, 1].map(|channel| {
            self.samples[channel] * (1.0 - share) + self.samples[channel + 2] * share
        });
        self.phase += self.step;
        while self.phase >= 1.0 {
            self.phase -= 1.0;
            pop(&mut self.samples);
        }
        // Back on a whole frame the read returns to the true rate, so it
        // doesn't go on interpolating for nothing.
        if self.wanted_step == 1.0 && self.phase < DRIFT * 2.0 {
            self.step = 1.0;
            self.phase = 0.0;
        }
        frame
    }
    /// Silent, leaving the queue alone, unless it is to `play`.
    fn block(&mut self, bytes: &mut [u8], percent: u8, play: bool) {
        let count = bytes.len() / 8 * 2;
        self.block[..count].fill(0.0);
        if play {
            for at in (0..count).step_by(2) {
                let frame = self.next_frame();
                self.block[at..at + 2].copy_from_slice(&frame);
            }
        }
        let samples = &mut self.block[..count];
        self.eq.apply(samples);
        // Matches Soloist's native PipeWire curve: 50% is 0.125 gain.
        let wanted = (f64::from(percent.min(100)) / 100.0).powi(3);
        for frame in samples.as_chunks_mut::<2>().0 {
            self.gain += (wanted - self.gain).clamp(
                -1.0 / (f64::from(self.output_rate) * 0.03),
                1.0 / (f64::from(self.output_rate) * 0.03),
            );
            for sample in frame {
                *sample *= self.gain;
            }
        }
        if self.eq.enabled() {
            self.limiter.process(samples, 1.0);
        }
        for (out, sample) in bytes.as_chunks_mut::<4>().0.iter_mut().zip(samples.iter()) {
            out.copy_from_slice(&(*sample as f32).to_le_bytes());
        }
    }
}

/// The audio path, shared by the main loop and PipeWire's realtime data
/// thread. `push` and `render` run on the latter and must never wait,
/// allocate or log. The rest runs on the main loop: it builds what the
/// callbacks will use, and takes the chain's lock only to swap it in.
struct Audio {
    ring: Ring,
    chain: Mutex<Chain>,
    /// The chain is to forget the signal before it next renders.
    flush: AtomicBool,
    /// The input's rate, for what `push` counts.
    input_rate: AtomicU32,
    /// Only the owned child feeds the input, as the main loop last saw.
    owned: AtomicBool,
    stats: Stats,
    shared_eq: SharedEq,
    /// The main loop's: what the chain was last built from.
    settings: Mutex<(u32, u32, EqSettings)>,
}
impl Audio {
    fn new(eq: SharedEq) -> Self {
        let rate = RATE as u32;
        let settings = Self::eq_settings(&eq);
        let processor = Processor::new(settings, rate);
        Self {
            ring: Ring::new((MAX_RATE as f64 * MAX_HELD) as usize),
            chain: Mutex::new(Chain::new(processor, rate, rate)),
            flush: AtomicBool::new(false),
            input_rate: AtomicU32::new(rate),
            owned: AtomicBool::new(false),
            stats: Stats::default(),
            shared_eq: eq,
            settings: Mutex::new((rate, rate, settings)),
        }
    }
    fn eq_settings(eq: &SharedEq) -> EqSettings {
        eq.lock()
            .map(|settings| *settings)
            .unwrap_or_else(|poisoned| *poisoned.into_inner())
    }
    /// Swaps in `change`, keeping the lock for the swap alone. What it
    /// replaces is freed here, away from the realtime thread.
    fn swap(&self, mut change: impl FnMut(&mut Chain)) {
        let mut chain = self.chain.lock().unwrap_or_else(|p| p.into_inner());
        change(&mut chain);
    }
    fn rates(&self, input: Option<u32>, output: Option<u32>) {
        let mut settings = self.settings.lock().unwrap_or_else(|p| p.into_inner());
        let input = input.unwrap_or(settings.0);
        let output = output.unwrap_or(settings.1);
        let wanted = Self::eq_settings(&self.shared_eq);
        *settings = (input, output, wanted);
        self.input_rate.store(input, Ordering::Relaxed);
        let eq = Processor::new(wanted, output);
        let mut fresh = Chain::new(eq, input, output);
        self.swap(|chain| std::mem::swap(chain, &mut fresh));
        drop(fresh);
        self.clear();
    }
    /// Takes up an equalizer change, if there is one. The chain would
    /// have to allocate to do this itself.
    fn refresh_eq(&self) {
        let mut settings = self.settings.lock().unwrap_or_else(|p| p.into_inner());
        let wanted = Self::eq_settings(&self.shared_eq);
        if settings.2 == wanted {
            return;
        }
        settings.2 = wanted;
        let mut eq = Processor::new(wanted, settings.1);
        self.swap(|chain| {
            if !eq.enabled() {
                chain.limiter.reset();
            }
            std::mem::swap(&mut chain.eq, &mut eq)
        });
    }
    /// Forgets queued audio.
    fn clear(&self) {
        self.flush.store(true, Ordering::Release);
        self.stats.restart();
    }
    /// The input's callback.
    fn push(&self, bytes: &[u8]) {
        // A mix is never processed: while anything else is linked in, the
        // input is dropped and the main loop deals with it.
        let samples = bytes.as_chunks::<4>().0;
        let stereo = samples.len() / 2 * 2;
        if !self.owned.load(Ordering::Acquire) {
            Stats::add(&self.stats.unowned, usize::from(stereo > 0));
            self.flush.store(true, Ordering::Release);
            return;
        }
        let rate = self.input_rate.load(Ordering::Relaxed);
        let frames = stereo / 2;
        let cycle = self.stats.quantum.load(Ordering::Relaxed) as u64 * u64::from(rate)
            / u64::from(self.stats.rate.load(Ordering::Relaxed).max(1));
        if frames > 0 && (frames as u64) < cycle {
            Stats::add(&self.stats.short_inputs, 1);
            self.stats
                .smallest_input
                .fetch_min(frames, Ordering::Relaxed);
        }
        if self.stats.is_hole(&samples[..stereo], rate) {
            return;
        }
        Stats::add(&self.stats.frames_in, frames);
        if !self.ring.write(&samples[..stereo]) {
            Stats::add(&self.stats.overflows, 1);
            self.flush.store(true, Ordering::Release);
        }
    }
    /// The output's callback.
    fn render(&self, bytes: &mut [u8], percent: u8) {
        let Ok(mut chain) = self.chain.try_lock() else {
            // The main loop is swapping the chain in: a format change, or
            // an equalizer change. The ring keeps the sound for next time.
            Stats::add(&self.stats.chain_misses, usize::from(!bytes.is_empty()));
            bytes.fill(0);
            return;
        };
        if self.flush.swap(false, Ordering::AcqRel) {
            self.ring.skip();
            chain.reset();
        }
        chain.pull(&self.ring, &self.stats);
        let frames = bytes.len() / 8;
        self.stats.quantum.store(frames, Ordering::Relaxed);
        self.stats.rate.store(chain.output_rate, Ordering::Relaxed);
        let play = chain.pace(frames, &self.stats);
        let moved = if play {
            &self.stats.frames_out
        } else {
            &self.stats.held_frames
        };
        Stats::add(moved, frames);
        for block in bytes.chunks_mut(CHUNK * 4) {
            chain.block(block, percent, play);
        }
    }
}

/// Marks a `process` callback. pipewire-rs takes these on a "local"
/// listener, with no `Send` bound, though RT_PROCESS calls them on another
/// thread. This bound is that check: no `Rc` of the main loop gets in.
fn realtime<F>(callback: F) -> F
where
    F: FnMut(&pw::stream::Stream, &mut ()) + Send + 'static,
{
    callback
}

/// The format both streams offer, serialized for `connect`.
fn stream_format() -> anyhow::Result<Vec<u8>> {
    let mut format = spa::param::audio::AudioInfoRaw::new();
    format.set_format(spa::param::audio::AudioFormat::F32LE);
    format.set_channels(2);
    // Without positions PipeWire names the channels aux0 and aux1, and
    // Wine stalls on the input it sees as a sink (#1542).
    let mut position = [0; spa::sys::SPA_AUDIO_MAX_CHANNELS as usize];
    position[0] = spa::sys::SPA_AUDIO_CHANNEL_FL;
    position[1] = spa::sys::SPA_AUDIO_CHANNEL_FR;
    format.set_position(position);
    let mut format_properties: Vec<spa::pod::Property> = format.into();
    // Keep all EQ bands below Nyquist. PipeWire can still convert this
    // stream for a low-rate device such as a hands-free Bluetooth output.
    format_properties.push(spa::pod::Property::new(
        spa::param::format::FormatProperties::AudioRate.as_raw(),
        spa::pod::Value::Choice(spa::pod::ChoiceValue::Int(spa::utils::Choice(
            spa::utils::ChoiceFlags::empty(),
            spa::utils::ChoiceEnum::Range {
                default: 48_000,
                min: 44_100,
                max: 384_000,
            },
        ))),
    ));
    let value = spa::pod::Value::Object(spa::pod::Object {
        type_: spa::utils::SpaTypes::ObjectParamFormat.as_raw(),
        id: spa::param::ParamType::EnumFormat.as_raw(),
        properties: format_properties,
    });
    let (bytes, _) =
        spa::pod::serialize::PodSerializer::serialize(std::io::Cursor::new(Vec::new()), &value)?;
    Ok(bytes.into_inner())
}

fn run(
    name: &str,
    config: SharedEq,
    state: Arc<State>,
    ready: tokio::sync::oneshot::Sender<()>,
    output_target: Option<&str>,
) -> anyhow::Result<()> {
    pw::init();
    let mainloop = pw::main_loop::MainLoopRc::new(None)?;
    let context = pw::context::ContextRc::new(&mainloop, None)?;
    let core = context.connect_rc(None)?;
    let core_state = state.clone();
    let core_loop = mainloop.clone();
    let _core_listener = core
        .add_listener_local()
        .error(move |id, seq, res, message| {
            if connection_lost(id, res) {
                core_state.fail(format!("lost the PipeWire connection: {message}"));
                core_loop.quit();
            } else {
                log::debug!("PipeWire refused a request ({id}, {seq}, {res}): {message}");
            }
        })
        .register();
    let graph = Rc::new(RefCell::new(Graph::default()));
    let audio = Arc::new(Audio::new(config));
    // The input's node id, once it has one: the timer keeps this.
    let input_id = Rc::new(Cell::new(pw::constants::ID_ANY));
    // The realtime callback can't see the graph, so what it needs of it
    // is published, as soon as a link or a client changes the answer.
    let gate = {
        let (audio, state, input_id) = (audio.clone(), state.clone(), input_id.clone());
        Rc::new(move |graph: &Graph| {
            let route = graph.route(input_id.get(), state.child.load(Ordering::Acquire));
            audio.owned.store(route == Route::Owned, Ordering::Release);
        })
    };
    let registry = core.get_registry_rc()?;
    let added = graph.clone();
    let removed = graph.clone();
    let added_gate = gate.clone();
    let removed_gate = gate.clone();
    let weak_registry = registry.downgrade();
    // Client PIDs arrive with ClientInfo, not the registry's minimal props.
    let clients = Rc::new(RefCell::new(HashMap::new()));
    let added_clients = clients.clone();
    let removed_clients = clients;
    let leaving = Rc::new(RefCell::new(Leaving::default()));
    let left = leaving.clone();

    let _registry_listener = registry
        .add_listener_local()
        .global(move |global| {
            let Some(props) = global.props else { return };
            let number = |key: &str| props.get(key).and_then(|s| s.parse::<u32>().ok());
            let mut graph = added.borrow_mut();
            match global.type_ {
                pw::types::ObjectType::Client => {
                    if let Some(registry) = weak_registry.upgrade()
                        && let Ok(client) = registry.bind::<pw::client::Client, _>(global)
                    {
                        let clients_graph = added.clone();
                        let client_gate = added_gate.clone();
                        let id = global.id;
                        let listener = client
                            .add_listener_local()
                            .info(move |info| {
                                if let Some(pid) = info
                                    .props()
                                    .and_then(|p| p.get("application.process.id"))
                                    .and_then(|s| s.parse::<u32>().ok())
                                {
                                    let mut graph = clients_graph.borrow_mut();
                                    graph.clients.insert(id, pid);
                                    client_gate(&graph);
                                }
                            })
                            .register();
                        let gone = Rc::new(Cell::new(false));
                        let removed = gone.clone();
                        let proxy = client
                            .upcast_ref()
                            .add_listener_local()
                            .removed(move || removed.set(true))
                            .register();
                        added_clients
                            .borrow_mut()
                            .insert(id, (gone, (client, listener, proxy)));
                    }
                }
                pw::types::ObjectType::Node => {
                    if let Some(client) = number("client.id") {
                        graph.nodes.insert(global.id, client);
                    }
                    if let Some(name) = props.get("node.name") {
                        graph.names.insert(global.id, name.to_owned());
                    }
                }
                pw::types::ObjectType::Link => {
                    if let (Some(from), Some(to)) =
                        (number("link.output.node"), number("link.input.node"))
                    {
                        graph.links.insert(global.id, (from, to));
                        added_gate(&graph);
                    }
                }
                _ => {}
            }
        })
        .global_remove(move |id| {
            let mut graph = removed.borrow_mut();
            graph.clients.remove(&id);
            graph.nodes.remove(&id);
            graph.names.remove(&id);
            graph.links.remove(&id);
            removed_gate(&graph);
            if let Some((gone, client)) = removed_clients.borrow_mut().remove(&id) {
                left.borrow_mut().add(gone, client);
            }
        })
        .register();
    let input = pw::stream::StreamRc::new(
        core.clone(),
        "Soloist processing",
        properties! {
            "media.type" => "Audio", "media.category" => "Capture", "media.role" => "Music",
            // Soloist only selects sink devices, not capture streams.
            "media.class" => "Audio/Sink", "node.name" => name,
            "node.description" => "bside Soloist processing", "node.virtual" => "true",
            "priority.session" => "0", "node.link-group" => name, "node.group" => name,
            // Exclude this sink from automatic/default device selection.
            // Its unique target is our output stream, not a speaker or
            // an absent target shared with another application's filter.
            "filter.smart" => "true", "filter.smart.targetable" => "true",
            "filter.smart.target" => format!(r#"{{"node.name":"{name}.output"}}"#),
            "node.hidden" => "true",
            // Spotify's stream is 44.1 kHz, and so is the bridge's
            // audio. PipeWire reads a node's suggested graph rate from
            // this property, and wants it as a fraction, 1/44100. The
            // suggestion holds only where the rate is among those the
            // daemon allows and switching to it would not interrupt a
            // device: a graph already running at 48 kHz may stay at
            // 48 kHz.
            "node.rate" => format!("1/{RATE}"),
            "audio.position" => "[ FL FR ]",
        },
    )?;
    let mut output_properties = properties! {
        // Like the built-in player, this stream's mixer volume belongs to the app.
        "media.type" => "Audio", "media.category" => "Playback",
        "application.name" => "bside",
        "application.icon-name" => "bside",
        "node.description" => "bside",
        // This is ordinary playback, not the stream of a smart filter:
        // WirePlumber must not chain it through other private inputs.
        "node.name" => format!("{name}.output"), "node.group" => name,
        // The input's suggested rate, asked of this node too: it is
        // the one that joins the graph holding the device.
        "node.rate" => format!("1/{RATE}"),
        "audio.position" => "[ FL FR ]",
    };
    // WirePlumber can write target.node=-1 after connecting. Honour the
    // explicit device across that change, but let the default follow the OS.
    if let Some(target) = output_target {
        output_properties.insert("target.object", target);
        output_properties.insert("node.dont-fallback", "true");
        output_properties.insert("node.dont-move", "true");
    }
    let output = pw::stream::StreamRc::new(core, "bside", output_properties)?;
    let ready_input = RefCell::new(Some(ready));
    let input_state = state.clone();
    let in_audio = audio.clone();
    let in_format = audio.clone();
    let in_fail = state.clone();
    let _input_listener = input
        .add_local_listener::<()>()
        .state_changed(move |_, _, _, new| {
            if let pw::stream::StreamState::Error(error) = &new {
                input_state.fail(format!("input stream error: {error}"));
            }
            if matches!(
                new,
                pw::stream::StreamState::Paused | pw::stream::StreamState::Streaming
            ) && let Some(ready) = ready_input.borrow_mut().take()
            {
                let _ = ready.send(());
            }
        })
        .param_changed(move |_, _, id, param| {
            if id == spa::param::ParamType::Format.as_raw()
                && let Some(param) = param
            {
                let mut info = spa::param::audio::AudioInfoRaw::new();
                if info.parse(param).is_ok()
                    && info.channels() == 2
                    && (44100..=384000).contains(&info.rate())
                {
                    in_format.rates(Some(info.rate()), None);
                } else {
                    in_fail.fail(format!(
                        "unusable input format: {} channels at {} Hz",
                        info.channels(),
                        info.rate()
                    ));
                }
            }
        })
        .register()?;
    // On the realtime thread. A listener of its own, so the callback
    // shares no state with the ones the main loop calls.
    let _input_process = input
        .add_local_listener::<()>()
        .process(realtime(move |stream, _| {
            let Some(mut buffer) = stream.dequeue_buffer() else {
                Stats::add(&in_audio.stats.input_empty, 1);
                return;
            };
            let datas = buffer.datas_mut();
            let Some(data) = datas.first_mut() else {
                return;
            };
            let offset = data.chunk().offset() as usize;
            let size = data.chunk().size() as usize;
            Stats::add(&in_audio.stats.input_empty, usize::from(size == 0));
            let Some(bytes) = data.data() else { return };
            if let Some(bytes) = bytes.get(offset..offset.saturating_add(size)) {
                in_audio.push(bytes);
            }
        }))
        .register()?;
    let output_state = state.clone();
    let out_audio = audio.clone();
    let volume = state.clone();
    let out_format = audio.clone();
    let out_fail = state.clone();
    let _output_listener = output
        .add_local_listener::<()>()
        .state_changed(move |_, _, _, new| {
            if let pw::stream::StreamState::Error(error) = &new {
                output_state.fail(format!("output stream error: {error}"));
            }
        })
        .param_changed(move |_, _, id, param| {
            if id == spa::param::ParamType::Format.as_raw()
                && let Some(param) = param
            {
                let mut info = spa::param::audio::AudioInfoRaw::new();
                if info.parse(param).is_ok()
                    && info.channels() == 2
                    && (44100..=384000).contains(&info.rate())
                {
                    out_format.rates(None, Some(info.rate()));
                } else {
                    out_fail.fail(format!(
                        "unusable output format: {} channels at {} Hz",
                        info.channels(),
                        info.rate()
                    ));
                }
            }
        })
        .register()?;
    let _output_process = output
        .add_local_listener::<()>()
        .process(realtime(move |stream, _| {
            let Some(mut buffer) = stream.dequeue_buffer() else {
                return;
            };
            let requested = buffer.requested() as usize;
            let datas = buffer.datas_mut();
            let Some(data) = datas.first_mut() else {
                return;
            };
            let mut size = 0;
            if let Some(bytes) = data.data() {
                size = if requested == 0 {
                    bytes.len() / 8 * 8
                } else {
                    requested.saturating_mul(8).min(bytes.len()) / 8 * 8
                };
                let percent = volume.volume.load(Ordering::Relaxed);
                out_audio.render(&mut bytes[..size], percent);
            }
            let chunk = data.chunk_mut();
            *chunk.offset_mut() = 0;
            *chunk.stride_mut() = 8;
            *chunk.size_mut() = size as u32;
        }))
        .register()?;
    let bytes = stream_format()?;
    let mut params =
        [spa::pod::Pod::from_bytes(&bytes)
            .ok_or_else(|| anyhow::anyhow!("Invalid audio format"))?];
    // RT_PROCESS runs both `process` callbacks on PipeWire's realtime data
    // thread, in the graph's own time. No node.latency is set: it could
    // only slow the whole graph for everyone, the lowest request wins,
    // and it adds to the delay that lyrics and the clock must follow.
    let input_flags = pw::stream::StreamFlags::MAP_BUFFERS
        | pw::stream::StreamFlags::INACTIVE
        | pw::stream::StreamFlags::RT_PROCESS;
    // Connect the output stream only while playing (and active, never
    // INACTIVE). Leaving an inactive Stream/Output/Audio node connected
    // makes pipewire-pulse expose a stalled PulseAudio sink input that
    // hangs monitor captures such as Discord's soundshare until timeout.
    let output_flags = pw::stream::StreamFlags::MAP_BUFFERS
        | pw::stream::StreamFlags::RT_PROCESS
        | pw::stream::StreamFlags::AUTOCONNECT;
    input.connect(spa::utils::Direction::Input, None, input_flags, &mut params)?;
    let output_format_bytes = bytes;
    let done = mainloop.clone();
    let was_playing = Cell::new(false);
    let output_connected = Cell::new(false);
    let active_input = input.clone();
    let active_output = output.clone();
    let timer_audio = audio.clone();
    let timer_input = input_id;
    let timer_gate = gate;
    let foreign_since = Cell::new(None);
    let missing_since = Cell::new(None);
    let strangers = RefCell::new(Strangers::default());
    let refused = Cell::new(0u32);
    let reported = Cell::new(Instant::now());
    let timer = mainloop.loop_().add_timer(move |_| {
        if state.stop.load(Ordering::Acquire) || state.failed.load(Ordering::Acquire) {
            done.quit();
            return;
        }
        leaving.borrow_mut().settle();

        if reported.get().elapsed() >= REPORT_EVERY {
            reported.set(Instant::now());
            if let Some(line) = timer_audio.stats.take().line() {
                log::warn!("{line}");
                // The soak has no logger, and reads this beside its breaks.
                #[cfg(test)]
                println!("{line}");
            }
        }
        // Apply changes while paused, before playback resumes.
        timer_audio.refresh_eq();
        let input_node = active_input.node_id();
        timer_input.set(input_node);
        let child = state.child.load(Ordering::Acquire);
        let mut route = graph.borrow().route(input_node, child);
        if route == Route::Foreign {
            graph.borrow_mut().note_helpers(child);
            route = graph.borrow().route(input_node, child);
        }
        timer_gate(&graph.borrow());
        match route {
            Route::Owned => state.routed.store(true, Ordering::Release),
            Route::Foreign => {
                // Silent until it goes: only Soloist reaches the tap and
                // the output. Soloist's own link is left alone.
                timer_audio.clear();
                let graph = graph.borrow();
                let links = graph.foreign_links(input_node, child);
                for link in strangers.borrow_mut().due(&links, Instant::now()) {
                    log::warn!(
                        "Removing a link into Soloist's private input from {}",
                        graph.link_source(link)
                    );
                    if let Err(error) = registry.destroy_global(link).into_result() {
                        log::warn!("PipeWire refused to remove the link: {error}");
                    }
                }
                let since = foreign_since.get().unwrap_or_else(std::time::Instant::now);
                foreign_since.set(Some(since));
                if since.elapsed() >= FOREIGN_LIMIT {
                    state.fail(format!(
                        "a link from {} would not go away",
                        graph
                            .foreign_links(input_node, child)
                            .first()
                            .map_or("another node", |link| graph.link_source(*link))
                    ));
                    done.quit();
                    return;
                }
            }
            Route::Waiting => {}
        }
        if route != Route::Foreign {
            foreign_since.set(None);
            strangers.borrow_mut().due(&[], Instant::now());
        }
        let playing = state.playing.load(Ordering::Acquire);
        // Some session managers accept the private sink but never link the
        // player to it. Do not leave an active song silent indefinitely.
        if playing && route == Route::Waiting {
            let since = missing_since.get().unwrap_or_else(Instant::now);
            missing_since.set(Some(since));
            if since.elapsed() >= Duration::from_secs(8) {
                state.fail("Soloist did not connect to its private output");
                done.quit();
                return;
            }
        } else {
            missing_since.set(None);
        }
        if was_playing.get() != playing || output_connected.get() != playing {
            if !playing {
                timer_audio.clear();
            }
            let input_ok = active_input.set_active(playing).is_ok();
            let output_ok = if playing {
                if output_connected.get()
                    && matches!(
                        active_output.state(),
                        pw::stream::StreamState::Connecting
                            | pw::stream::StreamState::Paused
                            | pw::stream::StreamState::Streaming
                    )
                {
                    true
                } else if active_output.state() == pw::stream::StreamState::Unconnected {
                    match spa::pod::Pod::from_bytes(&output_format_bytes) {
                        Some(pod) => {
                            let mut params = [pod];
                            match active_output.connect(
                                spa::utils::Direction::Output,
                                None,
                                output_flags,
                                &mut params,
                            ) {
                                Ok(()) => {
                                    output_connected.set(true);
                                    true
                                }
                                Err(error) => {
                                    state.fail(format!("output stream connect failed: {error}"));
                                    done.quit();
                                    return;
                                }
                            }
                        }
                        None => {
                            state.fail("invalid output audio format");
                            done.quit();
                            return;
                        }
                    }
                } else {
                    state.fail(format!(
                        "unexpected output stream state while starting playback: {:?}",
                        active_output.state()
                    ));
                    done.quit();
                    return;
                }
            } else if active_output.state() == pw::stream::StreamState::Unconnected {
                output_connected.set(false);
                true
            } else {
                match active_output.disconnect() {
                    Ok(()) => {
                        output_connected.set(false);
                        true
                    }
                    Err(_) => false,
                }
            };
            if input_ok && output_ok {
                was_playing.set(playing);
                refused.set(0);
            } else if refused.replace(refused.get() + 1) >= ACTIVATE_TRIES {
                state.fail("the streams would not change state");
                done.quit();
            }
        }
    });
    timer
        .update_timer(
            Some(Duration::from_millis(50)),
            Some(Duration::from_millis(50)),
        )
        .into_result()?;
    mainloop.run();
    // Drop listeners before their proxies. PipeWire takes a process
    // listener off the data thread before its drop frees the callback
    // (hook_removed in stream.c). The graph stores no audio.
    audio.clear();
    Ok(())
}

/// The output reads `pw_buffer.requested`, which came with 0.3.50. A library older than that
/// hands out a shorter struct.
fn library_is_recent() -> bool {
    // SAFETY: PipeWire returns a constant, null-terminated string.
    let version = unsafe { std::ffi::CStr::from_ptr(pw::sys::pw_get_library_version()) };
    is_recent(&version.to_string_lossy())
}

fn is_recent(version: &str) -> bool {
    let mut parts = version
        .split('.')
        .map(|part| part.parse::<u32>().unwrap_or(0));
    let mut part = || parts.next().unwrap_or(0);
    (part(), part(), part()) >= (0, 3, 50)
}

pub(super) async fn open(
    state: Arc<State>,
    eq: SharedEq,
    output: Option<String>,
) -> Option<String> {
    let sink = format!("bside.soloist.{:016x}", rand::random::<u64>());
    let name = sink.clone();
    let (ready, receive) = tokio::sync::oneshot::channel();
    let worker = state.clone();
    std::thread::Builder::new()
        .name("bside-pipewire".into())
        .spawn(move || {
            if probe() != Server::Audio {
                return;
            }
            if !library_is_recent() {
                worker.fail("PipeWire is older than 0.3.50");
                return;
            }
            if let Err(error) = run(&name, eq, worker.clone(), ready, output.as_deref()) {
                worker.fail(error);
            }
        })
        .ok()?;
    if matches!(
        tokio::time::timeout(Duration::from_secs(5), receive).await,
        Ok(Ok(()))
    ) && !state.failed.load(Ordering::Acquire)
    {
        Some(sink)
    } else {
        state.stop.store(true, Ordering::Release);
        None
    }
}

pub(super) fn redirect(command: &mut tokio::process::Command, sink: &str) {
    let env = |name| std::env::var(name).unwrap_or_default();
    command
        .args(["--audio-device", sink])
        .env("PIPEWIRE_PROPS", child_props(&env("PIPEWIRE_PROPS")))
        .env("PULSE_SINK", sink)
        .env("PULSE_PROP", pulse_props(&env("PULSE_PROP")));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Stdio;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        process::Command,
    };

    #[test]
    fn only_a_library_with_the_requested_field_is_used() {
        for version in ["0.3.50", "0.3.65", "1.0.5", "1.4"] {
            assert!(is_recent(version), "{version}");
        }
        for version in ["0.3.49", "0.2.99", "0.3", ""] {
            assert!(!is_recent(version), "{version}");
        }
    }

    #[tokio::test]
    #[ignore = "requires an isolated PipeWire graph with a bside_test_output null sink"]
    async fn private_output_tracks_live_changes() {
        let target = "bside_test_output";
        let graph = Command::new("pw-dump").output().await.unwrap();
        assert!(String::from_utf8_lossy(&graph.stdout).contains(target));
        let state = Arc::<State>::default();
        let eq = Arc::new(Mutex::new(EqSettings::default()));
        let selected = if std::env::var_os("BSIDE_EQ_TEST_DEFAULT").is_some() {
            None
        } else {
            Some(target.into())
        };
        let sink = open(state.clone(), eq.clone(), selected).await.unwrap();
        let mut source = Command::new("pw-play")
            .args([
                "--target",
                &sink,
                "--raw",
                "--format",
                "f32",
                "--rate",
                "48000",
                "--channels",
                "2",
                "-",
            ])
            .env("PIPEWIRE_PROPS", child_props(""))
            .stdin(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        state.child.store(source.id().unwrap(), Ordering::Release);
        state.volume.store(100, Ordering::Relaxed);
        state.playing.store(true, Ordering::Release);
        let mut input = source.stdin.take().unwrap();
        tokio::spawn(async move {
            let tone: Vec<u8> = (0..480)
                .flat_map(|i| {
                    let v = 0.1 * (std::f32::consts::TAU * i as f32 / 48.).sin();
                    [v, v].into_iter().flat_map(f32::to_le_bytes)
                })
                .collect();
            while input.write_all(&tone).await.is_ok() {}
        });
        let measure = || async {
            tokio::time::sleep(Duration::from_millis(650)).await;
            let mut recorder = Command::new("pw-record")
                .args([
                    "--target",
                    target,
                    "-P",
                    "{ stream.capture.sink=true }",
                    "--raw",
                    "--format",
                    "f32",
                    "--rate",
                    "48000",
                    "--channels",
                    "2",
                    "-",
                ])
                .stdout(Stdio::piped())
                .kill_on_drop(true)
                .spawn()
                .unwrap();
            let mut data = vec![0_u8; 48000 * 4];
            tokio::time::timeout(
                Duration::from_secs(5),
                recorder.stdout.take().unwrap().read_exact(&mut data),
            )
            .await
            .unwrap()
            .unwrap();
            data.as_chunks::<4>()
                .0
                .iter()
                .map(|b| f32::from_le_bytes(*b).abs())
                .fold(0., f32::max)
        };
        for _ in 0..50 {
            if state.routed.load(Ordering::Acquire) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let flat = measure().await;
        assert!(state.routed.load(Ordering::Acquire));
        let mut boost = EqSettings {
            enabled: true,
            ..Default::default()
        };
        boost.bands[4] = 60;
        *eq.lock().unwrap() = boost;
        let raised = measure().await;
        state.volume.store(0, Ordering::Release);
        let muted = measure().await;
        state.stop.store(true, Ordering::Release);
        eprintln!("flat {flat}, boosted {raised}, muted {muted}");
        assert!((flat - 0.1).abs() < 0.015 && (raised - 0.2).abs() < 0.025 && muted < 0.001);
    }
}
