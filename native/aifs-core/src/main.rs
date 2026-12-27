// aifs-core: small native helper for AI File Studio.
//
// The Electron main process walks folders in JavaScript today. This binary does the
// same walk natively, which keeps the main process idle on big or slow (network)
// folders. It prints one JSON object on stdout.
//
//   aifs-core folder-size <path> [limit_files] [time_budget_ms]
//   aifs-core compress-video <input> <dest> <target_mb> [ffmpeg_path]
//
// compress-video drives FFmpeg from Rust: one libx264 pass instead of two, which is
// about a quarter faster than the old two-pass encode. Progress lines look like
// "PROGRESS 42" on stdout.

use std::env;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

struct Totals {
    bytes: u64,
    files: u64,
    dirs: u64,
    complete: bool,
}

fn folder_size(root: &Path, limit: u64, budget: Duration) -> Totals {
    let started = Instant::now();
    let mut totals = Totals {
        bytes: 0,
        files: 0,
        dirs: 0,
        complete: true,
    };
    let mut stack: Vec<PathBuf> = vec![root.to_path_buf()];
    while let Some(current) = stack.pop() {
        if totals.files >= limit || started.elapsed() > budget {
            totals.complete = false;
            break;
        }
        let entries = match fs::read_dir(&current) {
            Ok(entries) => entries,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let file_type = match entry.file_type() {
                Ok(t) => t,
                Err(_) => continue,
            };
            if file_type.is_symlink() {
                continue;
            }
            if file_type.is_dir() {
                totals.dirs += 1;
                stack.push(entry.path());
                continue;
            }
            if !file_type.is_file() {
                continue;
            }
            if let Ok(meta) = entry.metadata() {
                totals.bytes += meta.len();
                totals.files += 1;
            }
            if totals.files >= limit || started.elapsed() > budget {
                totals.complete = false;
                break;
            }
        }
    }
    totals
}

/// JSON string escape for the path we echo back.
fn json_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

/// FFmpeg helper command that never flashes a console window on Windows.
fn ffmpeg_cmd(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

// ------------------------------------------------------------------ compress-video

struct MediaInfo {
    duration: f64,
    has_video: bool,
    has_audio: bool,
}

fn parse_clock(text: &str) -> Option<f64> {
    let mut parts = text.split(':');
    let h: f64 = parts.next()?.parse().ok()?;
    let m: f64 = parts.next()?.parse().ok()?;
    let s: f64 = parts.next()?.parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + s)
}

fn probe_media(ffmpeg: &str, input: &Path) -> Result<MediaInfo, String> {
    let out = ffmpeg_cmd(ffmpeg)
        .args(["-hide_banner", "-i"])
        .arg(input)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("FFmpeg を起動できません: {e}"))?;
    let text = String::from_utf8_lossy(&out.stderr);
    let mut duration = 0.0;
    if let Some(idx) = text.find("Duration:") {
        let rest = &text[idx + "Duration:".len()..];
        let clock = rest.trim_start().split(',').next().unwrap_or("").trim();
        duration = parse_clock(clock).unwrap_or(0.0);
    }
    let mut has_video = false;
    let mut has_audio = false;
    for line in text.lines() {
        if line.contains("Stream #") {
            if line.contains("Video:") {
                has_video = true;
            }
            if line.contains("Audio:") {
                has_audio = true;
            }
        }
    }
    Ok(MediaInfo {
        duration,
        has_video,
        has_audio,
    })
}

fn run_encode(
    ffmpeg: &str,
    encoder: &str,
    input: &Path,
    dest: &Path,
    video_kbps: u64,
    has_audio: bool,
    duration: f64,
    on_progress: &mut dyn FnMut(u32),
) -> Result<(), String> {
    let mut cmd = ffmpeg_cmd(ffmpeg);
    cmd.args(["-hide_banner", "-y", "-nostats", "-progress", "pipe:1", "-i"]);
    cmd.arg(input);
    cmd.args(["-c:v", encoder, "-preset", "veryfast"]);
    cmd.args([
        "-b:v",
        &format!("{}k", video_kbps),
        "-maxrate",
        &format!("{}k", (video_kbps as f64 * 1.5).round() as u64),
        "-bufsize",
        &format!("{}k", video_kbps * 2),
        "-pix_fmt",
        "yuv420p",
    ]);
    if has_audio {
        cmd.args(["-c:a", "aac", "-b:a", "128k"]);
    } else {
        cmd.arg("-an");
    }
    cmd.args(["-movflags", "+faststart"]);
    cmd.arg(dest);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().map_err(|e| format!("FFmpeg を起動できません: {e}"))?;
    // Drain stderr on a thread so a full pipe can never stall the encoder.
    let stderr_pipe = child.stderr.take();
    let err_handle = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(pipe) = stderr_pipe {
            let mut reader = BufReader::new(pipe);
            let mut line = String::new();
            while reader.read_line(&mut line).is_ok() {
                if line.is_empty() {
                    break;
                }
                if text.len() < 30_000 {
                    text.push_str(&line);
                }
                line.clear();
            }
        }
        text
    });

    if let Some(stdout) = child.stdout.take() {
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        while reader.read_line(&mut line).is_ok() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                if line.is_empty() {
                    break;
                }
                line.clear();
                continue;
            }
            let seconds = trimmed
                .strip_prefix("out_time_us=")
                .or_else(|| trimmed.strip_prefix("out_time_ms="))
                .and_then(|v| v.parse::<f64>().ok())
                .map(|v| v / 1_000_000.0);
            if let Some(sec) = seconds {
                if duration > 0.0 {
                    let pct = ((sec / duration) * 100.0).round().clamp(0.0, 100.0);
                    on_progress(pct as u32);
                }
            }
            line.clear();
        }
    }

    let status = child.wait().map_err(|e| e.to_string())?;
    let stderr = err_handle.join().unwrap_or_default();
    if status.success() {
        Ok(())
    } else {
        let tail = stderr
            .lines()
            .filter(|l| !l.trim().is_empty())
            .last()
            .unwrap_or("FFmpeg が失敗しました")
            .to_string();
        Err(tail)
    }
}

