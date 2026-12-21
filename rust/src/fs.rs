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

/// Returns `dest` or, when it already exists, a sibling named "name (2)", "name (3)"…
pub fn unique_dest(dest: &Path) -> PathBuf {
    if !dest.exists() {
        return dest.to_path_buf();
    }
    let parent = dest.parent().unwrap_or(Path::new("."));
    let base = dest.file_name().and_then(|s| s.to_str()).unwrap_or("item");
    let is_dir = dest.is_dir();
    let (stem, ext) = if is_dir || dest.extension().is_none() {
        (base.to_string(), None)
    } else {
        (
            dest.file_stem().and_then(|s| s.to_str()).unwrap_or(base).to_string(),
            dest.extension().and_then(|e| e.to_str()),
        )
    };
    for n in 1..10_000u32 {
        let name = match ext {
            Some(e) => format!("{stem} ({n}).{e}"),
            None => format!("{stem} ({n})"),
        };
        let candidate = parent.join(name);
        if !candidate.exists() {
            return candidate;
        }
    }
    dest.to_path_buf()
}

pub fn is_archive(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();
    kind_of(&ext, false) == FileKind::Archive
}

pub fn copy_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    let meta = fs::symlink_metadata(src)?;
    if meta.is_dir() {
        fs::create_dir_all(dst)?;
        for item in fs::read_dir(src)? {
            let item = item?;
            copy_recursive(&item.path(), &dst.join(item.file_name()))?;
        }
    } else {
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(src, dst)?;
    }
    Ok(())
}

pub fn remove_path(path: &Path) -> std::io::Result<()> {
    if path.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
}

pub fn move_path(src: &Path, dst: &Path) -> std::io::Result<()> {
    match fs::rename(src, dst) {
        Ok(()) => Ok(()),
        Err(_) => {
            copy_recursive(src, dst)?;
            remove_path(src)
        }
    }
}

/// Copies or moves each item into `dest_dir`, giving duplicates a " (2)" name.
pub fn transfer(paths: &[PathBuf], dest_dir: &Path, cut: bool) -> Result<usize, String> {
    let mut done = 0;
    for src in paths {
        if cut && src.parent() == Some(dest_dir) {
            done += 1;
            continue;
        }
        let Some(name) = src.file_name() else { continue };
        let dest = unique_dest(&dest_dir.join(name));
        let result = if cut {
            move_path(src, &dest)
        } else {
            copy_recursive(src, &dest)
        };
        result.map_err(|e| format!("{}: {e}", src.display()))?;
        done += 1;
    }
    Ok(done)
}

pub fn rename_entry(path: &Path, new_name: &str) -> Result<PathBuf, String> {
    let new_name = new_name.trim();
    if new_name.is_empty() {
        return Err("名前を入力してください".to_string());
    }
    if new_name.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|']) {
        return Err("名前に使えない文字が含まれています".to_string());
    }
    let parent = path.parent().ok_or_else(|| "親フォルダがありません".to_string())?;
    let dest = parent.join(new_name);
    if dest == path {
        return Ok(dest);
    }
    if dest.exists() {
        return Err("同じ名前の項目がすでにあります".to_string());
    }
    move_path(path, &dest).map_err(|e| e.to_string())?;
    Ok(dest)
}

/// Moves the items to the Windows recycle bin.
pub fn trash_items(paths: &[PathBuf]) -> Result<(), String> {
    trash::delete_all(paths).map_err(|e| e.to_string())
}

/// Opens Explorer with the item selected.
pub fn reveal(path: &Path) {
    let _ = std::process::Command::new("explorer").arg(format!("/select,{}", path.display())).spawn();
}

fn powershell_quote(path: &Path) -> String {
    path.to_string_lossy().replace('\'', "''")
}

