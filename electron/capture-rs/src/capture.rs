use crate::{Command, Preset, Result, gpu::{Gpu, Publish}};
use std::{
    io::{self, Write},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};
use windows::{
    Foundation::{TimeSpan, TypedEventHandler},
    Graphics::{
        Capture::{
            Direct3D11CaptureFrame, Direct3D11CaptureFramePool, GraphicsCaptureAccess,
            GraphicsCaptureAccessKind, GraphicsCaptureItem, GraphicsCaptureSession,
        },
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
        SizeInt32,
    },
    Security::Authorization::AppCapabilityAccess::AppCapabilityAccessStatus,
    Win32::{
        Foundation::{HWND, POINT},
        Graphics::{
            Direct3D11::{D3D11_TEXTURE2D_DESC, ID3D11Texture2D},
            Dxgi::IDXGIDevice,
            Gdi::{MONITOR_DEFAULTTONULL, MonitorFromPoint},
        },
        System::{
            Threading::{ABOVE_NORMAL_PRIORITY_CLASS, GetCurrentProcess, SetPriorityClass},
            WinRT::{
                Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess},
                Graphics::Capture::IGraphicsCaptureItemInterop,
            },
        },
        UI::WindowsAndMessaging::{IsIconic, IsWindow},
    },
    core::{Interface, factory},
};


/// Cleared by the `nocursor` argument (remote control draws its own cursor).
pub static CAPTURE_CURSOR: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
const FORMAT: DirectXPixelFormat = DirectXPixelFormat::B8G8R8A8UIntNormalized;
/// One surface is kept for refreshes, one waits for its turn, one receives the next frame.
const FRAME_BUFFERS: i32 = 3;
/// WGC delivers nothing while the source is still, but a new viewer, a lost packet or a
/// quality change needs a frame to encode. The last surface is published again: often at
/// first, so the encoder sharpens the picture, then at a slow heartbeat.
const SETTLE: Duration = Duration::from_millis(1500);
const REFRESH_SETTLING: Duration = Duration::from_millis(100);
const REFRESH_IDLE: Duration = Duration::from_millis(500);
/// A saturated GPU (heavy game) delays copies. Skip those frames; give up after this many in a row.
const MAX_STALLS: u32 = 40;

pub enum Target {
    Window(usize),
    Monitor(i32, i32),
}

impl Target {
    pub fn parse(kind: &str, id: &str) -> Result<Self> {
        match kind {
            "window" => Ok(Self::Window(id.parse()?)),
            "monitor" => {
                let (x, y) = id
                    .split_once(',')
                    .ok_or("coordenadas do monitor inválidas")?;
                Ok(Self::Monitor(x.parse()?, y.parse()?))
            }
            _ => Err("fonte inválida".into()),
        }
    }

    fn is_open(&self) -> bool {
        match *self {
            Self::Window(id) => unsafe { IsWindow(Some(HWND(id as *mut _))).as_bool() },
            Self::Monitor(..) => true,
        }
    }

    fn is_minimized(&self) -> bool {
        match *self {
            Self::Window(id) => unsafe { IsIconic(HWND(id as *mut _)).as_bool() },
            Self::Monitor(..) => false,
        }
    }

    fn open(&self) -> Result<GraphicsCaptureItem> {
        let interop = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
        unsafe {
            match *self {
                Self::Window(id) => {
                    let hwnd = HWND(id as *mut _);
                    if !self.is_open() {
                        return Err("janela indisponível".into());
                    }
                    Ok(interop.CreateForWindow(hwnd)?)
                }
                Self::Monitor(x, y) => {
                    let monitor = MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONULL);
                    if monitor.0.is_null() {
                        return Err("monitor indisponível".into());
                    }
                    Ok(interop.CreateForMonitor(monitor)?)
                }
            }
        }
    }
}

fn period(fps: u32) -> Duration {
    Duration::from_secs_f64(1.0 / f64::from(fps))
}

#[derive(Default)]
struct Counts {
    captured: u32,
    sent: u32,
    busy: u32,
}