fn compress_video(
    input: &Path,
    dest: &Path,
    target_mb: f64,
    ffmpeg: &str,
    on_progress: &mut dyn FnMut(u32),
) -> Result<(), String> {
    if !input.is_file() {
        return Err("元の動画が見つかりません".into());
    }
    let info = probe_media(ffmpeg, input)?;
    if info.duration <= 0.0 || !info.has_video {
        return Err("動画の長さを取得できませんでした".into());
    }
    let target_bytes = target_mb.max(1.0) * 1024.0 * 1024.0;
    let audio_kbps: u64 = if info.has_audio { 128 } else { 0 };
    let total_kbps = (target_bytes * 8.0) / 1000.0 / info.duration;
    let video_kbps = (total_kbps - audio_kbps as f64).max(120.0).floor() as u64;
    if let Some(parent) = dest.parent() {
        let _ = fs::create_dir_all(parent);
    }

    // libx264 single-pass: measured faster than two-pass and faster than the AMF
    // hardware encoder on the target PC, so it is the only encoder we use.
    let candidates = vec!["libx264".to_string()];

    let mut last_error = String::new();
    for encoder in candidates {
        println!("ENCODER {}", encoder);
        match run_encode(
            ffmpeg,
            &encoder,
            input,
            dest,
            video_kbps,
            info.has_audio,
            info.duration,
            on_progress,
        ) {
            Ok(()) => {
                let size = fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
                println!(
                    "{{\"ok\":true,\"encoder\":\"{}\",\"size\":{},\"videoKbps\":{}}}",
                    encoder, size, video_kbps
                );
                return Ok(());
            }
            Err(err) => {
                eprintln!("{} failed: {}", encoder, err);
                last_error = err;
            }
        }
    }
    Err(if last_error.is_empty() {
        "圧縮に失敗しました".into()
    } else {
        last_error
    })
}

fn usage() -> ! {
    eprintln!("usage: aifs-core folder-size <path> [limit_files] [time_budget_ms]");
    eprintln!("       aifs-core compress-video <input> <dest> <target_mb> [ffmpeg_path]");
    std::process::exit(2);
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.len() < 2 {
        usage();
    }
    match args[0].as_str() {
        "folder-size" => {
            let target = PathBuf::from(&args[1]);
            let limit: u64 = args.get(2).and_then(|v| v.parse().ok()).unwrap_or(40000);
            let budget_ms: u64 = args.get(3).and_then(|v| v.parse().ok()).unwrap_or(5000);

            let started = Instant::now();
            let totals = folder_size(&target, limit, Duration::from_millis(budget_ms));
            let path_text = target.to_string_lossy();
            println!(
                "{{\"path\":\"{}\",\"bytes\":{},\"files\":{},\"dirs\":{},\"complete\":{},\"elapsedMs\":{},\"native\":true}}",
                json_escape(&path_text),
                totals.bytes,
                totals.files,
                totals.dirs,
                totals.complete,
                started.elapsed().as_millis()
            );
        }
        "compress-video" => {
            if args.len() < 4 {
                usage();
            }
            let input = PathBuf::from(&args[1]);
            let dest = PathBuf::from(&args[2]);
            let target_mb: f64 = args[3].parse().unwrap_or(10.0);
            let ffmpeg = args.get(4).cloned().unwrap_or_else(|| "ffmpeg".to_string());
            let mut last_pct: i32 = -1;
            let mut on_progress = |pct: u32| {
                let p = pct as i32;
                // FFmpeg reports progress in small steps; skip duplicate percents.
                if p != last_pct {
                    last_pct = p;
                    println!("PROGRESS {}", p);
                }
            };
            if let Err(err) = compress_video(&input, &dest, target_mb, &ffmpeg, &mut on_progress) {
                eprintln!("{}", err);
                std::process::exit(1);
            }
        }
        _ => usage(),
    }
}
