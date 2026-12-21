// Background thumbnail loader with a small texture cache.
// Two worker threads decode images and shrink them to the tile size before they
// reach the GPU, so RAM stays low and scrolling never blocks the UI thread.
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, Sender};

use eframe::egui::{self, ColorImage, TextureHandle, TextureOptions};

const WORKERS: usize = 2;
const MAX_TEXTURES: usize = 160;

struct Request {
    key: String,
    path: PathBuf,
    px: u32,
}

pub struct Thumbs {
    req_tx: Sender<Request>,
    res_rx: Receiver<(String, ColorImage)>,
    textures: HashMap<String, TextureHandle>,
    order: VecDeque<String>,
    pending: HashSet<String>,
    failed: HashSet<String>,
}

impl Thumbs {
    pub fn new() -> Self {
        let (req_tx, req_rx) = mpsc::channel::<Request>();
        let (res_tx, res_rx) = mpsc::channel();
        let req_rx = std::sync::Arc::new(std::sync::Mutex::new(req_rx));
        for _ in 0..WORKERS {
            let rx = req_rx.clone();
            let tx = res_tx.clone();
            std::thread::spawn(move || {
                loop {
                    let job = {
                        let guard = rx.lock().unwrap();
                        guard.recv()
                    };
                    let Ok(job) = job else { break };
                    if let Some(image) = decode_thumb(&job.path, job.px) {
                        if tx.send((job.key, image)).is_ok() {
                            continue;
                        }
                    } else {
                        // Report the failure so the caller stops asking for this file.
                        let _ = tx.send((format!("!{}", job.key), ColorImage::default()));
                    }
                }
            });
        }
        Self {
            req_tx,
            res_rx,
            textures: HashMap::new(),
            order: VecDeque::new(),
            pending: HashSet::new(),
            failed: HashSet::new(),
        }
    }

    /// Texture for a path at the given pixel size. The first call starts a
    /// background decode and returns None; later frames get the finished image.
    pub fn get(&mut self, ctx: &egui::Context, path: &PathBuf, px: u32) -> Option<&TextureHandle> {
        while let Ok((key, image)) = self.res_rx.try_recv() {
            if let Some(failed_key) = key.strip_prefix('!') {
                self.failed.insert(failed_key.to_string());
                self.pending.remove(failed_key);
                continue;
            }
            let tex = ctx.load_texture(&key, image, TextureOptions::LINEAR);
            self.textures.insert(key.clone(), tex);
            self.order.push_back(key.clone());
            while self.order.len() > MAX_TEXTURES {
                if let Some(old) = self.order.pop_front() {
                    self.textures.remove(&old);
                }
            }
            self.pending.remove(&key);
        }
        let key = format!("{}|{}", path.to_string_lossy(), px);
        if let Some(tex) = self.textures.get(&key) {
            return Some(tex);
        }
        if self.pending.contains(&key) || self.failed.contains(&key) {
            return None;
        }
        self.pending.insert(key.clone());
        let _ = self.req_tx.send(Request { key, path: path.clone(), px });
        None
    }
}

fn decode_thumb(path: &PathBuf, px: u32) -> Option<ColorImage> {
    let reader = image::ImageReader::open(path).ok()?.with_guessed_format().ok()?;
    let (w, h) = reader.into_dimensions().ok()?;
    // A huge photo would take a lot of RAM just to make a small tile.
    if w > 16_384 || h > 16_384 {
        return None;
    }
    let img = image::ImageReader::open(path).ok()?.with_guessed_format().ok()?.decode().ok()?;
    let thumb = img.thumbnail(px, px).to_rgba8();
    let (tw, th) = thumb.dimensions();
    Some(ColorImage::from_rgba_unmultiplied([tw as usize, th as usize], thumb.as_raw()))
}
