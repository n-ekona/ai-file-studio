// File listing, kinds, sorting and formatting for the native app.
// Listing is kept synchronous and simple: read_dir plus metadata per entry,
// capped so one huge folder cannot freeze the UI or eat memory.
use std::cmp::Ordering;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use chrono::{DateTime, Local};

pub const MAX_ENTRIES: usize = 20_000;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum FileKind {
    Folder,
    Image,
    Video,
    Audio,
    Pdf,
    Document,
    Code,
    Archive,
    Other,
}

impl FileKind {
    pub fn label(self) -> &'static str {
        match self {
            FileKind::Folder => "フォルダ",
            FileKind::Image => "画像",
            FileKind::Video => "動画",
            FileKind::Audio => "音声",
            FileKind::Pdf => "PDF",
            FileKind::Document => "書類",
            FileKind::Code => "コード",
            FileKind::Archive => "圧縮",
            FileKind::Other => "その他",
        }
    }

    pub fn glyph(self) -> &'static str {
        match self {
            FileKind::Folder => "📁",
            FileKind::Image => "🖼",
            FileKind::Video => "🎬",
            FileKind::Audio => "🎵",
            FileKind::Pdf => "📕",
            FileKind::Document => "📄",
            FileKind::Code => "⌨",
            FileKind::Archive => "📦",
            FileKind::Other => "📎",
        }
    }

    pub fn can_thumb(self) -> bool {
        matches!(self, FileKind::Image)
    }
}

#[derive(Clone)]
pub struct Entry {
    pub path: PathBuf,
    pub name: String,
    pub ext: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: Option<SystemTime>,
    pub kind: FileKind,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum SortField {
    Name,
    Date,
    Size,
    Kind,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum SortOrder {
    Asc,
    Desc,
}

pub fn kind_of(ext: &str, is_dir: bool) -> FileKind {
    if is_dir {
        return FileKind::Folder;
    }
    match ext {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "tif" | "tiff" | "ico" | "avif" | "heic"
        | "heif" | "svg" | "psd" => FileKind::Image,
        "mp4" | "mov" | "mkv" | "avi" | "webm" | "wmv" | "m4v" | "flv" | "mpg" | "mpeg" => {
            FileKind::Video
        }
        "mp3" | "wav" | "flac" | "m4a" | "aac" | "ogg" | "opus" | "wma" | "aiff" => FileKind::Audio,
        "pdf" => FileKind::Pdf,
        "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "txt" | "md" | "rtf" | "csv" | "odt"
        | "ods" | "odp" | "epub" => FileKind::Document,
        "rs" | "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "py" | "json" | "xml" | "html"
        | "htm" | "css" | "scss" | "c" | "h" | "cpp" | "hpp" | "cs" | "java" | "go" | "swift"
        | "kt" | "rb" | "php" | "sh" | "ps1" | "bat" | "cmd" | "yml" | "yaml" | "toml" | "sql"
        | "vue" | "svelte" | "lua" | "dart" => FileKind::Code,
        "zip" | "rar" | "7z" | "tar" | "gz" | "bz2" | "xz" | "zst" | "lzh" => FileKind::Archive,
        _ => FileKind::Other,
    }
}

fn entry_for(path: PathBuf, name: String, is_dir: bool, meta: Option<&fs::Metadata>) -> Entry {
    let ext = if is_dir {
        String::new()
    } else {
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_lowercase())
            .unwrap_or_default()
    };
    Entry {
        path,
        name,
        kind: kind_of(&ext, is_dir),
        ext,
        is_dir,
        size: if is_dir { 0 } else { meta.map(|m| m.len()).unwrap_or(0) },
        modified: meta.and_then(|m| m.modified().ok()),
    }
}

/// Lists one folder. Returns the entries and true when the cap was hit.
pub fn list_dir(dir: &Path) -> std::io::Result<(Vec<Entry>, bool)> {
    let mut out = Vec::new();
    let mut truncated = false;
    for item in fs::read_dir(dir)? {
        let Ok(item) = item else { continue };
        let name = item.file_name().to_string_lossy().into_owned();
        // Hidden and system entries stay out, like Explorer's default view.
        if name.starts_with('.') || name.starts_with('$') {
            continue;
        }
        let Ok(ft) = item.file_type() else { continue };
        let is_dir = ft.is_dir();
        let meta = item.metadata().ok();
        let entry = entry_for(item.path(), name, is_dir, meta.as_ref());
        out.push(entry);
        if out.len() >= MAX_ENTRIES {
            truncated = true;
            break;
        }
    }
    Ok((out, truncated))
}

/// Case-insensitive "natural" compare so file2 comes before file10.
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let a = a.to_lowercase();
    let b = b.to_lowercase();
    let mut ai = a.chars().peekable();
    let mut bi = b.chars().peekable();
    loop {
        match (ai.peek().copied(), bi.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let mut xn = String::new();
                while let Some(&c) = ai.peek() {
                    if c.is_ascii_digit() {
                        xn.push(c);
                        ai.next();
                    } else {
                        break;
                    }
                }
                let mut yn = String::new();
                while let Some(&c) = bi.peek() {
                    if c.is_ascii_digit() {
                        yn.push(c);
                        bi.next();
                    } else {
                        break;
                    }
                }
                let xt = xn.trim_start_matches('0');
                let yt = yn.trim_start_matches('0');
                let ord = xt.len().cmp(&yt.len()).then_with(|| xt.cmp(yt));
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            (Some(x), Some(y)) => {
                if x != y {
                    return x.cmp(&y);
                }
                ai.next();
                bi.next();
            }
        }
    }
}

