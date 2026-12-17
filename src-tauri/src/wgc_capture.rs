use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use windows::core::Interface;
use windows::Win32::Foundation::{HANDLE, HMODULE};
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_UNKNOWN};
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Multithread, ID3D11Texture2D,
    D3D11_BIND_RENDER_TARGET, D3D11_BIND_SHADER_RESOURCE, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
    D3D11_CREATE_DEVICE_VIDEO_SUPPORT, D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX, D3D11_SDK_VERSION,
    D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT,
};
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIAdapter, IDXGIFactory1, IDXGIKeyedMutex, IDXGIResource,
    DXGI_ADAPTER_FLAG_SOFTWARE,
};
use windows_capture::capture::{Context, GraphicsCaptureApiHandler};
use windows_capture::frame::Frame;
use windows_capture::graphics_capture_api::InternalCaptureControl;
use windows_capture::monitor::Monitor;
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
    MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
};

/// Zero-copy GPU capture context: frames stay in VRAM and go straight to the hardware encoder.
/// The WGC device copies each frame into a keyed-mutex shared texture owned by this
/// (video-capable) device; the recorder copies it again into pool textures for the encoder.
pub struct GpuContext {
    pub device: ID3D11Device,
    pub context: ID3D11DeviceContext,
    pub shared: ID3D11Texture2D,
    pub keyed: IDXGIKeyedMutex,
    pub width: u32,
    pub height: u32,
}
unsafe impl Send for GpuContext {}
unsafe impl Sync for GpuContext {}

impl GpuContext {
    pub fn new_texture(&self, shared: bool) -> windows::core::Result<ID3D11Texture2D> {
        make_texture(&self.device, self.width, self.height, shared)
    }

}

fn make_texture(
    device: &ID3D11Device,
    width: u32,
    height: u32,
    shared: bool,
) -> windows::core::Result<ID3D11Texture2D> {
    {
        let desc = D3D11_TEXTURE2D_DESC {
            Width: width,
            Height: height,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: (D3D11_BIND_SHADER_RESOURCE.0 | D3D11_BIND_RENDER_TARGET.0) as u32,
            CPUAccessFlags: 0,
            MiscFlags: if shared { D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX.0 as u32 } else { 0 },
        };
        let mut tex = None;
        unsafe { device.CreateTexture2D(&desc, None, Some(&mut tex))? };
        tex.ok_or_else(|| windows::core::Error::from(windows::Win32::Foundation::E_FAIL))
    }
}

pub fn list_capture_gpus() -> Vec<(u32, String, u64)> {
    let mut out = Vec::new();
    unsafe {
        let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory1>() else {
            return out;
        };
        let mut idx = 0u32;
        while let Ok(adapter) = factory.EnumAdapters1(idx) {
            if let Ok(desc) = adapter.GetDesc1() {
                if (desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32) == 0 {
                    let end = desc
                        .Description
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(desc.Description.len());
                    let name = String::from_utf16_lossy(&desc.Description[..end])
                        .trim()
                        .to_string();
                    let vram_mb = (desc.DedicatedVideoMemory as u64) / (1024 * 1024);
                    if !name.is_empty() {
                        out.push((idx, name, vram_mb));
                    }
                }
            }
            idx += 1;
        }
    }
    out
}

pub fn list_capture_monitors() -> Vec<(usize, String, u32, u32, u32)> {
    let Ok(monitors) = Monitor::enumerate() else {
        return Vec::new();
    };
    monitors
        .into_iter()
        .enumerate()
        .map(|(fallback_idx, m)| {
            let idx = m.index().unwrap_or(fallback_idx + 1);
            let name = m
                .device_string()
                .ok()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| m.name().ok())
                .unwrap_or_else(|| format!("Display {idx}"));
            let w = m.width().unwrap_or(0);
            let h = m.height().unwrap_or(0);
            let hz = m.refresh_rate().unwrap_or(60);
            (idx, name, w, h, hz)
        })
        .collect()
}

fn create_gpu(
    width: u32,
    height: u32,
    gpu_index: Option<u32>,
) -> windows::core::Result<(GpuContext, usize)> {
        unsafe {
            let chosen_adapter: Option<IDXGIAdapter> = gpu_index.and_then(|idx| {
                CreateDXGIFactory1::<IDXGIFactory1>()
                    .ok()
                    .and_then(|f| f.EnumAdapters1(idx).ok())
                    .and_then(|a| a.cast::<IDXGIAdapter>().ok())
            });
            let driver_type = if chosen_adapter.is_some() {
                D3D_DRIVER_TYPE_UNKNOWN
            } else {
                D3D_DRIVER_TYPE_HARDWARE
            };

            let mut device = None;
            let mut context = None;
            D3D11CreateDevice(
                chosen_adapter.as_ref(),
                driver_type,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )?;
            let device = device.ok_or_else(|| windows::core::Error::from(windows::Win32::Foundation::E_FAIL))?;
            let context = context.ok_or_else(|| windows::core::Error::from(windows::Win32::Foundation::E_FAIL))?;
            let mt: ID3D11Multithread = device.cast()?;
            let _ = mt.SetMultithreadProtected(true);
            let shared = make_texture(&device, width, height, true)?;
            let keyed: IDXGIKeyedMutex = shared.cast()?;
            let res: IDXGIResource = shared.cast()?;
            let handle = res.GetSharedHandle()?;
            Ok((GpuContext { device, context, shared, keyed, width, height }, handle.0 as usize))
        }
}

