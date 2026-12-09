// aifs-core: small native helper for AI File Studio.
//
// The Electron main process walks folders in JavaScript today. This binary does the
// same walk natively, which keeps the main process idle on big or slow (network)
// folders. It prints one JSON object on stdout.
//
//   aifs-core folder-size <path> [limit_files] [time_budget_ms]

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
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

fn usage() -> ! {
    eprintln!("usage: aifs-core folder-size <path> [limit_files] [time_budget_ms]");
    std::process::exit(2);
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.len() < 2 || args[0] != "folder-size" {
        usage();
    }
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
