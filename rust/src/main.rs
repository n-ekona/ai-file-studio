// AI File Studio — native Rust/egui rewrite (first milestone).
// One process, no bundled browser: a folder browser with a virtualized grid,
// list view, Explorer-style sorting, background image thumbnails and low RAM use.
mod fs;
mod thumbs;

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;

use eframe::egui::{self, Align2, Color32, CornerRadius, FontId, Rect, Sense, Stroke, StrokeKind, Vec2};
use fs::{Entry, SortField, SortOrder};
use thumbs::Thumbs;

const COL_CARD_BG: Color32 = Color32::from_rgb(30, 34, 44);
const COL_CARD_HOVER: Color32 = Color32::from_rgb(42, 48, 62);
const COL_SELECTED: Color32 = Color32::from_rgb(46, 62, 92);
const COL_BORDER: Color32 = Color32::from_rgb(58, 66, 82);
const COL_TEXT: Color32 = Color32::from_rgb(226, 232, 240);
const COL_MUTED: Color32 = Color32::from_rgb(148, 160, 178);
const COL_ACCENT: Color32 = Color32::from_rgb(122, 162, 247);
const COL_ERROR: Color32 = Color32::from_rgb(255, 130, 120);

const SORT_OPTIONS: [(SortField, SortOrder, &str); 8] = [
    (SortField::Name, SortOrder::Asc, "名前順（昇順）"),
    (SortField::Name, SortOrder::Desc, "名前順（降順）"),
    (SortField::Date, SortOrder::Desc, "新しい順"),
    (SortField::Date, SortOrder::Asc, "古い順"),
    (SortField::Size, SortOrder::Desc, "サイズが大きい順"),
    (SortField::Size, SortOrder::Asc, "サイズが小さい順"),
    (SortField::Kind, SortOrder::Asc, "種類順（昇順）"),
    (SortField::Kind, SortOrder::Desc, "種類順（降順）"),
];

fn sort_label(field: SortField, order: SortOrder) -> &'static str {
    SORT_OPTIONS
        .iter()
        .find(|(f, o, _)| *f == field && *o == order)
        .map(|(_, _, label)| *label)
        .unwrap_or("並び替え")
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ViewMode {
    Grid,
    List,
}

fn main() -> eframe::Result {
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1180.0, 760.0])
            .with_min_inner_size([720.0, 480.0])
            .with_title("AI File Studio"),
        ..Default::default()
    };
    eframe::run_native(
        "AI File Studio",
        options,
        Box::new(|cc| Ok(Box::new(App::new(cc)))),
    )
}

struct App {
    dir: PathBuf,
    path_input: String,
    filter: String,
    entries: Vec<Entry>,
    /// Indices into `entries` that pass the filter, in display order.
    shown: Vec<usize>,
    truncated: bool,
    error: Option<String>,
    history: Vec<PathBuf>,
    history_idx: usize,
    sort_field: SortField,
    sort_order: SortOrder,
    view: ViewMode,
    thumb_size: f32,
    selection: HashSet<PathBuf>,
    last_clicked: Option<usize>,
    places: Vec<fs::Place>,
    thumbs: Thumbs,
}

impl App {
    fn new(cc: &eframe::CreationContext<'_>) -> Self {
        install_fonts(&cc.egui_ctx);
        cc.egui_ctx.set_visuals(egui::Visuals::dark());
        let places = fs::places();
        let start = std::env::var("USERPROFILE")
            .map(PathBuf::from)
            .ok()
            .filter(|p| p.is_dir())
            .or_else(|| places.first().map(|p| p.path.clone()))
            .unwrap_or_else(|| PathBuf::from("C:\\"));
        let mut app = Self {
            dir: start.clone(),
            path_input: String::new(),
            filter: String::new(),
            entries: Vec::new(),
            shown: Vec::new(),
            truncated: false,
            error: None,
            history: Vec::new(),
            history_idx: 0,
            sort_field: SortField::Name,
            sort_order: SortOrder::Asc,
            view: ViewMode::Grid,
            thumb_size: 148.0,
            selection: HashSet::new(),
            last_clicked: None,
            places,
            thumbs: Thumbs::new(),
        };
        app.navigate(start, true);
        app
    }