pub struct SharedFrameSlot {
    pub front: Vec<u8>,
    pub seq: u64,
}

struct HandlerFlags {
    slot: Arc<Mutex<SharedFrameSlot>>,
    frame_seq: Arc<AtomicU64>,
    frame_ready: Arc<(Mutex<u64>, Condvar)>,
    stop: Arc<AtomicBool>,
    expected_bytes: usize,
    row_bytes: usize,
    height: usize,
    gpu_handle: Option<usize>,
}

struct WgcHandler {
    slot: Arc<Mutex<SharedFrameSlot>>,
    frame_seq: Arc<AtomicU64>,
    frame_ready: Arc<(Mutex<u64>, Condvar)>,
    stop: Arc<AtomicBool>,
    expected_bytes: usize,
    row_bytes: usize,
    height: usize,
    scratch: Vec<u8>,
    gpu_handle: Option<usize>,
    gpu_state: Option<(ID3D11DeviceContext, ID3D11Texture2D, IDXGIKeyedMutex)>,
}

impl GraphicsCaptureApiHandler for WgcHandler {
    type Flags = HandlerFlags;
    type Error = Box<dyn std::error::Error + Send + Sync>;

    fn new(ctx: Context<Self::Flags>) -> Result<Self, Self::Error> {
        let expected = ctx.flags.expected_bytes;
        Ok(Self {
            slot: ctx.flags.slot,
            frame_seq: ctx.flags.frame_seq,
            frame_ready: ctx.flags.frame_ready,
            stop: ctx.flags.stop,
            expected_bytes: expected,
            row_bytes: ctx.flags.row_bytes,
            height: ctx.flags.height,
            scratch: if ctx.flags.gpu_handle.is_some() {
                Vec::new()
            } else {
                vec![0u8; expected]
            },
            gpu_handle: ctx.flags.gpu_handle,
            gpu_state: None,
        })
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut Frame,
        capture_control: InternalCaptureControl,
    ) -> Result<(), Self::Error> {
        if self.stop.load(Ordering::Relaxed) {
            capture_control.stop();
            return Ok(());
        }

        if let Some(handle) = self.gpu_handle {
            if self.gpu_state.is_none() {
                let src = unsafe { frame.as_raw_texture() }.clone();
                let dev = unsafe { src.GetDevice()? };
                let ctx = unsafe { dev.GetImmediateContext()? };
                let mut opened: Option<ID3D11Texture2D> = None;
                unsafe { dev.OpenSharedResource(HANDLE(handle as *mut std::ffi::c_void), &mut opened)? };
                let shared = opened.ok_or("open shared texture failed")?;
                let keyed: IDXGIKeyedMutex = shared.cast()?;
                self.gpu_state = Some((ctx, shared, keyed));
            }
            if let Some((ctx, shared, keyed)) = self.gpu_state.as_ref() {
                let src = unsafe { frame.as_raw_texture() };
                let mut src_desc = D3D11_TEXTURE2D_DESC::default();
                let mut dst_desc = D3D11_TEXTURE2D_DESC::default();
                unsafe {
                    src.GetDesc(&mut src_desc);
                    shared.GetDesc(&mut dst_desc);
                }
                if src_desc.Width != dst_desc.Width || src_desc.Height != dst_desc.Height {
                    // Display resolution changed mid-capture (e.g. stretched fullscreen game);
                    // skip CopyResource to avoid D3D11 undefined behavior / device-removed fault.
                    return Ok(());
                }
                unsafe {
                    if keyed.AcquireSync(0, 20).is_ok() {
                        ctx.CopyResource(shared, src);
                        let _ = keyed.ReleaseSync(0);
                        ctx.Flush();
                    } else {
                        return Ok(());
                    }
                }
            }
            let seq = self.frame_seq.fetch_add(1, Ordering::AcqRel) + 1;
            if let Ok(mut ready_seq) = self.frame_ready.0.lock() {
                *ready_seq = seq;
                self.frame_ready.1.notify_all();
            }
            return Ok(());
        }

        let mut frame_buf = frame.buffer()?;
        let has_padding = frame_buf.has_padding();
        let raw = frame_buf.as_raw_buffer();

        // Copy into our pre-allocated scratch buffer (ZERO heap allocations per frame!)
        if self.scratch.len() < self.expected_bytes {
            return Ok(());
        }
        if !has_padding && raw.len() >= self.expected_bytes {
            self.scratch[..self.expected_bytes].copy_from_slice(&raw[..self.expected_bytes]);
        } else if self.height > 0 {
            let stride = raw.len() / self.height;
            if stride >= self.row_bytes {
                for y in 0..self.height {
                    let src_off = y * stride;
                    let dst_off = y * self.row_bytes;
                    if src_off + self.row_bytes > raw.len()
                        || dst_off + self.row_bytes > self.scratch.len()
                    {
                        return Ok(());
                    }
                    self.scratch[dst_off..dst_off + self.row_bytes]
                        .copy_from_slice(&raw[src_off..src_off + self.row_bytes]);
                }
            } else {
                return Ok(());
            }
        } else {
            return Ok(());
        }

        // O(1) pointer swap under lock (no 14.7MB memcpy under mutex!)
        let new_seq = if let Ok(mut guard) = self.slot.lock() {
            std::mem::swap(&mut self.scratch, &mut guard.front);
            guard.seq += 1;
            self.frame_seq.store(guard.seq, Ordering::Release);
            Some(guard.seq)
        } else {
            None
        };
        if let Some(seq) = new_seq {
            if let Ok(mut ready_seq) = self.frame_ready.0.lock() {
                *ready_seq = seq;
                self.frame_ready.1.notify_all();
            }
        }
        Ok(())
    }

