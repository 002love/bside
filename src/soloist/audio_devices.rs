//! Enumerates local audio output devices in the identifier format Soloist expects
//! for `--audio-device`:
//! - macOS: CoreAudio device UID
//! - Linux: PipeWire `node.name`
//! - Windows: WASAPI endpoint ID

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AudioOutputDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

/// Lists available local audio outputs. Always safe and non-panicking; returns
/// an empty list when the platform's audio backend cannot enumerate outputs.
pub fn list_output_devices() -> Vec<AudioOutputDevice> {
    #[cfg(target_os = "macos")]
    {
        macos::list()
    }
    #[cfg(target_os = "linux")]
    {
        linux::list()
    }
    #[cfg(windows)]
    {
        windows::list()
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    {
        Vec::new()
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::AudioOutputDevice;
    use std::ffi::{CStr, c_char, c_void};

    type AudioObjectID = u32;
    type OSStatus = i32;
    type CFStringRef = *const c_void;
    type CFIndex = isize;

    const K_AUDIO_OBJECT_SYSTEM_OBJECT: AudioObjectID = 1;
    const K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL: u32 = u32::from_be_bytes(*b"glob");
    const K_AUDIO_OBJECT_PROPERTY_SCOPE_OUTPUT: u32 = u32::from_be_bytes(*b"outp");
    const K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN: u32 = 0;
    const K_AUDIO_HARDWARE_PROPERTY_DEVICES: u32 = u32::from_be_bytes(*b"dev#");
    const K_AUDIO_HARDWARE_PROPERTY_DEFAULT_OUTPUT_DEVICE: u32 = u32::from_be_bytes(*b"dOut");
    const K_AUDIO_DEVICE_PROPERTY_DEVICE_UID: u32 = u32::from_be_bytes(*b"uid ");
    const K_AUDIO_OBJECT_PROPERTY_NAME: u32 = u32::from_be_bytes(*b"lnam");
    const K_AUDIO_DEVICE_PROPERTY_STREAM_CONFIGURATION: u32 = u32::from_be_bytes(*b"slay");
    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

    #[repr(C)]
    struct AudioObjectPropertyAddress {
        selector: u32,
        scope: u32,
        element: u32,
    }

    #[repr(C)]
    struct AudioBuffer {
        number_channels: u32,
        data_byte_size: u32,
        data: *mut c_void,
    }

    #[repr(C)]
    struct AudioBufferListHeader {
        number_buffers: u32,
        // Followed by `AudioBuffer` array.
    }

    #[link(name = "CoreAudio", kind = "framework")]
    unsafe extern "C" {
        fn AudioObjectGetPropertyDataSize(
            in_object_id: AudioObjectID,
            in_address: *const AudioObjectPropertyAddress,
            in_qualifier_data_size: u32,
            in_qualifier_data: *const c_void,
            out_data_size: *mut u32,
        ) -> OSStatus;

        fn AudioObjectGetPropertyData(
            in_object_id: AudioObjectID,
            in_address: *const AudioObjectPropertyAddress,
            in_qualifier_data_size: u32,
            in_qualifier_data: *const c_void,
            io_data_size: *mut u32,
            out_data: *mut c_void,
        ) -> OSStatus;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFStringGetCString(
            the_string: CFStringRef,
            buffer: *mut c_char,
            buffer_size: CFIndex,
            encoding: u32,
        ) -> u8;
        fn CFRelease(cf: *const c_void);
    }

    fn default_output_id() -> Option<AudioObjectID> {
        let addr = AudioObjectPropertyAddress {
            selector: K_AUDIO_HARDWARE_PROPERTY_DEFAULT_OUTPUT_DEVICE,
            scope: K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        };
        let mut device_id: AudioObjectID = 0;
        let mut size = std::mem::size_of::<AudioObjectID>() as u32;
        let status = unsafe {
            AudioObjectGetPropertyData(
                K_AUDIO_OBJECT_SYSTEM_OBJECT,
                &addr,
                0,
                std::ptr::null(),
                &mut size,
                (&mut device_id as *mut AudioObjectID).cast(),
            )
        };
        (status == 0 && device_id != 0).then_some(device_id)
    }

    fn has_output_channels(device_id: AudioObjectID) -> bool {
        let addr = AudioObjectPropertyAddress {
            selector: K_AUDIO_DEVICE_PROPERTY_STREAM_CONFIGURATION,
            scope: K_AUDIO_OBJECT_PROPERTY_SCOPE_OUTPUT,
            element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        };
        let mut size: u32 = 0;
        let status = unsafe {
            AudioObjectGetPropertyDataSize(
                device_id,
                &addr,
                0,
                std::ptr::null(),
                &mut size,
            )
        };
        if status != 0 || (size as usize) < std::mem::size_of::<AudioBufferListHeader>() {
            return false;
        }
        // Align buffer to 8 bytes for AudioBufferList.
        let words = (size as usize).div_ceil(8);
        let mut raw = vec![0u64; words];
        let status = unsafe {
            AudioObjectGetPropertyData(
                device_id,
                &addr,
                0,
                std::ptr::null(),
                &mut size,
                raw.as_mut_ptr().cast(),
            )
        };
        if status != 0 {
            return false;
        }
        let header = unsafe { &*(raw.as_ptr().cast::<AudioBufferListHeader>()) };
        let count = header.number_buffers as usize;
        // On 64-bit macOS, `mBuffers` starts at offset 8 (after 4-byte `mNumberBuffers` + 4-byte pad).
        let buffers_offset = std::mem::align_of::<AudioBuffer>().max(4);
        let required = buffers_offset + count.saturating_mul(std::mem::size_of::<AudioBuffer>());
        if required > size as usize {
            return false;
        }
        let base = unsafe { raw.as_ptr().cast::<u8>().add(buffers_offset).cast::<AudioBuffer>() };
        for i in 0..count {
            let buf = unsafe { &*base.add(i) };
            if buf.number_channels > 0 {
                return true;
            }
        }
        false
    }

    fn read_cf_string(device_id: AudioObjectID, selector: u32) -> Option<String> {
        let addr = AudioObjectPropertyAddress {
            selector,
            scope: K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        };
        let mut cf: CFStringRef = std::ptr::null();
        let mut size = std::mem::size_of::<CFStringRef>() as u32;
        let status = unsafe {
            AudioObjectGetPropertyData(
                device_id,
                &addr,
                0,
                std::ptr::null(),
                &mut size,
                (&mut cf as *mut CFStringRef).cast(),
            )
        };
        if status != 0 || cf.is_null() {
            return None;
        }
        let mut buf = [0u8; 512];
        let ok = unsafe {
            CFStringGetCString(
                cf,
                buf.as_mut_ptr().cast::<c_char>(),
                buf.len() as CFIndex,
                K_CF_STRING_ENCODING_UTF8,
            )
        };
        unsafe { CFRelease(cf) };
        if ok == 0 {
            return None;
        }
        let cstr = unsafe { CStr::from_ptr(buf.as_ptr().cast::<c_char>()) };
        cstr.to_str().ok().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
    }

    pub fn list() -> Vec<AudioOutputDevice> {
        let addr = AudioObjectPropertyAddress {
            selector: K_AUDIO_HARDWARE_PROPERTY_DEVICES,
            scope: K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        };
        let mut size: u32 = 0;
        let status = unsafe {
            AudioObjectGetPropertyDataSize(
                K_AUDIO_OBJECT_SYSTEM_OBJECT,
                &addr,
                0,
                std::ptr::null(),
                &mut size,
            )
        };
        if status != 0 || size == 0 {
            return Vec::new();
        }
        let count = size as usize / std::mem::size_of::<AudioObjectID>();
        let mut ids = vec![0 as AudioObjectID; count];
        let status = unsafe {
            AudioObjectGetPropertyData(
                K_AUDIO_OBJECT_SYSTEM_OBJECT,
                &addr,
                0,
                std::ptr::null(),
                &mut size,
                ids.as_mut_ptr().cast(),
            )
        };
        if status != 0 {
            return Vec::new();
        }
        let default_id = default_output_id();
        let mut devices = Vec::new();
        for id in ids {
            if !has_output_channels(id) {
                continue;
            }
            let Some(uid) = read_cf_string(id, K_AUDIO_DEVICE_PROPERTY_DEVICE_UID) else {
                continue;
            };
            let name = read_cf_string(id, K_AUDIO_OBJECT_PROPERTY_NAME).unwrap_or_else(|| uid.clone());
            devices.push(AudioOutputDevice {
                id: uid,
                name,
                is_default: Some(id) == default_id,
            });
        }
        devices.sort_by(|a, b| b.is_default.cmp(&a.is_default).then_with(|| a.name.cmp(&b.name)));
        devices
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use super::AudioOutputDevice;
    use serde_json::Value;
    use std::process::Command;

    pub fn list() -> Vec<AudioOutputDevice> {
        let Ok(out) = Command::new("pw-dump").output() else {
            return Vec::new();
        };
        if !out.status.success() {
            return Vec::new();
        }
        let Ok(items) = serde_json::from_slice::<Vec<Value>>(&out.stdout) else {
            return Vec::new();
        };
        let mut default_name: Option<String> = None;
        for item in &items {
            if item["type"].as_str() == Some("PipeWire:Interface:Metadata")
                && let Some(entries) = item["metadata"].as_array()
            {
                for entry in entries {
                    if entry["key"].as_str() == Some("default.audio.sink")
                        && let Some(name) = entry["value"]["name"].as_str()
                    {
                        default_name = Some(name.to_string());
                    }
                }
            }
        }
        let mut devices = Vec::new();
        for item in &items {
            if item["type"].as_str() != Some("PipeWire:Interface:Node") {
                continue;
            }
            let props = &item["info"]["props"];
            if props["media.class"].as_str() != Some("Audio/Sink") {
                continue;
            }
            let Some(node_name) = props["node.name"].as_str() else {
                continue;
            };
            if node_name.starts_with("bside.soloist.") {
                continue;
            }
            let label = props["node.description"]
                .as_str()
                .or_else(|| props["node.nick"].as_str())
                .unwrap_or(node_name);
            devices.push(AudioOutputDevice {
                id: node_name.to_string(),
                name: label.to_string(),
                is_default: default_name.as_deref() == Some(node_name),
            });
        }
        devices.sort_by(|a, b| b.is_default.cmp(&a.is_default).then_with(|| a.name.cmp(&b.name)));
        devices
    }
}

#[cfg(windows)]
mod windows {
    use super::AudioOutputDevice;

    pub fn list() -> Vec<AudioOutputDevice> {
        // Safe fallback until WASAPI COM enumeration is wired; Soloist follows
        // the Windows default output automatically when `--audio-device` is omitted.
        Vec::new()
    }
}