    fn navigate(&mut self, path: PathBuf, push_history: bool) {
        let path = if path.is_dir() {
            path
        } else if let Some(parent) = path.parent() {
            parent.to_path_buf()
        } else {
            path
        };
        self.dir = path.clone();
        self.path_input = path.to_string_lossy().into_owned();
        match fs::list_dir(&path) {
            Ok((entries, truncated)) => {
                self.entries = entries;
                self.truncated = truncated;
                self.error = None;
            }
            Err(err) => {
                self.entries.clear();
                self.truncated = false;
                self.error = Some(format!("このフォルダを開けません: {err}"));
            }
        }
        self.selection.clear();
        self.last_clicked = None;
        if push_history {
            self.history.truncate(self.history_idx + 1);
            if self.history.last() != Some(&self.dir) {
                self.history.push(self.dir.clone());
            }
            self.history_idx = self.history.len().saturating_sub(1);
        }
        self.resort();
    }

    fn resort(&mut self) {
        fs::sort_entries(&mut self.entries, self.sort_field, self.sort_order);
        self.apply_filter();
    }

    fn apply_filter(&mut self) {
        let query = self.filter.trim().to_lowercase();
        self.shown = self
            .entries
            .iter()
            .enumerate()
            .filter(|(_, e)| query.is_empty() || e.name.to_lowercase().contains(&query))
            .map(|(i, _)| i)
            .collect();
        self.last_clicked = None;
    }

    fn handle_click(&mut self, shown_idx: usize, modifiers: egui::Modifiers) {
        let Some(&entry_idx) = self.shown.get(shown_idx) else { return };
        let path = self.entries[entry_idx].path.clone();
        if modifiers.shift {
            if let Some(anchor) = self.last_clicked {
                let (a, b) = if anchor <= shown_idx { (anchor, shown_idx) } else { (shown_idx, anchor) };
                if !modifiers.ctrl && !modifiers.command {
                    self.selection.clear();
                }
                for i in a..=b {
                    if let Some(&ei) = self.shown.get(i) {
                        self.selection.insert(self.entries[ei].path.clone());
                    }
                }
                return;
            }
        }
        if modifiers.ctrl || modifiers.command {
            if !self.selection.remove(&path) {
                self.selection.insert(path);
            }
        } else {
            self.selection.clear();
            self.selection.insert(path);
        }
        self.last_clicked = Some(shown_idx);
    }

    fn open_entry(&mut self, path: PathBuf, is_dir: bool) {
        if is_dir {
            self.navigate(path, true);
        } else if let Err(err) = opener::open(&path) {
            self.error = Some(format!("開けませんでした: {err}"));
        }
    }

