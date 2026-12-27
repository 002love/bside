//! Core Audio callbacks only read flags. The native worker calls process
//! synchronously between the capture and render rings.
use super::*;
use std::ffi::{CString, c_char};

unsafe extern "C" {
    fn bside_taps_available() -> bool;
    fn bside_soloist_audio(
        pid: u32,
        selected: *const c_char,
        context: *const std::ffi::c_void,
        control: extern "C" fn(&Context) -> u32,
        process: unsafe extern "C" fn(&Context, *mut f32, usize, u32),
        event: extern "C" fn(&Context, u32),
    ) -> i32;
}

pub(super) fn available() -> bool {
    // SAFETY: only queries the operating system version.
    unsafe { bside_taps_available() }
}

struct Context {
    state: Arc<State>,
    eq: SharedEq,
    audio: Mutex<Option<Audio>>,
}

struct Audio {
    settings: EqSettings,
    rate: u32,
    processor: Processor,
    limiter: limiter::Limiter,
    samples: Vec<f64>,
}

extern "C" fn control(ctx: &Context) -> u32 {
    u32::from(ctx.state.stop.load(Ordering::Acquire))
        | (u32::from(ctx.state.playing.load(Ordering::Acquire)) << 1)
}

extern "C" fn event(ctx: &Context, kind: u32) {
    if kind == 1 {
        ctx.state.routed.store(true, Ordering::Release);
    } else {
        *ctx.audio.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

unsafe extern "C" fn process(ctx: &Context, data: *mut f32, len: usize, rate: u32) {
    // SAFETY: the worker lends this exclusive, initialized stereo block for this call.
    let samples = unsafe { std::slice::from_raw_parts_mut(data, len) };
    let settings = *ctx.eq.lock().unwrap_or_else(|e| e.into_inner());
    let mut slot = ctx.audio.lock().unwrap_or_else(|e| e.into_inner());
    let audio = slot.get_or_insert_with(|| Audio {
        settings,
        rate,
        processor: Processor::new(settings, rate),
        limiter: limiter::Limiter::new(f64::from(rate)),
        samples: Vec::with_capacity(1920),
    });
    if settings != audio.settings || audio.rate != rate {
        audio.processor = Processor::new(settings, rate);
        audio.settings = settings;
        audio.rate = rate;
        if !audio.processor.enabled() {
            audio.limiter.reset();
        }
    }
    if !audio.processor.enabled() {
        return;
    }
    audio.samples.clear();
    audio.samples.extend(samples.iter().copied().map(f64::from));
    audio.processor.apply(&mut audio.samples);
    audio.limiter.process(&mut audio.samples, 1.);
    for (out, sample) in samples.iter_mut().zip(&audio.samples) {
        *out = *sample as f32;
    }
}

pub(super) fn start(pid: u32, device: Option<String>, state: Arc<State>, eq: SharedEq) {
    let ctx = Context {
        state: state.clone(),
        eq,
        audio: Mutex::default(),
    };
    let worker = std::thread::Builder::new()
        .name("bside-coreaudio".into())
        .spawn(move || {
            let device = device.and_then(|name| CString::new(name).ok());
            let selected = device.as_ref().map_or(std::ptr::null(), |s| s.as_ptr());
            let mut retries = 0;
            while !ctx.state.stop.load(Ordering::Acquire) {
                // SAFETY: the adapter stops and disposes both callbacks before it
                // returns. The Context and device UID outlive the entire call.
                let error = unsafe {
                    bside_soloist_audio(
                        pid,
                        selected,
                        std::ptr::from_ref(&ctx).cast(),
                        control,
                        process,
                        event,
                    )
                };
                if error == 0 {
                    return;
                }
                if ctx.state.routed.swap(false, Ordering::AcqRel) {
                    retries = 0;
                }
                if retries >= 2 {
                    ctx.state.fail(format!("Core Audio error {error}"));
                    return;
                }
                retries += 1;
                std::thread::sleep(Duration::from_millis(500));
            }
        });
    if let Err(e) = worker {
        state.fail(e);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tap_processes_stereo_and_resets_without_opening_a_device() {
        let ctx = Context {
            state: Arc::default(),
            eq: Arc::default(),
            audio: Mutex::default(),
        };
        let mut block = [0.0_f32; 1920];
        let mut settings = EqSettings {
            enabled: true,
            ..Default::default()
        };
        settings.bands[4] = 60;
        *ctx.eq.lock().unwrap() = settings;
        for i in 0..960 {
            block[2 * i] = 0.1 * (std::f32::consts::TAU * i as f32 / 48.).sin();
        }
        // SAFETY: the slice is valid and exclusive for this call.
        unsafe { process(&ctx, block.as_mut_ptr(), block.len(), 48000) };
        let peak = block[1500..].iter().copied().fold(0., f32::max);
        assert!((peak - 0.2).abs() < 0.01);
        assert!(block.iter().skip(1).step_by(2).all(|s| *s == 0.));
        event(&ctx, 2);
        assert!(ctx.audio.lock().unwrap().is_none());
    }
}