/// Extracts an archive into a new folder beside it. Tries 7-Zip, then Windows
/// tar, then PowerShell Expand-Archive for zip files. Returns the folder and tool name.
pub fn extract_archive(archive: &Path) -> Result<(PathBuf, &'static str), String> {
    use std::process::{Command, Stdio};
    if !archive.is_file() {
        return Err("アーカイブが見つかりません".to_string());
    }
    let parent = archive.parent().ok_or_else(|| "保存先フォルダがありません".to_string())?;
    let base = archive.file_stem().and_then(|s| s.to_str()).unwrap_or("extracted");
    let dest = unique_dest(&parent.join(base));
    fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    let ext = archive
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();

    let seven = Path::new("C:\\Program Files\\7-Zip\\7z.exe");
    if seven.is_file() {
        let ok = Command::new(seven)
            .arg("x")
            .arg("-y")
            .arg(format!("-o{}", dest.display()))
            .arg(archive)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if ok {
            return Ok((dest, "7-Zip"));
        }
    }

    let tar = Path::new("C:\\Windows\\System32\\tar.exe");
    if tar.is_file() && !matches!(ext.as_str(), "7z" | "rar" | "lzh") {
        let ok = Command::new(tar)
            .arg("-xf")
            .arg(archive)
            .arg("-C")
            .arg(&dest)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if ok {
            return Ok((dest, "tar"));
        }
    }

    if ext == "zip" {
        let script = format!(
            "Expand-Archive -LiteralPath '{}' -DestinationPath '{}' -Force",
            powershell_quote(archive),
            powershell_quote(&dest)
        );
        let ok = Command::new("powershell.exe")
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &script])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if ok {
            return Ok((dest, "Expand-Archive"));
        }
    }

    let _ = fs::remove_dir_all(&dest);
    Err("7-Zip・tar・Expand-Archive のどれでも展開できませんでした".to_string())
}

/// Reads the start of a text file for the preview panel. Binary files are rejected.
pub fn read_text_preview(path: &Path, max_bytes: usize) -> Result<(String, bool), String> {
    use std::io::Read;
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    let len = meta.len() as usize;
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; len.min(max_bytes).max(1)];
    let mut read = 0usize;
    loop {
        match file.read(&mut buf[read..]) {
            Ok(0) => break,
            Ok(n) => {
                read += n;
                if read == buf.len() {
                    break;
                }
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    buf.truncate(read);
    if buf.iter().take(4096).any(|&b| b == 0) {
        return Err("テキストではないファイルです".to_string());
    }
    Ok((String::from_utf8_lossy(&buf).into_owned(), len > read))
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

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("afs-rs-test-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn unique_dest_adds_number() {
        let dir = temp_dir("unique");
        fs::write(dir.join("a.txt"), "1").unwrap();
        assert_eq!(unique_dest(&dir.join("a.txt")).file_name().unwrap().to_string_lossy(), "a (1).txt");
        let folder = dir.join("folder");
        fs::create_dir(&folder).unwrap();
        assert_eq!(unique_dest(&folder).file_name().unwrap().to_string_lossy(), "folder (1)");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn transfer_copy_and_cut() {
        let dir = temp_dir("transfer");
        let src = dir.join("src");
        fs::create_dir_all(src.join("sub")).unwrap();
        fs::write(src.join("a.txt"), "A").unwrap();
        fs::write(src.join("sub").join("b.txt"), "B").unwrap();
        let dst = dir.join("dst");
        fs::create_dir(&dst).unwrap();
        transfer(&[src.clone()], &dst, false).unwrap();
        assert!(dst.join("src").join("sub").join("b.txt").is_file());
        assert!(src.join("a.txt").is_file(), "copy must keep the source");
        transfer(&[src.clone()], &dst, true).unwrap();
        assert!(dst.join("src (1)").join("a.txt").is_file());
        assert!(!src.exists(), "cut must remove the source");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rename_and_text_preview() {
        let dir = temp_dir("rename");
        let old = dir.join("old.txt");
        fs::write(&old, "hello").unwrap();
        let new = rename_entry(&old, "new.txt").unwrap();
        assert_eq!(new.file_name().unwrap().to_string_lossy(), "new.txt");
        assert!(!old.exists());
        assert!(rename_entry(&new, "bad/name").is_err());
        let (text, truncated) = read_text_preview(&new, 100).unwrap();
        assert_eq!(text, "hello");
        assert!(!truncated);
        let binary = dir.join("bin.dat");
        fs::write(&binary, [0u8, 1, 2, 3]).unwrap();
        assert!(read_text_preview(&binary, 100).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn extract_zip_via_tools() {
        let dir = temp_dir("extract");
        let src = dir.join("src");
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("a.txt"), "7z ok").unwrap();
        let archive = dir.join("sample.zip");
        let script = format!(
            "Compress-Archive -Path '{}' -DestinationPath '{}' -Force",
            src.join("*").display().to_string().replace('\'', "''"),
            archive.display().to_string().replace('\'', "''")
        );
        let made = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &script])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !made || !archive.is_file() {
            let _ = fs::remove_dir_all(&dir);
            return;
        }
        let (dest, tool) = extract_archive(&archive).unwrap();
        assert_eq!(dest.file_name().unwrap().to_string_lossy(), "sample");
        assert_eq!(fs::read_to_string(dest.join("a.txt")).unwrap(), "7z ok");
        assert!(["7-Zip", "tar", "Expand-Archive"].contains(&tool));
        let _ = fs::remove_dir_all(&dir);
    }
}