pub fn run(
    target: Target,
    parent: u32,
    gpu_id: (u32, u32),
    mut preset: Preset,
    tx: mpsc::Sender<Command>,
    rx: mpsc::Receiver<Command>,
) -> Result<()> {
    if !GraphicsCaptureSession::IsSupported()? {
        return Err("Windows Graphics Capture indisponível".into());
    }
    let access =
        GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless)?.join()?;
    if access != AppCapabilityAccessStatus::Allowed {
        return Err("O Windows não autorizou a captura Rust sem borda".into());
    }
    let _ = unsafe { SetPriorityClass(GetCurrentProcess(), ABOVE_NORMAL_PRIORITY_CLASS) };
    let mut gpu = Gpu::new(parent, gpu_id)?;
    let dxgi: IDXGIDevice = gpu.device.cast()?;
    let device: IDirect3DDevice = unsafe { CreateDirect3D11DeviceFromDXGIDevice(&dxgi)? }.cast()?;
    let item = target.open()?;
    let mut size = item.Size()?;
    if size.Width < 2 || size.Height < 2 {
        return Err("fonte sem imagem".into());
    }
    let pool =
        Direct3D11CaptureFramePool::CreateFreeThreaded(&device, FORMAT, FRAME_BUFFERS, size)?;
    let pending = Arc::new(AtomicBool::new(false));
    let arriving = Arc::clone(&pending);
    let frames = tx.clone();
    let frame_event = pool.FrameArrived(&TypedEventHandler::new(move |_, _| {
        if !arriving.swap(true, Ordering::AcqRel) {
            let _ = frames.send(Command::Frame);
        }
        Ok(())
    }))?;
    let closed_event = item.Closed(&TypedEventHandler::new(move |_, _| {
        let _ = tx.send(Command::Stop);
        Ok(())
    }))?;
    let session = pool.CreateCaptureSession(&item)?;
    session.SetIsBorderRequired(false)?;
    if !CAPTURE_CURSOR.load(Ordering::Relaxed) {
        let _ = session.SetIsCursorCaptureEnabled(false);
    }
    if session.IsBorderRequired()? {
        return Err("O Windows manteve a borda da captura".into());
    }
    // On older Windows this property is unavailable. The sender still enforces
    // the preset rate below, independently of the compositor's arrival rate.
    let _ = session.SetMinUpdateInterval(TimeSpan { Duration: 10_000 });
    session.StartCapture()?;
    let epoch = Instant::now();
    let mut deadline = epoch;
    let mut clock_offset = None;
    let mut latest: Option<Direct3D11CaptureFrame> = None;
    let mut held: Option<Direct3D11CaptureFrame> = None;
    let mut changed_at = Instant::now();
    let mut published_at = Instant::now();
    let mut stalls = 0;
    let mut counts = Counts::default();
    let mut sample_time = Instant::now();
    let mut stdout = io::stdout().lock();
    // A minimized window (a fullscreen game after alt-tab) produces no frames until restored.
    writeln!(stdout, "{{\"type\":\"ready\",\"minimized\":{}}}", target.is_minimized())?;
    stdout.flush()?;
    let result = (|| -> Result<()> {
        loop {
            if Instant::now() >= deadline {
                let fresh = latest.is_some();
                if fresh {
                    held = latest.take();
                    changed_at = Instant::now();
                }
                let refresh = if changed_at.elapsed() < SETTLE { REFRESH_SETTLING } else { REFRESH_IDLE };
                if let Some(frame) = held.as_ref().filter(|_| fresh || published_at.elapsed() >= refresh) {
                    let resized = frame.ContentSize()?;
                    // Keep the system media clock used for A/V synchronization.
                    let elapsed = deadline.duration_since(epoch).as_micros() as i64;
                    let source_time = frame.SystemRelativeTime()?.Duration / 10;
                    let timestamp = elapsed + *clock_offset.get_or_insert(source_time - elapsed);
                    if resized.Width >= 2 && resized.Height >= 2 {
                        match publish(&mut gpu, frame, resized, preset)? {
                            Publish::Frame(output) => {
                                writeln!(
                                    stdout,
                                    "{{\"type\":\"frame\",\"slot\":{},\"handle\":\"{:x}\",\"width\":{},\"height\":{},\"timestamp\":{timestamp}}}",
                                    output.slot, output.handle, output.size.0, output.size.1
                                )?;
                                stdout.flush()?;
                                counts.sent += 1;
                                published_at = Instant::now();
                                stalls = 0;
                            }
                            Publish::Busy => counts.busy += 1,
                            Publish::Stalled => {
                                counts.busy += 1;
                                stalls += 1;
                                if stalls >= MAX_STALLS {
                                    return Err("a GPU parou de concluir as cópias".into());
                                }
                            }
                        }
                        if resized != size {
                            held = None;
                            pool.Recreate(&device, FORMAT, FRAME_BUFFERS, resized)?;
                            size = resized;
                        }
                    }
                }
                deadline += period(preset.fps);
                if deadline <= Instant::now() {
                    deadline = Instant::now() + period(preset.fps);
                }
            }
            match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(Command::Frame) => {
                    pending.store(false, Ordering::Release);
                    for _ in 0..FRAME_BUFFERS {
                        let Ok(frame) = pool.TryGetNextFrame() else {
                            break;
                        };
                        counts.captured += 1;
                        latest = Some(frame);
                    }
                }
                Ok(Command::Release(slot)) => gpu.release(slot),
                Ok(Command::Preset(new_preset)) => {
                    if preset != new_preset {
                        preset = new_preset;
                        deadline = Instant::now();
                        // Republish a still source at the new size right away.
                        changed_at = deadline;
                        published_at = epoch;
                    }
                }
                Ok(Command::Stop) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
            let elapsed = sample_time.elapsed().as_secs_f64();
            if elapsed >= 1.0 {
                if !target.is_open() {
                    break;
                }
                writeln!(
                    stdout,
                    "{{\"type\":\"stats\",\"source\":{:.0},\"shared\":{:.0},\"busy\":{},\"borderless\":true}}",
                    f64::from(counts.captured) / elapsed,
                    f64::from(counts.sent) / elapsed,
                    counts.busy
                )?;
                stdout.flush()?;
                counts = Counts::default();
                sample_time = Instant::now();
            }
        }
        Ok(())
    })();
    let _ = item.RemoveClosed(closed_event);
    let _ = pool.RemoveFrameArrived(frame_event);
    let _ = session.Close();
    let _ = pool.Close();
    result
}

fn publish(
    gpu: &mut Gpu,
    frame: &Direct3D11CaptureFrame,
    size: SizeInt32,
    preset: Preset,
) -> Result<Publish> {
    let surface: IDirect3DDxgiInterfaceAccess = frame.Surface()?.cast()?;
    let texture: ID3D11Texture2D = unsafe { surface.GetInterface()? };
    let mut desc = D3D11_TEXTURE2D_DESC::default();
    unsafe { texture.GetDesc(&mut desc) };
    // Until the frame pool is resized the GPU surface can be smaller than ContentSize.
    let width = (size.Width as u32).min(desc.Width);
    let height = (size.Height as u32).min(desc.Height);
    gpu.publish(&texture, (width, height), preset)
}