    fn toolbar(&mut self, ui: &mut egui::Ui) {
        ui.add_space(4.0);
        ui.horizontal(|ui| {
            if ui.add_enabled(self.history_idx > 0, egui::Button::new("←")).on_hover_text("戻る").clicked() {
                self.history_idx -= 1;
                let target = self.history[self.history_idx].clone();
                self.navigate(target, false);
            }
            if ui
                .add_enabled(self.history_idx + 1 < self.history.len(), egui::Button::new("→"))
                .on_hover_text("進む")
                .clicked()
            {
                self.history_idx += 1;
                let target = self.history[self.history_idx].clone();
                self.navigate(target, false);
            }
            if ui.button("↑").on_hover_text("親フォルダへ").clicked() {
                if let Some(parent) = self.dir.parent().map(|p| p.to_path_buf()) {
                    self.navigate(parent, true);
                }
            }
            if ui.button("⟳").on_hover_text("再読み込み (F5)").clicked() {
                let dir = self.dir.clone();
                self.navigate(dir, false);
            }
            if ui.button("フォルダを開く…").clicked() {
                if let Some(dir) = rfd::FileDialog::new().set_directory(&self.dir).pick_folder() {
                    self.navigate(dir, true);
                }
            }

            let resp = ui.add(
                egui::TextEdit::singleline(&mut self.path_input)
                    .desired_width(300.0)
                    .hint_text("パス"),
            );
            if resp.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)) {
                let target = PathBuf::from(self.path_input.trim().trim_matches('"'));
                self.navigate(target, true);
            }

            ui.separator();
            ui.label("絞り込み");
            if ui
                .add(egui::TextEdit::singleline(&mut self.filter).desired_width(130.0).hint_text("名前"))
                .changed()
            {
                self.apply_filter();
            }

            ui.separator();
            let current = sort_label(self.sort_field, self.sort_order);
            egui::ComboBox::from_id_salt("sort-menu")
                .selected_text(current)
                .width(170.0)
                .show_ui(ui, |ui| {
                    let mut pick: Option<(SortField, SortOrder)> = None;
                    for (field, order, label) in SORT_OPTIONS {
                        let active = self.sort_field == field && self.sort_order == order;
                        if ui.selectable_label(active, label).clicked() {
                            pick = Some((field, order));
                        }
                    }
                    if let Some((field, order)) = pick {
                        self.sort_field = field;
                        self.sort_order = order;
                        self.resort();
                    }
                });

            ui.separator();
            ui.selectable_value(&mut self.view, ViewMode::Grid, "サムネイル");
            ui.selectable_value(&mut self.view, ViewMode::List, "リスト");
            if self.view == ViewMode::Grid {
                ui.add(egui::Slider::new(&mut self.thumb_size, 96.0..=320.0).show_value(false));
            }
        });
        ui.add_space(4.0);
    }

    fn sidebar(&mut self, ui: &mut egui::Ui) {
        ui.add_space(6.0);
        ui.heading("場所");
        ui.add_space(4.0);
        let mut go: Option<PathBuf> = None;
        egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
            for place in &self.places {
                let selected = self.dir == place.path;
                if ui.selectable_label(selected, place.label).clicked() {
                    go = Some(place.path.clone());
                }
            }
        });
        if let Some(path) = go {
            self.navigate(path, true);
        }
    }

    fn status_bar(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            let total = self.entries.len();
            let shown = self.shown.len();
            if shown == total {
                ui.label(format!("{total} 件"));
            } else {
                ui.label(format!("{total} 件中 {shown} 件を表示"));
            }
            if self.truncated {
                ui.colored_label(COL_ERROR, format!("先頭 {} 件のみ表示", fs::MAX_ENTRIES));
            }
            if !self.selection.is_empty() {
                ui.separator();
                ui.label(format!("{} 件選択", self.selection.len()));
            }
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                ui.label(format!("{}", self.dir.display()));
            });
        });
    }

    fn central(&mut self, ui: &mut egui::Ui) {
        if let Some(err) = self.error.clone() {
            ui.colored_label(COL_ERROR, err);
        }
        if self.shown.is_empty() {
            let message = if self.entries.is_empty() {
                "このフォルダは空です"
            } else {
                "条件に一致するファイルがありません"
            };
            ui.centered_and_justified(|ui| {
                ui.colored_label(COL_MUTED, message);
            });
            return;
        }
        match self.view {
            ViewMode::Grid => self.grid(ui),
            ViewMode::List => self.list(ui),
        }
    }

    fn grid(&mut self, ui: &mut egui::Ui) {
        let ctx = ui.ctx().clone();
        let cell = self.thumb_size;
        let gap = 10.0;
        let label_h = 30.0;
        let card_w = cell + 12.0;
        let card_h = cell + label_h + 8.0;
        let avail = ui.available_width();
        let cols = (((avail + gap) / (card_w + gap)).floor() as usize).max(1);
        let count = self.shown.len();
        let rows = count.div_ceil(cols);
        let mods = ui.input(|i| i.modifiers);
        let px = (cell * 1.5).round().max(64.0) as u32;

        let entries = &self.entries;
        let shown = &self.shown;
        let selection = &self.selection;
        let thumbs = &mut self.thumbs;
        let mut clicked: Option<usize> = None;
        let mut opened: Option<usize> = None;

        egui::ScrollArea::vertical()
            .auto_shrink([false, false])
            .show_rows(ui, card_h + gap, rows, |ui, row_range| {
                for row in row_range {
                    ui.horizontal(|ui| {
                        ui.spacing_mut().item_spacing.x = gap;
                        for col in 0..cols {
                            let idx = row * cols + col;
                            if idx >= count {
                                break;
                            }
                            let entry = &entries[shown[idx]];
                            let (rect, response) =
                                ui.allocate_exact_size(Vec2::new(card_w, card_h), Sense::click());
                            let selected = selection.contains(&entry.path);
                            let bg = if selected {
                                COL_SELECTED
                            } else if response.hovered() {
                                COL_CARD_HOVER
                            } else {
                                COL_CARD_BG
                            };
                            let painter = ui.painter_at(rect);
                            painter.rect_filled(rect, CornerRadius::same(8), bg);
                            painter.rect_stroke(
                                rect,
                                CornerRadius::same(8),
                                Stroke::new(1.0, if selected { COL_ACCENT } else { COL_BORDER }),
                                StrokeKind::Inside,
                            );

                            let thumb_rect = Rect::from_min_size(
                                rect.min + Vec2::new(6.0, 6.0),
                                Vec2::new(card_w - 12.0, cell),
                            );
                            let mut drew_image = false;
                            if entry.kind.can_thumb() {
                                if let Some(handle) = thumbs.get(&ctx, &entry.path, px) {
                                    let id = handle.id();
                                    let size = handle.resolution_vec2();
                                    if size.x > 0.0 && size.y > 0.0 {
                                        let scale = (thumb_rect.width() / size.x)
                                            .min(thumb_rect.height() / size.y)
                                            .min(1.0);
                                        let dest_size = size * scale;
                                        let dest = Rect::from_center_size(thumb_rect.center(), dest_size);
                                        painter.image(
                                            id,
                                            dest,
                                            Rect::from_min_max(egui::pos2(0.0, 0.0), egui::pos2(1.0, 1.0)),
                                            Color32::WHITE,
                                        );
                                        drew_image = true;
                                    }
                                }
                            }
                            if !drew_image {
                                let glyph = if entry.is_dir { "📁" } else { entry.kind.glyph() };
                                painter.text(
                                    thumb_rect.center(),
                                    Align2::CENTER_CENTER,
                                    glyph,
                                    FontId::proportional(38.0),
                                    COL_TEXT,
                                );
                                if !entry.is_dir && !entry.ext.is_empty() {
                                    painter.text(
                                        thumb_rect.center_bottom() - Vec2::new(0.0, 6.0),
                                        Align2::CENTER_BOTTOM,
                                        entry.ext.to_uppercase(),
                                        FontId::proportional(11.0),
                                        COL_MUTED,
                                    );
                                }
                            }

                            let name_rect = Rect::from_min_max(
                                egui::pos2(rect.min.x + 6.0, thumb_rect.max.y + 2.0),
                                egui::pos2(rect.max.x - 6.0, rect.max.y - 2.0),
                            );
                            let name_painter = ui.painter_at(name_rect);
                            name_painter.text(
                                name_rect.left_top(),
                                Align2::LEFT_TOP,
                                &entry.name,
                                FontId::proportional(12.0),
                                COL_TEXT,
                            );

                            if response.clicked() {
                                clicked = Some(idx);
                            }
                            if response.double_clicked() {
                                opened = Some(idx);
                            }
                        }
                    });
                }
            });

        if let Some(idx) = clicked {
            self.handle_click(idx, mods);
        }
        if let Some(idx) = opened {
            if let Some(&entry_idx) = self.shown.get(idx) {
                let path = self.entries[entry_idx].path.clone();
                let is_dir = self.entries[entry_idx].is_dir;
                self.open_entry(path, is_dir);
            }
        }
    }

    fn list(&mut self, ui: &mut egui::Ui) {
        let row_h = 26.0;
        let count = self.shown.len();
        let mods = ui.input(|i| i.modifiers);
        let entries = &self.entries;
        let shown = &self.shown;
        let selection = &self.selection;
        let mut clicked: Option<usize> = None;
        let mut opened: Option<usize> = None;

        egui::ScrollArea::vertical()
            .auto_shrink([false, false])
            .show_rows(ui, row_h, count, |ui, row_range| {
                for idx in row_range {
                    let entry = &entries[shown[idx]];
                    let width = ui.available_width();
                    let (rect, response) =
                        ui.allocate_exact_size(Vec2::new(width, row_h - 2.0), Sense::click());
                    let selected = selection.contains(&entry.path);
                    let bg = if selected {
                        COL_SELECTED
                    } else if response.hovered() {
                        COL_CARD_HOVER
                    } else {
                        Color32::TRANSPARENT
                    };
                    let painter = ui.painter_at(rect);
                    if bg != Color32::TRANSPARENT {
                        painter.rect_filled(rect, CornerRadius::same(4), bg);
                    }
                    let glyph = if entry.is_dir { "📁" } else { entry.kind.glyph() };
                    painter.text(
                        rect.left_center() + Vec2::new(8.0, 0.0),
                        Align2::LEFT_CENTER,
                        glyph,
                        FontId::proportional(13.0),
                        COL_TEXT,
                    );
                    let name_rect = Rect::from_min_max(
                        egui::pos2(rect.min.x + 30.0, rect.min.y),
                        egui::pos2(rect.min.x + width * 0.52, rect.max.y),
                    );
                    ui.painter_at(name_rect).text(
                        name_rect.left_center(),
                        Align2::LEFT_CENTER,
                        &entry.name,
                        FontId::proportional(12.5),
                        COL_TEXT,
                    );
                    let kind_x = rect.min.x + width * 0.54;
                    painter.text(
                        egui::pos2(kind_x, rect.center().y),
                        Align2::LEFT_CENTER,
                        entry.kind.label(),
                        FontId::proportional(11.0),
                        COL_MUTED,
                    );
                    let size_x = rect.min.x + width * 0.70;
                    let size_text = if entry.is_dir {
                        "—".to_string()
                    } else {
                        fs::format_size(entry.size)
                    };
                    painter.text(
                        egui::pos2(size_x, rect.center().y),
                        Align2::RIGHT_CENTER,
                        size_text,
                        FontId::proportional(11.0),
                        COL_MUTED,
                    );
                    let date_x = rect.min.x + width * 0.72;
                    painter.text(
                        egui::pos2(date_x, rect.center().y),
                        Align2::LEFT_CENTER,
                        fs::format_date(entry.modified),
                        FontId::proportional(11.0),
                        COL_MUTED,
                    );

                    if response.clicked() {
                        clicked = Some(idx);
                    }
                    if response.double_clicked() {
                        opened = Some(idx);
                    }
                }
            });

        if let Some(idx) = clicked {
            self.handle_click(idx, mods);
        }
        if let Some(idx) = opened {
            if let Some(&entry_idx) = self.shown.get(idx) {
                let path = self.entries[entry_idx].path.clone();
                let is_dir = self.entries[entry_idx].is_dir;
                self.open_entry(path, is_dir);
            }
        }
    }
}