    fn on_closed(&mut self) -> Result<(), Self::Error> {
        self.stop.store(true, Ordering::Relaxed);
        self.frame_ready.1.notify_all();
        Ok(())
    }
}

pub struct WgcFrameSource {
    pub width: u32,
    pub height: u32,
    pub slot: Arc<Mutex<SharedFrameSlot>>,
    pub gpu: Option<Arc<GpuContext>>,
    pub frame_seq: Arc<AtomicU64>,
    frame_ready: Arc<(Mutex<u64>, Condvar)>,
    stop: Arc<AtomicBool>,
    capture_thread: Option<JoinHandle<()>>,
}

impl WgcFrameSource {
    /// Wait briefly if a new compositor frame is about to arrive, avoiding duplicate-frame phase jitter.
    pub fn wait_for_next_frame(&self, last_seq: u64, max_wait: Duration) {
        if self.frame_seq.load(Ordering::Acquire) != last_seq {
            return;
        }
        if let Ok(guard) = self.frame_ready.0.lock() {
            if *guard != last_seq {
                return;
            }
            let _ = self.frame_ready.1.wait_timeout(guard, max_wait);
        }
    }
    pub fn start(
        want_gpu: bool,
        monitor_index: Option<usize>,
        gpu_index: Option<u32>,
    ) -> Result<Self, String> {
        let monitor = monitor_index
            .and_then(|idx| Monitor::from_index(idx).ok())
            .or_else(|| Monitor::primary().ok())
            .ok_or_else(|| "Failed to locate monitor for WGC.".to_string())?;
        let width = monitor
            .width()
            .map_err(|e| format!("Failed to read monitor width: {e}"))?;
        let height = monitor
            .height()
            .map_err(|e| format!("Failed to read monitor height: {e}"))?;

        if width == 0 || height == 0 {
            return Err("Selected monitor reported zero dimensions.".into());
        }

        let (gpu, gpu_handle) = if want_gpu && width % 2 == 0 && height % 2 == 0 {
            match create_gpu(width, height, gpu_index) {
                Ok((g, h)) => (Some(Arc::new(g)), Some(h)),
                Err(_) => (None, None),
            }
        } else {
            (None, None)
        };

        let row_bytes = (width as usize) * 4;
        let expected_bytes = row_bytes * (height as usize);
        let slot = Arc::new(Mutex::new(SharedFrameSlot {
            front: if gpu_handle.is_some() {
                Vec::new()
            } else {
                vec![0u8; expected_bytes]
            },
            seq: 0,
        }));
        let frame_seq = Arc::new(AtomicU64::new(0));
        let frame_ready = Arc::new((Mutex::new(0u64), Condvar::new()));
        let stop = Arc::new(AtomicBool::new(false));

        let flags = HandlerFlags {
            slot: Arc::clone(&slot),
            frame_seq: Arc::clone(&frame_seq),
            frame_ready: Arc::clone(&frame_ready),
            stop: Arc::clone(&stop),
            expected_bytes,
            row_bytes,
            height: height as usize,
            gpu_handle,
        };

        let settings = Settings::new(
            monitor,
            CursorCaptureSettings::Default,
            DrawBorderSettings::WithoutBorder,
            SecondaryWindowSettings::Default,
            MinimumUpdateIntervalSettings::Default,
            DirtyRegionSettings::Default,
            ColorFormat::Bgra8,
            flags,
        );

        let stop_cap = Arc::clone(&stop);
        let capture_thread = thread::spawn(move || {
            if WgcHandler::start(settings).is_err() {
                stop_cap.store(true, Ordering::Relaxed);
            }
        });

        Ok(Self {
            width,
            height,
            slot,
            gpu,
            frame_seq,
            frame_ready,
            stop,
            capture_thread: Some(capture_thread),
        })
    }

    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        self.frame_ready.1.notify_all();
        if let Some(h) = self.capture_thread.take() {
            let _ = h.join();
        }
    }
}

impl Drop for WgcFrameSource {
    fn drop(&mut self) {
        self.stop();
    }
}