/// Explorer style: folders stay above files, both directions only flip order inside each group.
pub fn sort_entries(entries: &mut [Entry], field: SortField, order: SortOrder) {
    entries.sort_by(|a, b| {
        if a.is_dir != b.is_dir {
            return if a.is_dir { Ordering::Less } else { Ordering::Greater };
        }
        let base = match field {
            SortField::Name => natural_cmp(&a.name, &b.name),
            SortField::Kind => a
                .kind
                .label()
                .cmp(b.kind.label())
                .then_with(|| natural_cmp(&a.name, &b.name)),
            SortField::Size => a.size.cmp(&b.size).then_with(|| natural_cmp(&a.name, &b.name)),
            SortField::Date => a
                .modified
                .cmp(&b.modified)
                .then_with(|| natural_cmp(&a.name, &b.name)),
        };
        match order {
            SortOrder::Asc => base,
            SortOrder::Desc => base.reverse(),
        }
    });
}

pub fn format_size(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut value = bytes as f64;
    let mut unit = 0;
    while value >= 1024.0 && unit < UNITS.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    if unit == 0 {
        format!("{bytes} B")
    } else {
        format!("{value:.1} {}", UNITS[unit])
    }
}

pub fn format_date(time: Option<SystemTime>) -> String {
    match time {
        Some(t) => {
            let dt: DateTime<Local> = DateTime::from(t);
            dt.format("%Y/%m/%d %H:%M").to_string()
        }
        None => "—".to_string(),
    }
}

pub struct Place {
    pub label: &'static str,
    pub path: PathBuf,
}

/// Common folders plus every drive that exists.
pub fn places() -> Vec<Place> {
    let mut out = Vec::new();
    let mut add = |label: &'static str, path: PathBuf| {
        if path.is_dir() {
            out.push(Place { label, path });
        }
    };
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let home = PathBuf::from(&profile);
        add("ホーム", home.clone());
        add("デスクトップ", home.join("Desktop"));
        add("ドキュメント", home.join("Documents"));
        add("ダウンロード", home.join("Downloads"));
        add("ピクチャ", home.join("Pictures"));
        add("ミュージック", home.join("Music"));
        add("ビデオ", home.join("Videos"));
    }
    for letter in b'C'..=b'Z' {
        let root = format!("{}:\\", letter as char);
        let path = PathBuf::from(&root);
        if path.exists() {
            out.push(Place { label: Box::leak(root.into_boxed_str()), path });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(name: &str, is_dir: bool, size: u64, day: u32) -> Entry {
        let ext = Path::new(name)
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_lowercase())
            .unwrap_or_default();
        let meta_time = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(day as u64 * 86_400);
        Entry {
            path: PathBuf::from(name),
            name: name.to_string(),
            kind: kind_of(&ext, is_dir),
            ext,
            is_dir,
            size,
            modified: Some(meta_time),
        }
    }

    #[test]
    fn natural_order_handles_numbers() {
        let mut items = vec![
            entry("file10.txt", false, 10, 1),
            entry("file2.txt", false, 20, 2),
            entry("file1.txt", false, 30, 3),
        ];
        sort_entries(&mut items, SortField::Name, SortOrder::Asc);
        let names: Vec<&str> = items.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["file1.txt", "file2.txt", "file10.txt"]);
    }

    #[test]
    fn folders_stay_first_in_both_directions() {
        let mut items = vec![
            entry("b.txt", false, 1, 1),
            entry("afolder", true, 0, 2),
            entry("a.txt", false, 2, 3),
        ];
        for order in [SortOrder::Asc, SortOrder::Desc] {
            sort_entries(&mut items, SortField::Name, order);
            assert!(items[0].is_dir);
        }
    }

    #[test]
    fn date_and_size_directions() {
        let mut items = vec![
            entry("a.txt", false, 100, 2),
            entry("b.txt", false, 300, 1),
            entry("c.txt", false, 200, 3),
        ];
        sort_entries(&mut items, SortField::Date, SortOrder::Desc);
        assert_eq!(items[0].name, "c.txt");
        sort_entries(&mut items, SortField::Size, SortOrder::Asc);
        assert_eq!(items[0].name, "a.txt");
    }
}