impl eframe::App for App {
    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        if ui.input(|i| i.key_pressed(egui::Key::F5)) {
            let dir = self.dir.clone();
            self.navigate(dir, false);
        }
        egui::Panel::top("toolbar").show(ui, |ui| self.toolbar(ui));
        egui::Panel::bottom("status").show(ui, |ui| self.status_bar(ui));
        egui::Panel::left("places")
            .resizable(true)
            .default_size(200.0)
            .show(ui, |ui| self.sidebar(ui));
        egui::CentralPanel::default().show(ui, |ui| self.central(ui));
    }
}

/// egui's built-in fonts have no Japanese glyphs, so a Windows Japanese font is
/// added as the fallback for both text families.
fn install_fonts(ctx: &egui::Context) {
    let candidates = [
        "C:\\Windows\\Fonts\\YuGothM.ttc",
        "C:\\Windows\\Fonts\\meiryo.ttc",
        "C:\\Windows\\Fonts\\YuGothR.ttc",
        "C:\\Windows\\Fonts\\msgothic.ttc",
        "C:\\Windows\\Fonts\\BIZ-UDGothicR.ttc",
    ];
    for path in candidates {
        if let Ok(bytes) = std::fs::read(path) {
            let mut fonts = egui::FontDefinitions::default();
            fonts
                .font_data
                .insert("jp".to_owned(), Arc::new(egui::FontData::from_owned(bytes)));
            for family in [egui::FontFamily::Proportional, egui::FontFamily::Monospace] {
                fonts.families.entry(family).or_default().push("jp".to_owned());
            }
            ctx.set_fonts(fonts);
            return;
        }
    }
}
